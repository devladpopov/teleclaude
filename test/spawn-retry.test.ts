import { describe, expect, test } from "bun:test";
import {
  DiskGuard, SpawnRetryScheduler, describeInfraError, isInfraSpawnError,
} from "../src/spawn-retry";

describe("isInfraSpawnError", () => {
  test("infrastructure failures are retryable", () => {
    for (const m of [
      "ENOSPC: no space left on device, write",
      "connect ECONNREFUSED 127.0.0.1:7878",
      "fetch failed",
      "Runner returned 503: busy",
      "The operation timed out.",
      "EMFILE: too many open files",
    ]) expect(isInfraSpawnError(m)).toBe(true);
  });
  test("model and session errors are not retried", () => {
    for (const m of [undefined, "", "session gone ECONNRESET", "Claude exited with code 1", "rate limit reached"])
      expect(isInfraSpawnError(m)).toBe(false);
  });
  test("description names the cause", () => {
    expect(describeInfraError("ENOSPC")).toContain("disk");
    expect(describeInfraError("Runner returned 503")).toContain("busy");
    expect(describeInfraError("ECONNREFUSED")).toContain("runner");
    expect(describeInfraError("weird")).toContain("router");
  });
});

function makeScheduler(delays = [0.0005, 0.001]) {
  const retries: unknown[][] = [];
  const alerts: string[] = [];
  const keys: string[] = [];
  const s = new SpawnRetryScheduler({
    retry: async (k, t, a, m) => { retries.push(m ? [k, t, a, m] : [k, t, a]); },
    notify: async (t, k) => { alerts.push(t); keys.push(k); },
  }, delays);
  return { s, retries, alerts, keys };
}

describe("SpawnRetryScheduler", () => {
  test("first failure schedules retry 1 and explains it", async () => {
    const { s, retries } = makeScheduler();
    const msg = s.onFailure("-1:5", "Topic", "do x", "ENOSPC", 0);
    expect(msg).toContain("automatically");
    expect(s.hasPending("-1:5")).toBe(true);
    await Bun.sleep(80);
    expect(retries).toEqual([["-1:5", "do x", 1]]);
    expect(s.hasPending("-1:5")).toBe(false);
  });

  test("second failure while a retry is pending does not add a timer", async () => {
    const { s, retries } = makeScheduler([0.002, 0.002]);
    s.onFailure("-1:5", "Topic", "a", "ENOSPC", 0);
    const msg = s.onFailure("-1:5", "Topic", "b", "ENOSPC", 0);
    expect(msg).toContain("already scheduled");
    expect(msg).toContain("not queued");
    await Bun.sleep(200);
    expect(retries.length).toBe(1);
  });

  test("after the last retry it alerts once and stops", async () => {
    const { s, retries, alerts, keys } = makeScheduler();
    const msg = s.onFailure("-1:5", "Topic", "do x", "ECONNREFUSED", 2);
    expect(msg).toContain("3 attempts");
    await Bun.sleep(20);
    expect(alerts.length).toBe(1);
    expect(alerts[0]).toContain("Topic");
    expect(keys).toEqual(["-1:5"]);
    expect(retries.length).toBe(0);
    expect(s.hasPending("-1:5")).toBe(false);
  });

  test("cancelAll drops pending retries", async () => {
    const { s, retries } = makeScheduler([0.002]);
    s.onFailure("-1:5", "T", "x", "ENOSPC", 0);
    s.cancelAll();
    await Bun.sleep(200);
    expect(retries.length).toBe(0);
  });

  test("a throwing retry does not crash the scheduler", async () => {
    const s = new SpawnRetryScheduler({
      retry: async () => { throw new Error("boom"); },
      notify: async () => {},
    }, [0.0005]);
    s.onFailure("-1:5", "T", "x", "ENOSPC", 0);
    await Bun.sleep(80);
    expect(s.hasPending("-1:5")).toBe(false);
  });
});

describe("DiskGuard", () => {
  function guard(values: Array<number | null>) {
    const alerts: string[] = [];
    let i = 0;
    const g = new DiskGuard({
      drive: "X:", minFreeGb: 5, repeatHours: 6,
      notify: async (t, k) => { alerts.push(`${k}|${t}`); },
      freeGbFn: () => values[Math.min(i++, values.length - 1)],
    });
    return { g, alerts };
  }

  test("alerts once when low, then once on recovery", async () => {
    const { g, alerts } = guard([10, 3, 2, 2, 5.5, 7, 7]);
    for (let k = 0; k < 7; k++) g.check();
    await Bun.sleep(5);
    expect(alerts.length).toBe(2);
    expect(alerts[0]).toContain("X:");
    expect(alerts[0]).toContain("3.0");
    expect(alerts[1]).toContain("back to normal");
    expect(alerts[0].startsWith("low|")).toBe(true);
    expect(alerts[1].startsWith("ok|")).toBe(true);
  });

  test("unknown free space is ignored", async () => {
    const { g, alerts } = guard([null, null]);
    g.check(); g.check();
    await Bun.sleep(5);
    expect(alerts.length).toBe(0);
  });

  test("repeats the alert after repeatHours", async () => {
    const { g, alerts } = guard([1, 1]);
    g.check();
    (g as any).lastAlertAt -= 7 * 3600_000;
    g.check();
    await Bun.sleep(5);
    expect(alerts.length).toBe(2);
  });

  test("a throwing notify does not break check", async () => {
    const g = new DiskGuard({ drive: "X:", notify: () => { throw new Error("boom"); }, freeGbFn: () => 1 });
    expect(() => g.check()).not.toThrow();
    await Bun.sleep(5);
  });
});

describe("SpawnRetryScheduler details", () => {
  test("model override is carried into the retry", async () => {
    const { s, retries } = makeScheduler();
    s.onFailure("-1:6", "T", "x", "ENOSPC", 0, "sonnet");
    await Bun.sleep(80);
    expect(retries).toEqual([["-1:6", "x", 1, "sonnet"]]);
  });
  test("attempt counter names the attempt that failed", () => {
    const { s } = makeScheduler([1, 1]);
    expect(s.onFailure("-1:7", "T", "x", "ENOSPC", 1)).toContain("attempt 2 of 3 failed");
    s.cancelAll();
  });
});
