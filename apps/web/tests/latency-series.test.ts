import { describe, expect, test } from "bun:test";

import type { PublicProbeSeriesResponse } from "../src/api/public";
import {
  buildLatencyChartRows,
  computeMedianIntervalMs,
  type LatencyChartRow,
  type LatencySeriesPoint,
  smoothLatencySeries,
} from "../src/pages/public/lib/latencyChart";

describe("computeMedianIntervalMs", () => {
  test("uses the median spacing for irregular raw samples", () => {
    expect(computeMedianIntervalMs([0, 60_000, 120_000, 360_000, 420_000])).toBe(60_000);
  });
});

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
// Midnight UTC, so minute and hour buckets start exactly here.
const BASE_MS = Date.UTC(2026, 10, 30);

type RawPoint = { t: number; latMs: number | null };

function rawSeries(taskId: string, points: readonly RawPoint[]): PublicProbeSeriesResponse {
  return {
    ok: true,
    tier: "raw",
    intervalSec: null,
    agentId: "agent",
    taskId,
    fromMs: 0,
    toMs: 0,
    maxPoints: 50_000,
    points: points.map(({ t, latMs }) => ({
      t,
      ok: latMs !== null,
      latMs,
      lossPct: null,
      jitterMs: null,
    })),
  };
}

function hourlySeries(
  taskId: string,
  points: ReadonlyArray<{ t: number; latAvgMs: number }>,
): PublicProbeSeriesResponse {
  return {
    ok: true,
    tier: "hourly",
    intervalSec: 3600,
    agentId: "agent",
    taskId,
    fromMs: 0,
    toMs: 0,
    maxPoints: 20_000,
    points: points.map(({ t, latAvgMs }) => ({
      t,
      samples: 60,
      okSamples: 60,
      latSamples: 60,
      latAvgMs,
      latMinMs: latAvgMs,
      latMaxMs: latAvgMs,
      lossSamples: 0,
      lossAvgPct: null,
      lossMaxPct: null,
      jitSamples: 0,
      jitAvgMs: null,
      jitMaxMs: null,
    })),
  };
}

function everyInterval(
  fromMs: number,
  toMs: number,
  intervalMs: number,
  latMs: (t: number) => number | null,
): RawPoint[] {
  const points: RawPoint[] = [];
  for (let t = fromMs; t < toMs; t += intervalMs) points.push({ t, latMs: latMs(t) });
  return points;
}

function columnOf(rows: readonly LatencyChartRow[], key: string): Array<number | null> {
  return rows.map((row) => row[key] ?? null);
}

describe("buildLatencyChartRows", () => {
  test("puts tasks with different intervals and phases on shared rows", () => {
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(BASE_MS + 3_217, BASE_MS + HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "sg",
        rawSeries(
          "sg",
          everyInterval(BASE_MS + 41_503, BASE_MS + HOUR_MS, MINUTE_MS, () => 70),
        ),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "sg"], series, BASE_MS, BASE_MS + HOUR_MS);
    expect(rows.map((row) => row.t)).toEqual(
      Array.from({ length: 60 }, (_, index) => BASE_MS + index * MINUTE_MS),
    );
    expect(rows.every((row) => row.hk === 20 && row.sg === 70)).toBe(true);
  });

  test("averages a bucket and ignores failed probes in it", () => {
    const hkLatencies = [10, 20, null, 30, 40, 50, null, null, null, null, null, null];
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          hkLatencies.map((latMs, index) => ({ t: BASE_MS + index * 10 * SECOND_MS, latMs })),
        ),
      ],
      [
        "sg",
        rawSeries("sg", [
          { t: BASE_MS + 5 * SECOND_MS, latMs: 70 },
          { t: BASE_MS + MINUTE_MS + 5 * SECOND_MS, latMs: 71 },
        ]),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "sg"], series, BASE_MS, BASE_MS + HOUR_MS);
    expect(columnOf(rows, "hk").slice(0, 2)).toEqual([30, null]);
    expect(columnOf(rows, "sg").slice(0, 2)).toEqual([70, 71]);
  });

  test("bridges a single missed probe but breaks the line on an outage", () => {
    const minuteOf = (t: number) => Math.floor((t - BASE_MS) / MINUTE_MS);
    const points = everyInterval(
      BASE_MS + 5 * SECOND_MS,
      BASE_MS + HOUR_MS,
      MINUTE_MS,
      (t) => 100 + minuteOf(t),
    ).filter(({ t }) => minuteOf(t) !== 10 && (minuteOf(t) < 30 || minuteOf(t) > 34));
    const rows = buildLatencyChartRows(
      ["sg"],
      new Map([["sg", rawSeries("sg", points)]]),
      BASE_MS,
      BASE_MS + HOUR_MS,
    );
    const values = columnOf(rows, "sg");
    expect(values.slice(9, 12)).toEqual([109, 110, 111]);
    expect(values.slice(29, 36)).toEqual([129, null, null, null, null, null, 135]);
  });

  test("spans the whole window around the samples", () => {
    // A task that started 40 minutes ago and went offline 10 minutes ago, in a one hour window.
    const points = everyInterval(
      BASE_MS + 20 * MINUTE_MS,
      BASE_MS + 50 * MINUTE_MS,
      MINUTE_MS,
      () => 70,
    );
    const rows = buildLatencyChartRows(
      ["sg"],
      new Map([["sg", rawSeries("sg", points)]]),
      BASE_MS,
      BASE_MS + HOUR_MS,
    );
    expect(rows.map((row) => row.t)).toEqual(
      Array.from({ length: 60 }, (_, index) => BASE_MS + index * MINUTE_MS),
    );
    const values = columnOf(rows, "sg");
    expect(values.slice(0, 20).every((value) => value === null)).toBe(true);
    expect(values.slice(20, 50).every((value) => value === 70)).toBe(true);
    expect(values.slice(50).every((value) => value === null)).toBe(true);
  });

  test("widens the grid for a rollup bucket that starts before the window", () => {
    // Half-hour buckets would start the grid at 00:30, after the 00:00 rollup holding 00:45.
    const fromMs = BASE_MS + 45 * MINUTE_MS;
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(fromMs, fromMs + HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "sg",
        hourlySeries("sg", [
          { t: BASE_MS, latAvgMs: 70 },
          { t: BASE_MS + HOUR_MS, latAvgMs: 80 },
        ]),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "sg"], series, fromMs, fromMs + 24 * HOUR_MS);
    expect(rows).toHaveLength(50);
    expect(rows.slice(0, 2)).toEqual([
      { t: BASE_MS, hk: null, sg: 70 },
      { t: BASE_MS + 30 * MINUTE_MS, hk: 20, sg: 75 },
    ]);
  });

  test("keeps whole-hour rows for hourly rollups", () => {
    const series = new Map([
      [
        "sg",
        hourlySeries("sg", [
          { t: BASE_MS, latAvgMs: 70 },
          { t: BASE_MS + HOUR_MS, latAvgMs: 72 },
          { t: BASE_MS + 2 * HOUR_MS, latAvgMs: 74 },
        ]),
      ],
      [
        "bj",
        hourlySeries("bj", [
          { t: BASE_MS + HOUR_MS, latAvgMs: 190 },
          { t: BASE_MS + 2 * HOUR_MS, latAvgMs: 195 },
        ]),
      ],
    ]);
    const rows = buildLatencyChartRows(["sg", "bj"], series, BASE_MS, BASE_MS + 7 * 24 * HOUR_MS);
    expect(rows).toHaveLength(7 * 24);
    expect(rows.slice(0, 3)).toEqual([
      { t: BASE_MS, sg: 70, bj: null },
      { t: BASE_MS + HOUR_MS, sg: 72, bj: 190 },
      { t: BASE_MS + 2 * HOUR_MS, sg: 74, bj: 195 },
    ]);
  });

  test("keeps a slow task from collapsing a short window", () => {
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(BASE_MS, BASE_MS + HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "slow",
        rawSeries(
          "slow",
          everyInterval(
            BASE_MS,
            BASE_MS + HOUR_MS,
            5 * MINUTE_MS,
            (t) => 100 + (t - BASE_MS) / MINUTE_MS,
          ),
        ),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "slow"], series, BASE_MS, BASE_MS + HOUR_MS);
    expect(rows).toHaveLength(60);
    expect(rows[1]!.t - rows[0]!.t).toBe(MINUTE_MS);
    expect(columnOf(rows, "slow").slice(0, 6)).toEqual([100, 101, 102, 103, 104, 105]);
  });

  test("keeps a null entry for selected tasks without data", () => {
    expect(buildLatencyChartRows(["sg"], new Map(), BASE_MS, BASE_MS + HOUR_MS)).toEqual([]);
    const series = new Map([["sg", rawSeries("sg", [{ t: BASE_MS, latMs: 70 }])]]);
    const rows = buildLatencyChartRows(["sg", "missing"], series, BASE_MS, BASE_MS + HOUR_MS);
    expect(rows[0]).toEqual({ t: BASE_MS, sg: 70, missing: null });
  });

  test("never cuts buckets finer than the fastest source", () => {
    const hours = [0, 1, 2, 3];
    const hourly = new Map([
      [
        "sg",
        hourlySeries(
          "sg",
          hours.map((hour) => ({ t: BASE_MS + hour * HOUR_MS, latAvgMs: 70 + hour })),
        ),
      ],
    ]);
    const hourlyRows = buildLatencyChartRows(["sg"], hourly, BASE_MS, BASE_MS + 24 * HOUR_MS);
    expect(hourlyRows).toHaveLength(24);
    expect(hourlyRows.slice(0, 4)).toEqual(
      hours.map((hour) => ({ t: BASE_MS + hour * HOUR_MS, sg: 70 + hour })),
    );

    const slow = new Map([
      [
        "slow",
        rawSeries(
          "slow",
          everyInterval(BASE_MS, BASE_MS + HOUR_MS, 5 * MINUTE_MS, () => 100),
        ),
      ],
    ]);
    const rows = buildLatencyChartRows(["slow"], slow, BASE_MS, BASE_MS + HOUR_MS);
    expect(rows).toHaveLength(12);
    expect(rows[1]!.t - rows[0]!.t).toBe(5 * MINUTE_MS);
  });

  test("keeps hourly rollups on bucket starts next to raw data", () => {
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(BASE_MS, BASE_MS + 2 * HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "sg",
        hourlySeries("sg", [
          { t: BASE_MS, latAvgMs: 70 },
          { t: BASE_MS + HOUR_MS, latAvgMs: 80 },
        ]),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "sg"], series, BASE_MS, BASE_MS + 24 * HOUR_MS);
    expect(rows.slice(0, 4).map((row) => row.t - BASE_MS)).toEqual(
      [0, 30, 60, 90].map((m) => m * MINUTE_MS),
    );
    expect(columnOf(rows, "sg").slice(0, 4)).toEqual([70, 75, 80, null]);
  });

  test("keeps buckets whole milliseconds when the slowest interval does not split evenly", () => {
    // 206 s splits into three buckets only as 68666.67 ms. Starting on a whole multiple of 206 s,
    // that width rounded the grid start past the first sample, which then indexed row -1.
    const startMs = 8_718_431 * 206 * SECOND_MS;
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(startMs, startMs + HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "slow",
        rawSeries(
          "slow",
          everyInterval(startMs, startMs + HOUR_MS, 206 * SECOND_MS, () => 100),
        ),
      ],
    ]);
    const rows = buildLatencyChartRows(["hk", "slow"], series, startMs, startMs + HOUR_MS);
    expect(rows.map((row) => row.t - startMs)).toEqual(
      Array.from({ length: 35 }, (_, i) => i * 103 * SECOND_MS),
    );
  });

  test("smooths a slow task on its real samples before bridging", () => {
    // A one-sample spike in a 5 minute task, drawn on 1 minute buckets next to a 10 s task.
    const series = new Map([
      [
        "hk",
        rawSeries(
          "hk",
          everyInterval(BASE_MS, BASE_MS + HOUR_MS, 10 * SECOND_MS, () => 20),
        ),
      ],
      [
        "slow",
        rawSeries(
          "slow",
          everyInterval(BASE_MS, BASE_MS + HOUR_MS, 5 * MINUTE_MS, (t) =>
            t === BASE_MS + 25 * MINUTE_MS ? 1000 : 10,
          ),
        ),
      ],
    ]);
    const raw = columnOf(
      buildLatencyChartRows(["hk", "slow"], series, BASE_MS, BASE_MS + HOUR_MS),
      "slow",
    );
    expect(raw[24]).toBe(802);
    const smoothed = columnOf(
      buildLatencyChartRows(["hk", "slow"], series, BASE_MS, BASE_MS + HOUR_MS, { smooth: true }),
      "slow",
    );
    expect(smoothed.slice(0, 56).every((value) => value === 10)).toBe(true);
  });

  test("keeps an outage out of the smoothing window", () => {
    // The straggler before the outage has too few valid neighbors and must not take the level
    // that only resumes after the outage.
    const points = (
      [
        [0, 10],
        [1, 10],
        [2, null],
        [3, null],
        [4, 10],
        [15, 500],
        [16, 500],
        [17, 500],
        [18, 500],
        [19, 500],
      ] as const
    ).map(([minute, latMs]) => ({ t: BASE_MS + minute * MINUTE_MS + 5 * SECOND_MS, latMs }));
    const rows = buildLatencyChartRows(
      ["sg"],
      new Map([["sg", rawSeries("sg", points)]]),
      BASE_MS,
      BASE_MS + HOUR_MS,
      { smooth: true },
    );
    expect(columnOf(rows, "sg").slice(0, 20)).toEqual([
      10,
      10,
      null,
      null,
      null,
      ...Array.from({ length: 10 }, () => null),
      500,
      500,
      500,
      500,
      500,
    ]);
  });
});

const SMOOTH_INTERVAL_MS = 1000;

function makeSeries(values: ReadonlyArray<number | null>, startT = 0): LatencySeriesPoint[] {
  return values.map((value, index) => ({ t: startT + index * SMOOTH_INTERVAL_MS, value }));
}

function valuesOf(points: readonly LatencySeriesPoint[]): Array<number | null> {
  return points.map((point) => point.value);
}

describe("smoothLatencySeries", () => {
  test("returns empty input unchanged", () => {
    expect(smoothLatencySeries([])).toEqual([]);
  });

  test("returns short series unchanged", () => {
    expect(valuesOf(smoothLatencySeries(makeSeries([10, 1000])))).toEqual([10, 1000]);
  });

  test("returns an all-null series unchanged", () => {
    expect(valuesOf(smoothLatencySeries(makeSeries([null, null, null])))).toEqual([
      null,
      null,
      null,
    ]);
  });

  test("keeps timestamps and length, does not mutate input", () => {
    const input = makeSeries([10, 500, 10, 10, 10]);
    const snapshot = structuredClone(input);
    const output = smoothLatencySeries(input);
    expect(output.map((point) => point.t)).toEqual(input.map((point) => point.t));
    expect(output).toHaveLength(input.length);
    expect(input).toEqual(snapshot);
  });

  test("removes an isolated one-point spike", () => {
    const output = smoothLatencySeries(makeSeries([10, 10, 10, 1000, 10, 10, 10]));
    expect(valuesOf(output)).toEqual([10, 10, 10, 10, 10, 10, 10]);
  });

  test("removes a two-point spike with the default window", () => {
    const output = smoothLatencySeries(makeSeries([10, 10, 10, 1000, 1000, 10, 10, 10]));
    expect(valuesOf(output)).toEqual([10, 10, 10, 10, 10, 10, 10, 10]);
  });

  test("preserves a sustained three-point elevation", () => {
    const output = smoothLatencySeries(makeSeries([10, 10, 1000, 1000, 1000, 10, 10]));
    expect(valuesOf(output)).toEqual([10, 10, 1000, 1000, 1000, 10, 10]);
  });

  test("keeps step changes sharp without inventing intermediate values", () => {
    const output = smoothLatencySeries(makeSeries([10, 10, 10, 10, 100, 100, 100, 100]));
    expect(valuesOf(output)).toEqual([10, 10, 10, 10, 100, 100, 100, 100]);
  });

  test("preserves nulls and smooths around them", () => {
    const output = smoothLatencySeries(makeSeries([10, null, 10, 12, 10]));
    expect(valuesOf(output)).toEqual([10, null, 10, 10, 10]);
  });

  test("does not invent intermediate values when a null makes the window even", () => {
    // Filtering the null out of the centered window leaves 4 values; the even
    // median must not average the middle pair (505) but keep a real sample.
    expect(valuesOf(smoothLatencySeries(makeSeries([10, null, 10, 1000, 1000])))).toEqual([
      10,
      null,
      10,
      1000,
      1000,
    ]);
    expect(valuesOf(smoothLatencySeries(makeSeries([10, 10, 1000, null, 1000])))).toEqual([
      10,
      10,
      1000,
      null,
      1000,
    ]);
  });

  test("keeps levels distinct across a gap without inventing intermediate values", () => {
    // The window crosses gaps, but the median plus the closest-sample
    // tie-break keeps each side at its own level instead of blending them.
    // The failure-flanked straggler before the gap merges into the outage.
    const left = makeSeries([10, 10, null, null, 10]);
    const gapMarker: LatencySeriesPoint = { t: 5_000, value: null };
    const right = makeSeries([500, 500, 500, 500, 500], 60_000);
    const output = smoothLatencySeries([...left, gapMarker, ...right]);
    expect(valuesOf(output)).toEqual([10, 10, null, null, null, null, 500, 500, 500, 500, 500]);
  });

  test("smooths an isolated spike before a time gap using both sides", () => {
    const left = makeSeries([10, 10, 1000]);
    const right = makeSeries([10, 10, 10, 10], 60_000);
    const output = smoothLatencySeries([...left, ...right]);
    expect(valuesOf(output)).toEqual([10, 10, 10, 10, 10, 10, 10]);
  });

  test("smooths an isolated spike right before a gap marker", () => {
    // The marker occupies a window slot without contributing a value; it must
    // not shield the preceding spike from the samples across the outage.
    const left = makeSeries([10, 10, 1000]);
    const gapMarker: LatencySeriesPoint = { t: 3_000, value: null };
    const right = makeSeries([10, 10, 10, 10], 60_000);
    const output = smoothLatencySeries([...left, gapMarker, ...right]);
    expect(valuesOf(output)).toEqual([10, 10, 10, null, 10, 10, 10, 10]);
  });

  test("nulls an isolated success surrounded by failed probes", () => {
    // One high-latency success inside a run of failures has no valid
    // neighbors to smooth against; it must merge into the outage instead of
    // surviving and stretching the Y axis.
    const output = smoothLatencySeries(
      makeSeries([10, 10, 10, null, null, 1000, null, null, 10, 10, 10]),
    );
    expect(valuesOf(output)).toEqual([10, 10, 10, null, null, null, null, null, 10, 10, 10]);
  });

  test("smooths an outage-edge spike toward the healthy side", () => {
    const output = smoothLatencySeries(makeSeries([10, 10, 1000, null, null, null, 10, 10]));
    expect(valuesOf(output)).toEqual([10, 10, 10, null, null, null, 10, 10]);
  });

  test("preserves a sustained degradation cluster inside an outage", () => {
    const output = smoothLatencySeries(makeSeries([null, null, 900, 1000, 1100, null, null]));
    expect(valuesOf(output)).toEqual([null, null, 1000, 1000, 1000, null, null]);
  });

  test("keeps values when valid samples reach half of the window", () => {
    const output = smoothLatencySeries(makeSeries([10, null, 12, null, 10]));
    expect(valuesOf(output)).toEqual([10, null, 10, null, 10]);
  });

  test("smooths a spike right after a gap marker", () => {
    // First probe after an outage often carries an elevated latency; it must
    // be judged against neighbors across the gap instead of passing through.
    const left = makeSeries([10, 10]);
    const gapMarker: LatencySeriesPoint = { t: 2_000, value: null };
    const right = makeSeries([1000, 10, 10], 60_000);
    const output = smoothLatencySeries([...left, gapMarker, ...right]);
    expect(valuesOf(output)).toEqual([10, 10, null, 10, 10, 10]);
  });

  test("wider windows remove longer spikes", () => {
    const spike = makeSeries([10, 10, 10, 1000, 1000, 1000, 10, 10, 10]);
    expect(valuesOf(smoothLatencySeries(spike, 5))).toEqual([
      10, 10, 10, 1000, 1000, 1000, 10, 10, 10,
    ]);
    expect(valuesOf(smoothLatencySeries(spike, 7))).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10]);
  });
});
