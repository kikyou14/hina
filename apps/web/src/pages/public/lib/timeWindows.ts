export type TimeWindowOption<T extends string> = {
  label: string;
  value: T;
};

type TimeWindowConfig = {
  label: string;
  rangeMs: number;
};

export type MetricWindow = "live" | "4h" | "1d" | "7d" | "30d";

const METRIC_WINDOW_CONFIG = {
  live: { label: "Live", rangeMs: 3 * 60 * 1000 },
  "4h": { label: "4H", rangeMs: 4 * 60 * 60 * 1000 },
  "1d": { label: "1D", rangeMs: 24 * 60 * 60 * 1000 },
  "7d": { label: "7D", rangeMs: 7 * 24 * 60 * 60 * 1000 },
  "30d": { label: "30D", rangeMs: 30 * 24 * 60 * 60 * 1000 },
} as const satisfies Record<MetricWindow, TimeWindowConfig>;

export const METRIC_WINDOWS = [
  { label: METRIC_WINDOW_CONFIG.live.label, value: "live" },
  { label: METRIC_WINDOW_CONFIG["4h"].label, value: "4h" },
  { label: METRIC_WINDOW_CONFIG["1d"].label, value: "1d" },
  { label: METRIC_WINDOW_CONFIG["7d"].label, value: "7d" },
  { label: METRIC_WINDOW_CONFIG["30d"].label, value: "30d" },
] as const satisfies readonly TimeWindowOption<MetricWindow>[];

export type LatencyWindow = "1h" | "6h" | "12h" | "1d" | "7d" | "30d";

const LATENCY_WINDOW_CONFIG = {
  "1h": { label: "1H", rangeMs: 60 * 60 * 1000 },
  "6h": { label: "6H", rangeMs: 6 * 60 * 60 * 1000 },
  "12h": { label: "12H", rangeMs: 12 * 60 * 60 * 1000 },
  "1d": { label: "1D", rangeMs: 24 * 60 * 60 * 1000 },
  "7d": { label: "7D", rangeMs: 7 * 24 * 60 * 60 * 1000 },
  "30d": { label: "30D", rangeMs: 30 * 24 * 60 * 60 * 1000 },
} as const satisfies Record<LatencyWindow, TimeWindowConfig>;

export const LATENCY_WINDOWS = [
  { label: LATENCY_WINDOW_CONFIG["1h"].label, value: "1h" },
  { label: LATENCY_WINDOW_CONFIG["6h"].label, value: "6h" },
  { label: LATENCY_WINDOW_CONFIG["12h"].label, value: "12h" },
  { label: LATENCY_WINDOW_CONFIG["1d"].label, value: "1d" },
  { label: LATENCY_WINDOW_CONFIG["7d"].label, value: "7d" },
  { label: LATENCY_WINDOW_CONFIG["30d"].label, value: "30d" },
] as const satisfies readonly TimeWindowOption<LatencyWindow>[];

export function getMetricWindowRangeMs(window: MetricWindow): number {
  return METRIC_WINDOW_CONFIG[window].rangeMs;
}

export function getLatencyWindowRangeMs(window: LatencyWindow): number {
  return LATENCY_WINDOW_CONFIG[window].rangeMs;
}
