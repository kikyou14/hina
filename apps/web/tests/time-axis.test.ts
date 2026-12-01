import { describe, expect, test } from "bun:test";

import { createTimeAxisBuilder } from "../src/pages/public/lib/timeAxis";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function wallClock(timezone: string): (tsMs: number) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (tsMs) => {
    const parts = format.formatToParts(tsMs);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value;
    return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
  };
}

function formatWith(
  timezone: string,
  options: Intl.DateTimeFormatOptions,
): (tsMs: number) => string {
  const format = new Intl.DateTimeFormat(undefined, { timeZone: timezone, ...options });
  return (tsMs) => format.format(tsMs);
}

describe("createTimeAxisBuilder", () => {
  const shanghaiDayFromMs = Date.parse("2026-11-30T19:31:40+08:00");

  test("puts ticks on whole local hours and dates the midnight tick", () => {
    const zone = "Asia/Shanghai";
    const axis = createTimeAxisBuilder(zone)(shanghaiDayFromMs, shanghaiDayFromMs + DAY_MS, 8);
    expect(axis.ticks.map(wallClock(zone))).toEqual([
      "11-30 21:00",
      "12-01 00:00",
      "12-01 03:00",
      "12-01 06:00",
      "12-01 09:00",
      "12-01 12:00",
      "12-01 15:00",
      "12-01 18:00",
    ]);
    const formatDate = formatWith(zone, { month: "2-digit", day: "2-digit" });
    const formatTime = formatWith(zone, { hour: "2-digit", minute: "2-digit" });
    expect(axis.ticks.map(axis.formatTick)).toEqual(
      axis.ticks.map((tsMs, index) => (index === 1 ? formatDate(tsMs) : formatTime(tsMs))),
    );
  });

  test("takes a coarser step when fewer ticks fit", () => {
    const zone = "Asia/Shanghai";
    const axis = createTimeAxisBuilder(zone)(shanghaiDayFromMs, shanghaiDayFromMs + DAY_MS, 4);
    expect(axis.ticks.map(wallClock(zone))).toEqual([
      "12-01 00:00",
      "12-01 06:00",
      "12-01 12:00",
      "12-01 18:00",
    ]);
  });

  test("aligns ticks to local hours in a half-hour offset zone", () => {
    const zone = "Asia/Kolkata";
    const fromMs = Date.parse("2026-12-01T10:10:00+05:30");
    const axis = createTimeAxisBuilder(zone)(fromMs, fromMs + 6 * HOUR_MS, 6);
    expect(axis.ticks.map(wallClock(zone))).toEqual([
      "12-01 11:00",
      "12-01 12:00",
      "12-01 13:00",
      "12-01 14:00",
      "12-01 15:00",
      "12-01 16:00",
    ]);
  });

  test("keeps ticks on local boundaries across a DST change", () => {
    // DST ends at 02:00 on 2026-11-01 in New York, so that day lasts 25 hours.
    const zone = "America/New_York";
    const buildAxis = createTimeAxisBuilder(zone);
    const fromMs = Date.parse("2026-10-31T22:00:00-04:00");

    const day = buildAxis(fromMs, fromMs + DAY_MS, 8);
    expect(day.ticks.map(wallClock(zone))).toEqual([
      "11-01 00:00",
      "11-01 03:00",
      "11-01 06:00",
      "11-01 09:00",
      "11-01 12:00",
      "11-01 15:00",
      "11-01 18:00",
      "11-01 21:00",
    ]);

    const week = buildAxis(fromMs - 3 * DAY_MS, fromMs + 4 * DAY_MS, 8);
    expect(week.ticks.map(wallClock(zone))).toEqual([
      "10-29 00:00",
      "10-30 00:00",
      "10-31 00:00",
      "11-01 00:00",
      "11-02 00:00",
      "11-03 00:00",
      "11-04 00:00",
    ]);
    const formatDate = formatWith(zone, { month: "2-digit", day: "2-digit" });
    expect(week.ticks.map(week.formatTick)).toEqual(week.ticks.map(formatDate));
  });

  test("shows seconds when the step is under a minute", () => {
    const zone = "Asia/Shanghai";
    const fromMs = Date.parse("2026-12-01T19:30:07+08:00");
    const axis = createTimeAxisBuilder(zone)(fromMs, fromMs + 3 * MINUTE_MS, 6);
    const firstTickMs = Date.parse("2026-12-01T19:30:30+08:00");
    expect(axis.ticks).toEqual(
      Array.from({ length: 6 }, (_, index) => firstTickMs + index * 30_000),
    );
    const formatTime = formatWith(zone, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    expect(axis.ticks.map(axis.formatTick)).toEqual(axis.ticks.map(formatTime));
  });

  test("spreads a 30-day window over evenly spaced dates at desktop widths", () => {
    const buildAxis = createTimeAxisBuilder("Asia/Shanghai");
    const toMs = Date.parse("2026-12-01T10:38:00+08:00");
    const spacing = (maxTicks: number) => {
      const { ticks } = buildAxis(toMs - 30 * DAY_MS, toMs, maxTicks);
      const daysApart = new Set(
        ticks.slice(1).map((tsMs, index) => (tsMs - ticks[index]!) / DAY_MS),
      );
      return { count: ticks.length, daysApart: [...daysApart] };
    };
    expect(spacing(15)).toEqual({ count: 15, daysApart: [2] });
    expect(spacing(14)).toEqual({ count: 10, daysApart: [3] });
    expect(spacing(10)).toEqual({ count: 10, daysApart: [3] });
    expect(spacing(9)).toEqual({ count: 6, daysApart: [5] });
    expect(spacing(6)).toEqual({ count: 6, daysApart: [5] });
  });

  test("puts weekly ticks on Mondays", () => {
    const zone = "Asia/Shanghai";
    const toMs = Date.parse("2026-12-01T10:38:00+08:00");
    const { ticks } = createTimeAxisBuilder(zone)(toMs - 30 * DAY_MS, toMs, 4);
    expect(ticks.map(wallClock(zone))).toEqual([
      "11-02 00:00",
      "11-09 00:00",
      "11-16 00:00",
      "11-23 00:00",
      "11-30 00:00",
    ]);
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" });
    expect(new Set(ticks.map((tsMs) => weekday.format(tsMs)))).toEqual(new Set(["Mon"]));
  });
});
