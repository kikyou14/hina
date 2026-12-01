import type { PublicProbeSeriesResponse, PublicProbeSeriesTier } from "@/api/public";

import type { LatencyWindow } from "./timeWindows";
import { getLatencyWindowRangeMs } from "./timeWindows";

export type LatencySeriesPoint = {
  t: number;
  value: number | null;
};

/** One shared time bucket of the latency chart, keyed by task id. */
export type LatencyChartRow = { t: number } & Record<string, number | null>;

export type ProbeTaskStats = {
  median: number | null;
  min: number | null;
  max: number | null;
  lossAvg: number | null;
  jitterAvg: number | null;
};

type ResolvedProbeSeriesTier = Extract<PublicProbeSeriesTier, "raw" | "hourly" | "daily">;

export type LatencyQueryPolicy = {
  tier: ResolvedProbeSeriesTier;
  maxPoints: number;
};

export type ProbeLineStyle = {
  stroke: string;
  /** SVG dash pattern; undefined draws a solid line. */
  dash: string | undefined;
};

export type LatencyLineSpec = ProbeLineStyle & { key: string; name: string };

// Slots of the --probe-N palette in index.css, which holds the light and dark values.
const PROBE_PALETTE_SIZE = 8;
// A ninth hue would sit too close to one of the first eight, so later rounds reuse the palette
// with a dash pattern as a second channel.
const PROBE_LINE_DASHES = [undefined, "6 4"] as const;

/** Style for the task at `index` in the task list, so hiding other tasks never repaints it. */
export function getProbeLineStyle(index: number): ProbeLineStyle {
  const slot = index % PROBE_PALETTE_SIZE;
  const round = Math.floor(index / PROBE_PALETTE_SIZE) % PROBE_LINE_DASHES.length;
  return { stroke: `var(--probe-${slot + 1})`, dash: PROBE_LINE_DASHES[round] };
}

/** Shows only `key`. Isolating the line already shown alone brings every line back. */
export function isolateLatencyLine(
  hidden: ReadonlySet<string>,
  keys: readonly string[],
  key: string,
): ReadonlySet<string> {
  const visible = keys.filter((k) => !hidden.has(k));
  if (visible.length === 1 && visible[0] === key) return new Set();
  return new Set(keys.filter((k) => k !== key));
}

/** Shows or hides `key`. Hiding the last visible line brings every line back, never an empty chart. */
export function toggleLatencyLine(
  hidden: ReadonlySet<string>,
  keys: readonly string[],
  key: string,
): ReadonlySet<string> {
  const next = new Set(hidden);
  if (next.delete(key)) return next;
  next.add(key);
  return keys.every((k) => next.has(k)) ? new Set() : next;
}

export const EMPTY_PROBE_TASK_STATS: ProbeTaskStats = {
  median: null,
  min: null,
  max: null,
  lossAvg: null,
  jitterAvg: null,
};

const RAW_PROBE_MAX_POINTS = 50_000;
const ROLLUP_PROBE_MAX_POINTS = 20_000;

// Roughly one bucket per pixel or less on a typical chart width.
const CHART_TARGET_BUCKETS = 600;
// Keeps one slow task from collapsing a short window into a handful of points.
const CHART_MIN_BUCKETS = 60;
// Samples further apart than this many intervals mean the probe stopped: the line breaks.
const OUTAGE_GAP_INTERVALS = 2;

function medianOfSorted(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function computeMedianIntervalMs(timestamps: readonly number[]): number | null {
  if (timestamps.length < 2) return null;

  const deltas: number[] = [];
  for (let i = 1; i < timestamps.length; i += 1) {
    deltas.push(timestamps[i]! - timestamps[i - 1]!);
  }

  deltas.sort((a, b) => a - b);
  const median = medianOfSorted(deltas);
  return median > 0 ? median : null;
}

export function smoothLatencySeries(
  points: readonly LatencySeriesPoint[],
  windowSize = 5,
): LatencySeriesPoint[] {
  if (points.length < 3) return [...points];

  const radius = windowSize >> 1;

  return points.map((point, i) => {
    const current = point.value;
    if (current === null) return point;

    const start = Math.max(0, i - radius);
    const end = Math.min(points.length - 1, i + radius);

    const values: number[] = [];
    for (let j = start; j <= end; j += 1) {
      const v = points[j]!.value;
      if (v !== null) values.push(v);
    }

    if (values.length * 2 < end - start + 1) {
      return { t: point.t, value: null };
    }

    values.sort((a, b) => a - b);
    const mid = values.length >> 1;
    if (values.length % 2 === 1) {
      return { t: point.t, value: values[mid]! };
    }
    const lo = values[mid - 1]!;
    const hi = values[mid]!;
    return { t: point.t, value: Math.abs(current - lo) <= Math.abs(current - hi) ? lo : hi };
  });
}

function estimateRawPointCount(
  rangeMs: number,
  taskIntervalSec: number | null | undefined,
): number | null {
  if (taskIntervalSec === null || taskIntervalSec === undefined) return null;
  if (!Number.isFinite(taskIntervalSec) || taskIntervalSec <= 0) return null;
  return Math.ceil(rangeMs / (taskIntervalSec * 1000));
}

export function resolveLatencyQueryPolicy(
  window: LatencyWindow,
  taskIntervalSec: number | null | undefined,
): LatencyQueryPolicy {
  switch (window) {
    case "1h":
    case "6h":
    case "12h":
      return { tier: "raw", maxPoints: RAW_PROBE_MAX_POINTS };
    case "1d": {
      const estimatedRawPoints = estimateRawPointCount(
        getLatencyWindowRangeMs(window),
        taskIntervalSec,
      );
      if (estimatedRawPoints !== null && estimatedRawPoints <= RAW_PROBE_MAX_POINTS) {
        return { tier: "raw", maxPoints: RAW_PROBE_MAX_POINTS };
      }
      return { tier: "hourly", maxPoints: ROLLUP_PROBE_MAX_POINTS };
    }
    case "7d":
      return { tier: "hourly", maxPoints: ROLLUP_PROBE_MAX_POINTS };
    case "30d":
      return { tier: "hourly", maxPoints: ROLLUP_PROBE_MAX_POINTS };
  }
}

type LatencyColumn = {
  key: string;
  samples: LatencySeriesPoint[];
  intervalMs: number | null;
};

type LatencyBucket = { index: number; sum: number; count: number; firstT: number; lastT: number };

function toLatencyColumn(key: string, series: PublicProbeSeriesResponse): LatencyColumn | null {
  if (series.ok !== true || series.points.length === 0) return null;

  if (series.tier === "raw") {
    const medianMs = computeMedianIntervalMs(series.points.map((point) => point.t));
    return {
      key,
      samples: series.points.map((point) => ({ t: point.t, value: point.ok ? point.latMs : null })),
      // Probe intervals are whole seconds; rounding drops the scheduling jitter in timestamps.
      intervalMs: medianMs === null ? null : Math.max(1000, Math.round(medianMs / 1000) * 1000),
    };
  }

  return {
    key,
    samples: series.points.map((point) => ({ t: point.t, value: point.latAvgMs })),
    intervalMs: series.intervalSec * 1000,
  };
}

function resolveBucketMs(windowMs: number, minIntervalMs: number, maxIntervalMs: number): number {
  const targetMs = windowMs / CHART_TARGET_BUCKETS;
  if (maxIntervalMs === 0) return targetMs;
  // A whole multiple of the slowest interval puts at least one sample of every task in each
  // bucket, so no task leaves buckets empty.
  const alignedMs = Math.ceil(targetMs / maxIntervalMs) * maxIntervalMs;
  // Narrower buckets keep one slow task from coarsening faster ones, but never go below the
  // fastest source: that would only interpolate points between its real samples.
  const capMs = Math.max(windowMs / CHART_MIN_BUCKETS, minIntervalMs);
  if (alignedMs <= capMs) return alignedMs;
  // Split the slowest interval into whole-millisecond buckets that divide it evenly, so its
  // samples keep a fixed spacing and hourly rollups stay on bucket starts. Whole milliseconds also
  // keep the bucket index arithmetic exact: a fractional width can round startMs past firstT.
  let parts = Math.floor(maxIntervalMs / capMs);
  while (parts > 1 && maxIntervalMs % parts !== 0) parts -= 1;
  return maxIntervalMs / parts;
}

function aggregateBuckets(
  samples: readonly LatencySeriesPoint[],
  startMs: number,
  bucketMs: number,
): LatencyBucket[] {
  const buckets: LatencyBucket[] = [];
  for (const sample of samples) {
    const index = Math.floor((sample.t - startMs) / bucketMs);
    let bucket = buckets.at(-1);
    if (bucket?.index !== index) {
      bucket = { index, sum: 0, count: 0, firstT: sample.t, lastT: sample.t };
      buckets.push(bucket);
    }
    bucket.lastT = sample.t;
    if (sample.value !== null) {
      bucket.sum += sample.value;
      bucket.count += 1;
    }
  }
  return buckets;
}

// Smooths the task's real bucket values, never bridged ones. An outage takes one empty slot in
// the window, as a missed probe would, so the levels on either side are not blended.
function smoothBucketValues(
  buckets: readonly LatencyBucket[],
  values: readonly (number | null)[],
  outageBefore: readonly boolean[],
): (number | null)[] {
  const points: LatencySeriesPoint[] = [];
  const positions: number[] = [];
  for (let i = 0; i < buckets.length; i += 1) {
    if (outageBefore[i]) points.push({ t: buckets[i - 1]!.lastT, value: null });
    positions.push(points.length);
    points.push({ t: buckets[i]!.firstT, value: values[i] });
  }
  const smoothed = smoothLatencySeries(points);
  return positions.map((position) => smoothed[position]!.value);
}

function fillLatencyColumn(
  rows: LatencyChartRow[],
  column: LatencyColumn,
  startMs: number,
  bucketMs: number,
  smooth: boolean,
): void {
  const buckets = aggregateBuckets(column.samples, startMs, bucketMs);
  const toleranceMs = OUTAGE_GAP_INTERVALS * (column.intervalMs ?? 0);
  const outageBefore = buckets.map(
    (bucket, i) => i > 0 && bucket.firstT - buckets[i - 1]!.lastT > toleranceMs,
  );
  const means = buckets.map((bucket) => (bucket.count > 0 ? bucket.sum / bucket.count : null));
  const values = smooth ? smoothBucketValues(buckets, means, outageBefore) : means;

  for (let i = 0; i < buckets.length; i += 1) {
    const bucket = buckets[i]!;
    const value = values[i];
    rows[bucket.index]![column.key] = value;

    // Bridge buckets this task skipped (a missed probe, or an interval wider than the bucket)
    // with the line it draws anyway; an outage stays a break.
    const from = i > 0 && !outageBefore[i] ? values[i - 1] : null;
    if (from !== null && value !== null) {
      const fromIndex = buckets[i - 1]!.index;
      const span = bucket.index - fromIndex;
      for (let step = 1; step < span; step += 1) {
        rows[fromIndex + step]![column.key] = from + ((value - from) * step) / span;
      }
    }
  }
}

/**
 * Resamples every task onto one shared grid of time buckets that covers the window
 * [fromMs, toMs). Lines then share x positions, so the tooltip shows every task at the hovered
 * time, dense series are averaged down, and time without data keeps its empty rows.
 * Smoothing runs on each task's real buckets before the buckets it skipped are bridged.
 */
export function buildLatencyChartRows(
  keys: readonly string[],
  seriesByKey: ReadonlyMap<string, PublicProbeSeriesResponse>,
  fromMs: number,
  toMs: number,
  { smooth = false }: { smooth?: boolean } = {},
): LatencyChartRow[] {
  const columns: LatencyColumn[] = [];
  for (const key of keys) {
    const series = seriesByKey.get(key);
    const column = series ? toLatencyColumn(key, series) : null;
    if (column) columns.push(column);
  }
  if (columns.length === 0) return [];

  let minIntervalMs = Infinity;
  let maxIntervalMs = 0;
  // A rollup bucket can start before the window, so samples may still widen the grid.
  let firstT = fromMs;
  let lastT = toMs - 1;
  for (const column of columns) {
    if (column.intervalMs !== null) {
      minIntervalMs = Math.min(minIntervalMs, column.intervalMs);
      maxIntervalMs = Math.max(maxIntervalMs, column.intervalMs);
    }
    firstT = Math.min(firstT, column.samples[0]!.t);
    lastT = Math.max(lastT, column.samples[column.samples.length - 1]!.t);
  }

  const bucketMs = resolveBucketMs(toMs - fromMs, minIntervalMs, maxIntervalMs);
  // Epoch-aligned buckets line up with hourly rollup starts.
  const startMs = Math.floor(firstT / bucketMs) * bucketMs;
  const rowCount = Math.floor((lastT - startMs) / bucketMs) + 1;
  const rows = Array.from({ length: rowCount }, (_, index) => {
    const row: LatencyChartRow = { t: startMs + index * bucketMs };
    for (const key of keys) row[key] = null;
    return row;
  });
  for (const column of columns) fillLatencyColumn(rows, column, startMs, bucketMs, smooth);
  return rows;
}

export function buildLatencyStats(series: PublicProbeSeriesResponse | undefined): ProbeTaskStats {
  if (!series || series.ok !== true) return EMPTY_PROBE_TASK_STATS;

  if (series.tier === "raw") {
    const values: number[] = [];
    const lossValues: number[] = [];
    const jitterValues: number[] = [];

    for (const point of series.points) {
      if (point.ok && point.latMs !== null) values.push(point.latMs);
      if (point.lossPct !== null) lossValues.push(point.lossPct);
      if (point.jitterMs !== null) jitterValues.push(point.jitterMs);
    }

    if (values.length === 0) return EMPTY_PROBE_TASK_STATS;

    values.sort((a, b) => a - b);

    let lossSum = 0;
    for (const v of lossValues) lossSum += v;

    let jitterSum = 0;
    for (const v of jitterValues) jitterSum += v;

    return {
      median: medianOfSorted(values),
      min: values[0]!,
      max: values[values.length - 1]!,
      lossAvg: lossValues.length > 0 ? lossSum / lossValues.length : null,
      jitterAvg: jitterValues.length > 0 ? jitterSum / jitterValues.length : null,
    };
  }

  let weightedSum = 0;
  let totalLatSamples = 0;
  let min = Infinity;
  let max = -Infinity;
  let weightedLossSum = 0;
  let totalLossSamples = 0;
  let weightedJitSum = 0;
  let totalJitSamples = 0;

  for (const point of series.points) {
    if (point.latSamples > 0 && point.latAvgMs !== null) {
      weightedSum += point.latAvgMs * point.latSamples;
      totalLatSamples += point.latSamples;
    }
    if (point.latMinMs !== null && point.latMinMs < min) min = point.latMinMs;
    if (point.latMaxMs !== null && point.latMaxMs > max) max = point.latMaxMs;
    if (point.lossSamples > 0 && point.lossAvgPct !== null) {
      weightedLossSum += point.lossAvgPct * point.lossSamples;
      totalLossSamples += point.lossSamples;
    }
    if (point.jitSamples > 0 && point.jitAvgMs !== null) {
      weightedJitSum += point.jitAvgMs * point.jitSamples;
      totalJitSamples += point.jitSamples;
    }
  }

  if (totalLatSamples === 0) return EMPTY_PROBE_TASK_STATS;

  return {
    median: weightedSum / totalLatSamples,
    min: Number.isFinite(min) ? min : null,
    max: Number.isFinite(max) ? max : null,
    lossAvg: totalLossSamples > 0 ? weightedLossSum / totalLossSamples : null,
    jitterAvg: totalJitSamples > 0 ? weightedJitSum / totalJitSamples : null,
  };
}
