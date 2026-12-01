import { Eye, EyeOff, Globe } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  DefaultZIndexes,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

import type { PublicAgentProbeLatestResponse, PublicProbeSeriesResponse } from "@/api/public";
import { ChartPlaceholder } from "@/components/charts/ChartPlaceholder";
import { useSiteConfig } from "@/components/SiteConfigProvider";
import { Toggle } from "@/components/ui/toggle";
import { getUserErrorMessage } from "@/lib/userErrors";
import { cn } from "@/lib/utils";

import { useTimeAxis } from "../hooks/useTimeAxis";
import { formatLocalDateTime, formatMsNumber } from "../lib/chartHelpers";
import {
  buildLatencyChartRows,
  EMPTY_PROBE_TASK_STATS,
  isolateLatencyLine,
  type LatencyChartRow,
  type LatencyLineSpec,
  type ProbeTaskStats,
  toggleLatencyLine,
} from "../lib/latencyChart";
import { LATENCY_WINDOWS, type LatencyWindow } from "../lib/timeWindows";
import { TimeRangeSelector } from "./MetricAreaChart";

/** Short sample of a series line, dashed like the line it stands for. */
function LineKey(props: { stroke: string; dash: string | undefined }) {
  return (
    <svg width="16" height="4" className="shrink-0" aria-hidden="true">
      <line
        x1="0"
        y1="2"
        x2="16"
        y2="2"
        stroke={props.stroke}
        strokeWidth={2}
        strokeDasharray={props.dash}
      />
    </svg>
  );
}

function CustomTooltip({
  active,
  payload,
  label,
  lineByKey,
}: {
  active?: boolean;
  payload?: Array<{ dataKey?: string | number; name: string; value: number | null; color: string }>;
  label?: number;
  lineByKey: ReadonlyMap<string, LatencyLineSpec>;
}) {
  const { timezone } = useSiteConfig();
  if (!active || !payload?.length) return null;
  return (
    <div className="border-border bg-card/95 rounded-lg border px-3 py-2 shadow-xl backdrop-blur-sm">
      <p className="text-muted-foreground mb-1.5 text-xs">
        {formatLocalDateTime(Number(label), timezone)}
      </p>
      {payload.map((entry) => {
        const line = lineByKey.get(String(entry.dataKey));
        return (
          <p key={entry.dataKey ?? entry.name} className="flex items-center gap-2 text-sm">
            <LineKey stroke={line?.stroke ?? entry.color} dash={line?.dash} />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="text-foreground ml-auto pl-3 font-medium tabular-nums">
              {typeof entry.value === "number" ? formatMsNumber(entry.value) : "-"}
            </span>
          </p>
        );
      })}
    </div>
  );
}

const AXIS_TICK_FILL = "var(--color-muted-foreground)";
const SMOOTH_STORAGE_KEY = "hina.public.latencySmooth";

function readStoredSmooth(): boolean {
  try {
    return localStorage.getItem(SMOOTH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function LatencyLineChart(props: {
  data: readonly LatencyChartRow[];
  lines: readonly LatencyLineSpec[];
  /** Line to bring forward while its legend item is hovered; the others fade back. */
  highlightKey: string | null;
  fromMs: number;
  toMs: number;
}) {
  const { highlightKey } = props;
  const axis = useTimeAxis(props.fromMs, props.toMs);
  const lineByKey = React.useMemo(
    () => new Map(props.lines.map((line) => [line.key, line])),
    [props.lines],
  );
  return (
    <ResponsiveContainer width="100%" height="100%" onResize={axis.onResize}>
      <LineChart
        data={props.data as LatencyChartRow[]}
        margin={{ top: 5, right: 10, left: -10, bottom: 0 }}
      >
        <CartesianGrid
          strokeDasharray="3 3"
          stroke="color-mix(in oklch, var(--color-muted-foreground) 8%, transparent)"
        />
        <XAxis
          dataKey="t"
          type="number"
          domain={[props.fromMs, props.toMs]}
          ticks={axis.ticks}
          tickFormatter={axis.formatTick}
          tick={{ fill: AXIS_TICK_FILL, fontSize: 10 }}
          tickLine={false}
          axisLine={false}
          interval="preserveStartEnd"
          minTickGap={16}
        />
        <YAxis
          tick={{ fill: AXIS_TICK_FILL, fontSize: 10 }}
          tickLine={false}
          axisLine={false}
          tickFormatter={(v) => `${v} ms`}
          width={55}
          domain={[0, "auto"]}
        />
        <Tooltip content={<CustomTooltip lineByKey={lineByKey} />} />
        {props.lines.map((l) => (
          <Line
            key={l.key}
            type="linear"
            dataKey={l.key}
            stroke={l.stroke}
            strokeDasharray={l.dash}
            strokeWidth={l.key === highlightKey ? 2.5 : 1.5}
            strokeOpacity={highlightKey === null || l.key === highlightKey ? 1 : 0.15}
            // Recharts portals lines into one layer per zIndex, so JSX order cannot set paint
            // order. One layer up puts the highlighted line on top, still under the axes.
            zIndex={l.key === highlightKey ? DefaultZIndexes.line + 1 : DefaultZIndexes.line}
            dot={false}
            activeDot={{ r: 3, strokeWidth: 0, fill: l.stroke }}
            name={l.name}
            isAnimationActive={false}
            connectNulls={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

const MemoLatencyLineChart = React.memo(LatencyLineChart);

function formatLatencyStat(value: number | null): string {
  return value === null ? "-" : `${value.toFixed(1)}ms`;
}

/** Color bar of a legend item; a dashed line gets a dashed bar. */
function LegendBar(props: { stroke: string; dash: string | undefined }) {
  return (
    <span
      aria-hidden="true"
      className="h-8 w-1 shrink-0 rounded-full"
      style={{
        background: props.dash
          ? `repeating-linear-gradient(to bottom, ${props.stroke} 0 5px, transparent 5px 8px)`
          : props.stroke,
      }}
    />
  );
}

function LegendItemBody(props: { line: LatencyLineSpec; stats: ProbeTaskStats; hidden: boolean }) {
  const { t } = useTranslation();
  const s = props.stats;
  return (
    <>
      <LegendBar
        stroke={props.hidden ? "var(--color-muted-foreground)" : props.line.stroke}
        dash={props.line.dash}
      />
      <div className="min-w-0">
        <p className="text-muted-foreground text-xs font-medium">{props.line.name}</p>
        {s.median !== null ? (
          <div>
            <p className="text-muted-foreground/80 font-mono text-xs">
              {t("publicAgent.latency.statsMedian")}:{" "}
              <span className="text-foreground font-medium">{formatLatencyStat(s.median)}</span>
              {" / "}
              {t("publicAgent.latency.statsMin")}: {formatLatencyStat(s.min)}
              {" / "}
              {t("publicAgent.latency.statsMax")}: {formatLatencyStat(s.max)}
            </p>
            {(s.lossAvg !== null || s.jitterAvg !== null) && (
              <p className="text-muted-foreground/60 font-mono text-xs">
                {s.lossAvg !== null && (
                  <>
                    {t("publicAgent.latency.loss")}: {s.lossAvg.toFixed(1)}%
                  </>
                )}
                {s.lossAvg !== null && s.jitterAvg !== null && " / "}
                {s.jitterAvg !== null && (
                  <>
                    {t("publicAgent.latency.jitter")}: {formatLatencyStat(s.jitterAvg)}
                  </>
                )}
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground/60 font-mono text-xs">-</p>
        )}
      </div>
    </>
  );
}

type LegendActions = {
  onIsolate: (key: string) => void;
  onToggle: (key: string) => void;
  onHighlight: (key: string) => void;
  onClearHighlight: (key: string) => void;
};

function LatencyLegendItem(
  props: LegendActions & {
    line: LatencyLineSpec;
    stats: ProbeTaskStats;
    hidden: boolean;
    /** The only line on the chart: clicking it brings the others back. */
    soleVisible: boolean;
  },
) {
  const { t } = useTranslation();
  const { line, hidden } = props;
  const toggleLabel = t(hidden ? "publicAgent.latency.showLine" : "publicAgent.latency.hideLine", {
    name: line.name,
  });

  return (
    <div
      className={cn(
        "group hover:bg-muted/40 flex items-start rounded-lg transition-[background-color,opacity] duration-200",
        hidden && "opacity-40",
      )}
      onPointerEnter={(event) => {
        // A touch tap leaves a sticky hover behind, so only a mouse highlights.
        if (event.pointerType === "mouse") props.onHighlight(line.key);
      }}
      onPointerLeave={() => props.onClearHighlight(line.key)}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) props.onHighlight(line.key);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) props.onClearHighlight(line.key);
      }}
    >
      <button
        type="button"
        title={t(
          props.soleVisible ? "publicAgent.latency.showAll" : "publicAgent.latency.showOnly",
        )}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) props.onToggle(line.key);
          else props.onIsolate(line.key);
        }}
        className="focus-visible:ring-ring/50 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 text-left outline-none focus-visible:ring-2"
      >
        <LegendItemBody line={line} stats={props.stats} hidden={hidden} />
      </button>
      <button
        type="button"
        title={toggleLabel}
        aria-label={toggleLabel}
        onClick={() => props.onToggle(line.key)}
        className={cn(
          "text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/50 mt-1 mr-1 flex size-6 shrink-0 items-center justify-center rounded-md transition-opacity outline-none focus-visible:ring-2",
          // A hidden item keeps its closed eye in view; touch screens have no hover to reveal it.
          hidden
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
      </button>
    </div>
  );
}

function LatencyLegend(
  props: LegendActions & {
    lines: readonly LatencyLineSpec[];
    hiddenTaskIds: ReadonlySet<string>;
    visibleCount: number;
    statsByTaskId: ReadonlyMap<string, ProbeTaskStats>;
    onShowAll: () => void;
  },
) {
  const { t } = useTranslation();
  const total = props.lines.length;
  // A single task has nothing to isolate or hide.
  const interactive = total > 1;
  const allVisible = props.visibleCount === total;

  return (
    <div className="border-border/50 bg-muted/30 border-t px-5 py-3">
      {interactive ? (
        // Fixed height, so the show-all button appearing never pushes the items down.
        <div className="mb-2 flex min-h-6 items-center justify-between gap-3 text-xs">
          <p className="text-muted-foreground">
            {allVisible
              ? t("publicAgent.latency.legendHint")
              : t("publicAgent.latency.visibleCount", { visible: props.visibleCount, total })}
          </p>
          {allVisible ? null : (
            <button
              type="button"
              onClick={props.onShowAll}
              className="text-foreground hover:bg-muted focus-visible:ring-ring/50 rounded-md px-2 py-0.5 font-medium transition-colors outline-none focus-visible:ring-2"
            >
              {t("publicAgent.latency.showAll")}
            </button>
          )}
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {props.lines.map((line) => {
          const stats = props.statsByTaskId.get(line.key) ?? EMPTY_PROBE_TASK_STATS;
          if (!interactive) {
            return (
              <div key={line.key} className="flex items-center gap-3 px-2 py-1">
                <LegendItemBody line={line} stats={stats} hidden={false} />
              </div>
            );
          }
          const hidden = props.hiddenTaskIds.has(line.key);
          return (
            <LatencyLegendItem
              key={line.key}
              line={line}
              stats={stats}
              hidden={hidden}
              soleVisible={!hidden && props.visibleCount === 1}
              onIsolate={props.onIsolate}
              onToggle={props.onToggle}
              onHighlight={props.onHighlight}
              onClearHighlight={props.onClearHighlight}
            />
          );
        })}
      </div>
    </div>
  );
}

export type LatencyCardProps = {
  probeLatestLoading: boolean;
  probeLatestError: Error | null;
  allProbeResults: PublicAgentProbeLatestResponse["results"];
  latencyWindow: LatencyWindow;
  setLatencyWindow: React.Dispatch<React.SetStateAction<LatencyWindow>>;
  latencyFromMs: number;
  latencyToMs: number;
  latencySeriesByTaskId: ReadonlyMap<string, PublicProbeSeriesResponse>;
  /** Every latency task in display order; the legend hides lines without dropping their data. */
  latencyLines: readonly LatencyLineSpec[];
  latencyStatsByTaskId: ReadonlyMap<string, ProbeTaskStats>;
  latencySeriesLoading: boolean;
  firstProbeSeriesError: Error | null;
};

function getLatencyWindowLabel(window: LatencyWindow): string {
  return LATENCY_WINDOWS.find((option) => option.value === window)?.label ?? window.toUpperCase();
}

function LatencyLoadingOverlay(props: { window: LatencyWindow }) {
  const { t } = useTranslation();
  const windowLabel = getLatencyWindowLabel(props.window);

  return (
    <div className="absolute inset-0 z-10 overflow-hidden">
      <div className="from-background/96 via-background/92 to-muted/75 absolute inset-0 bg-linear-to-br backdrop-blur-md" />
      <div className="absolute top-6 -left-10 h-28 w-28 rounded-full bg-cyan-500/12 blur-3xl" />
      <div className="absolute -right-6 bottom-0 h-32 w-32 rounded-full bg-emerald-500/12 blur-3xl" />

      <div className="relative flex h-full items-center justify-center px-4">
        <div className="border-border/60 bg-card/82 w-full max-w-xl rounded-[22px] border p-5 shadow-2xl shadow-black/5 backdrop-blur-xl">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-muted-foreground font-mono text-[10px] tracking-[0.28em] uppercase">
                {windowLabel}
              </p>
              <h3 className="text-foreground text-sm font-semibold">
                {t("publicAgent.latency.loadingTitle")}
              </h3>
              <p className="text-muted-foreground max-w-sm text-xs leading-5">
                {t("publicAgent.latency.loadingDescription", { window: windowLabel })}
              </p>
            </div>

            <div className="border-border/60 bg-background/80 relative flex size-11 shrink-0 items-center justify-center rounded-2xl border">
              <span className="absolute size-7 animate-spin rounded-full border-2 border-emerald-500/15 border-t-emerald-500" />
              <span className="size-1.5 rounded-full bg-emerald-500 shadow-[0_0_18px_rgba(16,185,129,0.65)]" />
            </div>
          </div>

          <div className="border-border/40 bg-background/45 mt-5 overflow-hidden rounded-2xl border p-3">
            <div className="mb-3 flex items-center gap-2">
              <span className="h-2.5 w-14 rounded-full bg-emerald-500/15" />
              <span className="h-2.5 w-12 rounded-full bg-cyan-500/15" />
              <span className="h-2.5 w-10 rounded-full bg-amber-500/15" />
            </div>

            <div className="relative h-28">
              <div className="border-border/30 absolute inset-x-0 top-4 border-t border-dashed" />
              <div className="border-border/25 absolute inset-x-0 top-1/2 border-t border-dashed" />
              <div className="border-border/30 absolute inset-x-0 bottom-4 border-t border-dashed" />

              <svg viewBox="0 0 320 120" className="h-full w-full">
                <defs>
                  <linearGradient id="latency-overlay-line-a" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="rgba(16,185,129,0.15)" />
                    <stop offset="50%" stopColor="rgba(16,185,129,0.9)" />
                    <stop offset="100%" stopColor="rgba(6,182,212,0.2)" />
                  </linearGradient>
                  <linearGradient id="latency-overlay-line-b" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="rgba(6,182,212,0.12)" />
                    <stop offset="45%" stopColor="rgba(6,182,212,0.85)" />
                    <stop offset="100%" stopColor="rgba(245,158,11,0.18)" />
                  </linearGradient>
                </defs>

                <path
                  d="M8 88 C 34 84, 56 40, 82 46 S 134 96, 162 78 S 212 24, 248 42 S 288 92, 312 58"
                  fill="none"
                  stroke="url(#latency-overlay-line-a)"
                  strokeWidth="3"
                  strokeLinecap="round"
                  className="opacity-90"
                />
                <path
                  d="M8 70 C 40 96, 68 88, 96 58 S 154 18, 188 32 S 244 96, 274 84 S 302 44, 312 50"
                  fill="none"
                  stroke="url(#latency-overlay-line-b)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  className="opacity-80"
                />

                <circle
                  cx="82"
                  cy="46"
                  r="4"
                  fill="rgba(16,185,129,0.92)"
                  className="animate-pulse"
                />
                <circle
                  cx="188"
                  cy="32"
                  r="3.5"
                  fill="rgba(6,182,212,0.92)"
                  className="animate-pulse"
                />
                <circle
                  cx="274"
                  cy="84"
                  r="3.5"
                  fill="rgba(245,158,11,0.9)"
                  className="animate-pulse"
                />
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const LatencyCard = React.memo(function LatencyCard(props: LatencyCardProps) {
  const { t } = useTranslation();
  const [smooth, setSmooth] = React.useState(readStoredSmooth);
  const toggleSmooth = (pressed: boolean) => {
    setSmooth(pressed);
    try {
      localStorage.setItem(SMOOTH_STORAGE_KEY, pressed ? "1" : "0");
    } catch {
      // Persistence is best-effort; in-memory state still updates.
    }
  };
  const {
    probeLatestLoading,
    probeLatestError,
    allProbeResults,
    latencyWindow,
    setLatencyWindow,
    latencyFromMs,
    latencyToMs,
    latencySeriesByTaskId,
    latencyLines,
    latencyStatsByTaskId,
    latencySeriesLoading,
    firstProbeSeriesError,
  } = props;

  const [hiddenTaskIds, setHiddenTaskIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const [highlightTaskId, setHighlightTaskId] = React.useState<string | null>(null);

  const lineKeys = React.useMemo(() => latencyLines.map((line) => line.key), [latencyLines]);
  const visibleLines = React.useMemo(
    () => latencyLines.filter((line) => !hiddenTaskIds.has(line.key)),
    [latencyLines, hiddenTaskIds],
  );
  const visibleKeys = React.useMemo(() => visibleLines.map((line) => line.key), [visibleLines]);
  const highlightKey =
    highlightTaskId !== null && visibleKeys.includes(highlightTaskId) ? highlightTaskId : null;

  const isolateLine = (key: string) =>
    setHiddenTaskIds((hidden) => isolateLatencyLine(hidden, lineKeys, key));
  const toggleLine = (key: string) =>
    setHiddenTaskIds((hidden) => toggleLatencyLine(hidden, lineKeys, key));
  const showAllLines = () => setHiddenTaskIds(new Set());
  const clearHighlight = (key: string) =>
    setHighlightTaskId((current) => (current === key ? null : current));

  const latencyChartData = React.useMemo(
    () =>
      buildLatencyChartRows(visibleKeys, latencySeriesByTaskId, latencyFromMs, latencyToMs, {
        smooth,
      }),
    [visibleKeys, latencySeriesByTaskId, latencyFromMs, latencyToMs, smooth],
  );

  const renderContent = (): React.ReactNode => {
    if (probeLatestError) {
      return (
        <ChartPlaceholder
          status="error"
          message={getUserErrorMessage(probeLatestError, t, { action: "load" })}
        />
      );
    }
    if (probeLatestLoading) return <ChartPlaceholder status="loading" />;
    if (allProbeResults.length === 0) {
      return <ChartPlaceholder status="empty" message={t("publicAgent.latency.noTasks")} />;
    }
    if (latencyLines.length === 0) {
      return <ChartPlaceholder status="empty" message={t("publicAgent.latency.noLatencyTasks")} />;
    }
    if (firstProbeSeriesError) {
      return (
        <ChartPlaceholder
          status="error"
          message={getUserErrorMessage(firstProbeSeriesError, t, { action: "load" })}
        />
      );
    }
    if (latencySeriesLoading) return <LatencyLoadingOverlay window={latencyWindow} />;
    if (latencyChartData.length === 0) return <ChartPlaceholder status="empty" />;
    return (
      <MemoLatencyLineChart
        data={latencyChartData}
        lines={visibleLines}
        highlightKey={highlightKey}
        fromMs={latencyFromMs}
        toMs={latencyToMs}
      />
    );
  };

  return (
    <div className="hina-latency-card border-border/50 bg-card overflow-hidden rounded-2xl border backdrop-blur-sm">
      <div className="border-border/30 border-b px-3 py-3 sm:px-5 sm:py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-muted-foreground">
              <Globe className="size-4" />
            </span>
            <h2 className="text-sm font-semibold tracking-wider uppercase">
              {t("publicAgent.tabs.latency")}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <Toggle size="sm" pressed={smooth} onPressedChange={toggleSmooth}>
              {t("publicAgent.latency.smooth")}
            </Toggle>
            <TimeRangeSelector
              value={latencyWindow}
              onChange={setLatencyWindow}
              windows={LATENCY_WINDOWS}
            />
          </div>
        </div>
      </div>

      <div className="relative px-3 py-4" style={{ height: 300 }}>
        {renderContent()}
      </div>

      {latencyLines.length > 0 ? (
        <LatencyLegend
          lines={latencyLines}
          hiddenTaskIds={hiddenTaskIds}
          visibleCount={visibleLines.length}
          statsByTaskId={latencyStatsByTaskId}
          onIsolate={isolateLine}
          onToggle={toggleLine}
          onShowAll={showAllLines}
          onHighlight={setHighlightTaskId}
          onClearHighlight={clearHighlight}
        />
      ) : null}
    </div>
  );
});
