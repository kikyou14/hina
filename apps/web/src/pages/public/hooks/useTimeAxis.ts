import * as React from "react";

import { useSiteConfig } from "@/components/SiteConfigProvider";

import { createTimeAxisBuilder, type TimeAxis } from "../lib/timeAxis";

// Room for one tick label and its gap, measured on the whole chart so the y-axis is included.
const TICK_SPACING_PX = 80;
const DEFAULT_MAX_TICKS = 6;

/**
 * Time axis for [fromMs, toMs] in the site timezone. Pass `onResize` to the chart's
 * ResponsiveContainer so the tick step follows the chart width.
 */
export function useTimeAxis(
  fromMs: number,
  toMs: number,
): TimeAxis & { onResize: (width: number) => void } {
  const { timezone } = useSiteConfig();
  const [maxTicks, setMaxTicks] = React.useState(DEFAULT_MAX_TICKS);
  const buildAxis = React.useMemo(() => createTimeAxisBuilder(timezone), [timezone]);
  const axis = React.useMemo(
    () => buildAxis(fromMs, toMs, maxTicks),
    [buildAxis, fromMs, toMs, maxTicks],
  );
  const onResize = React.useCallback((width: number) => {
    setMaxTicks(Math.max(2, Math.floor(width / TICK_SPACING_PX)));
  }, []);
  return { ...axis, onResize };
}
