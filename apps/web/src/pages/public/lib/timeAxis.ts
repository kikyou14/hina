const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// Every step under a day divides a day evenly, so a window that crosses midnight always has a
// tick there to carry the date.
const TICK_STEPS_MS = [
  15 * SECOND_MS,
  30 * SECOND_MS,
  MINUTE_MS,
  2 * MINUTE_MS,
  5 * MINUTE_MS,
  10 * MINUTE_MS,
  15 * MINUTE_MS,
  30 * MINUTE_MS,
  HOUR_MS,
  2 * HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  2 * DAY_MS,
  3 * DAY_MS,
  5 * DAY_MS,
  7 * DAY_MS,
];
const LONGEST_TICK_STEP_MS = 7 * DAY_MS;
// Ticks count steps from Monday 1970-01-05, so weekly ticks land on Mondays. The anchor is a
// whole number of days, so steps under a day keep the same local boundaries.
const TICK_ANCHOR_MS = 4 * DAY_MS;

export type TimeAxis = {
  ticks: number[];
  formatTick: (tsMs: number) => string;
};

/** Returns the zone's offset from UTC at an instant: its wall-clock time minus the instant. */
function createZoneOffset(timezone: string): (tsMs: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  return (tsMs) => {
    const parts = format.formatToParts(tsMs);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const wallMs = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour"),
      get("minute"),
      get("second"),
    );
    return wallMs - Math.floor(tsMs / SECOND_MS) * SECOND_MS;
  };
}

// Reads the offset again at the first guess, so a DST change between the two is accounted for.
function wallToInstant(wallMs: number, offsetAt: (tsMs: number) => number): number {
  return wallMs - offsetAt(wallMs - offsetAt(wallMs));
}

function buildTicks(
  fromMs: number,
  toMs: number,
  stepMs: number,
  offsetAt: (tsMs: number) => number,
): number[] {
  const ticks: number[] = [];
  let wallMs =
    Math.ceil((fromMs + offsetAt(fromMs) - TICK_ANCHOR_MS) / stepMs) * stepMs + TICK_ANCHOR_MS;
  for (;;) {
    const tsMs = wallToInstant(wallMs, offsetAt);
    if (tsMs > toMs) return ticks;
    // A wall time that a DST change skips resolves onto its neighbor: keep only one of them.
    if (tsMs >= fromMs && tsMs > (ticks.at(-1) ?? -Infinity)) ticks.push(tsMs);
    wallMs += stepMs;
  }
}

/**
 * Builds x-axis ticks for [fromMs, toMs] on whole wall-clock times in the timezone, with the
 * finest step that keeps at most `maxTicks` of them. A tick on local midnight shows the date, so
 * an axis that spans days says which day is which.
 */
export function createTimeAxisBuilder(
  timezone: string,
): (fromMs: number, toMs: number, maxTicks: number) => TimeAxis {
  const offsetAt = createZoneOffset(timezone);
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    month: "2-digit",
    day: "2-digit",
  });
  const minuteFormat = new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const secondFormat = new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (fromMs, toMs, maxTicks) => {
    const spanMs = toMs - fromMs;
    const stepMs =
      TICK_STEPS_MS.find((candidateMs) => spanMs / candidateMs <= maxTicks) ?? LONGEST_TICK_STEP_MS;
    const timeFormat = stepMs < MINUTE_MS ? secondFormat : minuteFormat;
    return {
      ticks: buildTicks(fromMs, toMs, stepMs, offsetAt),
      formatTick: (tsMs) =>
        ((tsMs + offsetAt(tsMs)) % DAY_MS === 0 ? dateFormat : timeFormat).format(tsMs),
    };
  };
}
