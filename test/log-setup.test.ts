import { describe, expect, test } from "bun:test";
import { installTimestamps, isTestEntry, logSetupEnabled, memLine, startLoopLagMonitor } from "../src/log-setup";

function fakeConsole() {
  const lines: unknown[][] = [];
  const c: any = {};
  for (const l of ["log", "info", "warn", "error", "debug"]) c[l] = (...a: unknown[]) => { lines.push([l, ...a]); };
  return { c, lines };
}

describe("installTimestamps", () => {
  test("prefixes every level with an ISO time and keeps the arguments", () => {
    const { c, lines } = fakeConsole();
    installTimestamps(c, () => new Date("2026-12-17T10:00:00.000Z"));
    c.log("a %d", 1);
    c.error({ b: 1 });
    c.debug("d");
    expect(lines).toEqual([
      ["log", "[2026-12-17T10:00:00.000Z] a %d", 1],
      ["error", "[2026-12-17T10:00:00.000Z]", { b: 1 }],
      ["debug", "[2026-12-17T10:00:00.000Z] d"],
    ]);
  });

  test("installing twice does not double the prefix", () => {
    const { c, lines } = fakeConsole();
    const now = () => new Date("2026-12-17T10:00:00.000Z");
    installTimestamps(c, now);
    installTimestamps(c, now);
    c.warn("x");
    expect(lines).toEqual([["warn", "[2026-12-17T10:00:00.000Z] x"]]);
  });

  test("a broken clock never breaks logging", () => {
    const { c, lines } = fakeConsole();
    installTimestamps(c, () => { throw new Error("clock"); });
    c.info("still here");
    expect(lines).toEqual([["info", "still here"]]);
  });
});

describe("startLoopLagMonitor", () => {
  test("reports a stall above the threshold and stays quiet otherwise", async () => {
    const warnings: string[] = [];
    const stop = startLoopLagMonitor({ tickMs: 20, warnMs: 200, warn: (m) => warnings.push(m) });
    await Bun.sleep(60);
    expect(warnings.length).toBe(0);
    const until = Date.now() + 400; while (Date.now() < until) { /* block the loop */ }
    await Bun.sleep(50);
    stop();
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    expect(warnings[0]).toMatch(/\[loop-lag\] event loop stalled \d+ ms/);
  });

  test("stop() ends the monitor", async () => {
    const warnings: string[] = [];
    const stop = startLoopLagMonitor({ tickMs: 10, warnMs: 20, warn: (m) => warnings.push(m) });
    stop();
    const until = Date.now() + 60; while (Date.now() < until) { /* block */ }
    await Bun.sleep(40);
    expect(warnings.length).toBe(0);
  });
});

describe("memLine and switch", () => {
  test("memory line has rss and heap in MB", () => {
    expect(memLine()).toMatch(/^\[mem\] rss=\d+MB heap=\d+MB/);
  });
  test("TELECLAUDE_LOG_SETUP=0 turns the module off, anything else keeps it on", () => {
    expect(logSetupEnabled({})).toBe(true);
    expect(logSetupEnabled({ TELECLAUDE_LOG_SETUP: "1" })).toBe(true);
    expect(logSetupEnabled({ TELECLAUDE_LOG_SETUP: "0" })).toBe(false);
    for (const v of ["off", "false", "no", " OFF "]) expect(logSetupEnabled({ TELECLAUDE_LOG_SETUP: v })).toBe(false);
  });
  test("test entry points are detected, the service entry is not", () => {
    expect(isTestEntry()).toBe(true); // this file runs under bun test
    expect(isTestEntry(String.raw`C:\app\test\x.test.ts`)).toBe(true);
    expect(isTestEntry("/app/src/index.ts")).toBe(false);
    expect(isTestEntry("")).toBe(false);
  });
});
