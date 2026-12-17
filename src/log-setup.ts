/**
 * log-setup.ts: imported FIRST in src/index.ts.
 *
 * 1. ISO time at the start of every console.log/info/warn/error line. Service
 *    logs (nssm, systemd, pm2) often have no timestamps, and matching events
 *    by line numbers after an incident is guesswork.
 * 2. Event loop lag monitor: a 1-second timer that fires more than 2 seconds
 *    late writes "[loop-lag] event loop stalled N ms". This tells "the router
 *    froze" apart from "the network was slow".
 * 3. Every 15 minutes one "[mem]" line (rss, JS heap) to separate JS heap
 *    growth from native memory growth.
 *
 * Turn off with TELECLAUDE_LOG_SETUP=0 (for example when the process manager
 * already adds timestamps).
 */

const INSTALLED = Symbol.for("teleclaude.logSetup.installed");
const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

export function logSetupEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.TELECLAUDE_LOG_SETUP ?? "").trim().toLowerCase();
  return !(v === "0" || v === "off" || v === "false" || v === "no");
}

/** Prefix every console level with an ISO timestamp. Idempotent. */
export function installTimestamps(target: Console = console, now: () => Date = () => new Date()): void {
  const t = target as Console & { [INSTALLED]?: boolean };
  if (t[INSTALLED]) return;
  for (const level of LEVELS) {
    const orig = t[level].bind(t);
    t[level] = (...args: unknown[]) => {
      let stamp: string | undefined;
      try { stamp = `[${now().toISOString()}]`; } catch { /* broken clock: log without a stamp */ }
      if (!stamp) return orig(...args);
      // Merge into a string first argument so printf-style formats ("%d") still work.
      return typeof args[0] === "string" ? orig(`${stamp} ${args[0]}`, ...args.slice(1)) : orig(stamp, ...args);
    };
  }
  t[INSTALLED] = true;
}

export interface LoopLagOpts {
  tickMs?: number;   // 1000
  warnMs?: number;   // 2000
  warn?: (msg: string) => void;
}

/** Start the event loop lag monitor. Returns stop(). The timer never keeps the process alive. */
export function startLoopLagMonitor(o: LoopLagOpts = {}): () => void {
  const tick = o.tickMs ?? 1000;
  const warnAt = o.warnMs ?? 2000;
  const warn = o.warn ?? ((m: string) => console.warn(m));
  let expected = Date.now() + tick;
  const timer = setInterval(() => {
    const now = Date.now();
    const lag = now - expected;
    expected = now + tick;
    if (lag > warnAt) { try { warn(`[loop-lag] event loop stalled ${lag} ms`); } catch { /* ignore */ } }
  }, tick);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** One memory line: rss, JS heap (Bun's JSC stats when available), external, array buffers. */
export function memLine(): string {
  const m = process.memoryUsage();
  let heap = m.heapUsed;
  let objects = "";
  try {
    // bun:jsc is Bun-only; under Node fall back to process.memoryUsage().
    const { heapStats } = require("bun:jsc") as { heapStats: () => { heapSize: number; objectCount: number } };
    const h = heapStats();
    heap = h.heapSize;
    objects = ` objects=${h.objectCount}`;
  } catch { /* not Bun */ }
  return `[mem] rss=${m.rss >> 20}MB heap=${heap >> 20}MB${objects} ext=${m.external >> 20}MB ab=${(m.arrayBuffers ?? 0) >> 20}MB`;
}

export function startMemLog(intervalMin = 15, log: (msg: string) => void = (m) => console.log(m)): () => void {
  const timer = setInterval(() => { try { log(memLine()); } catch { /* ignore */ } }, intervalMin * 60_000);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** True when the process entry point is a test file (bun test sets Bun.main to it). */
export function isTestEntry(main: string | undefined = (globalThis as { Bun?: { main?: string } }).Bun?.main): boolean {
  return !!main && /\.(test|spec)\.[cm]?[jt]sx?$/i.test(main);
}

// Side effect on import (the entry point imports this module first).
// Skipped when the entry point is a test file so tests do not patch the global console.
if (logSetupEnabled() && !isTestEntry()) {
  installTimestamps();
  startLoopLagMonitor();
  startMemLog();
}
