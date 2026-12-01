import { describe, expect, test } from "bun:test";

import {
  getProbeLineStyle,
  isolateLatencyLine,
  toggleLatencyLine,
} from "../src/pages/public/lib/latencyChart";

const KEYS = ["a", "b", "c"];

describe("getProbeLineStyle", () => {
  test("gives the first eight tasks distinct solid colors", () => {
    const styles = Array.from({ length: 8 }, (_, index) => getProbeLineStyle(index));
    expect(new Set(styles.map((style) => style.stroke)).size).toBe(8);
    expect(styles.every((style) => style.dash === undefined)).toBe(true);
  });

  test("reuses the palette with a dashed line from the ninth task on", () => {
    expect(getProbeLineStyle(8)).toEqual({ stroke: getProbeLineStyle(0).stroke, dash: "6 4" });
    expect(getProbeLineStyle(15)).toEqual({ stroke: getProbeLineStyle(7).stroke, dash: "6 4" });
  });
});

describe("isolateLatencyLine", () => {
  test("hides every other line", () => {
    expect([...isolateLatencyLine(new Set(), KEYS, "b")].sort()).toEqual(["a", "c"]);
  });

  test("switches to a hidden line while another is isolated", () => {
    expect([...isolateLatencyLine(new Set(["b", "c"]), KEYS, "c")].sort()).toEqual(["a", "b"]);
  });

  test("brings every line back when the isolated line is clicked again", () => {
    expect(isolateLatencyLine(new Set(["a", "c"]), KEYS, "b").size).toBe(0);
  });
});

describe("toggleLatencyLine", () => {
  test("hides and shows one line, keeping the rest", () => {
    const hidden = toggleLatencyLine(new Set(), KEYS, "a");
    expect([...hidden]).toEqual(["a"]);
    expect([...toggleLatencyLine(new Set(["a", "b"]), KEYS, "a")]).toEqual(["b"]);
  });

  test("brings every line back instead of hiding the last visible one", () => {
    expect(toggleLatencyLine(new Set(["a", "b"]), KEYS, "c").size).toBe(0);
  });

  test("does not change the set it was given", () => {
    const hidden = new Set(["a"]);
    toggleLatencyLine(hidden, KEYS, "b");
    expect([...hidden]).toEqual(["a"]);
  });
});
