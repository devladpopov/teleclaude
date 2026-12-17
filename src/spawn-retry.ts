/**
 * spawn-retry.ts: retries for infrastructure spawn failures and a disk space guard.
 *
 * Why: when an automatic run fails because of the machine (disk full, runner
 * down or busy), the router used to post a raw error into the topic and stop.
 * Nobody retried, and the topic stayed silent until a human noticed.
 *
 *  1) isInfraSpawnError: tell infrastructure failures (disk, runner) apart from
 *     model or session errors. Only infrastructure failures are retried.
 *  2) SpawnRetryScheduler: retry after 5 and 30 minutes, then send one alert.
 *  3) DiskGuard: free space below the threshold = one alert, repeated every
 *     few hours while it stays low, and one "back to normal" message.
 */
import { statfsSync } from "fs";

const INFRA_RE = /ENOSPC|no space left|not enough space|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|Unable to connect|Failed to submit job to runner|Runner returned 5\d\d|The operation timed out|TimeoutError|EMFILE|EBUSY/i;

export function isInfraSpawnError(msg: string | undefined): boolean {
  if (!msg) return false;
  if (/session gone/i.test(msg)) return false; // has its own recovery path
  return INFRA_RE.test(msg);
}

/** Short human description of the cause, for the message in the topic. */
export function describeInfraError(msg: string): string {
  if (/ENOSPC|no space left|not enough space/i.test(msg)) return "the disk is full";
  if (/Runner returned 503/i.test(msg)) return "the runner is busy (parallel job limit)";
  if (/ECONNREFUSED|Unable to connect|fetch failed|ECONNRESET|socket hang up|EPIPE/i.test(msg)) return "the runner (the process that starts Claude) is not responding";
  if (/timed out|TimeoutError|ETIMEDOUT/i.test(msg)) return "the runner did not answer in time";
  if (/EMFILE|EBUSY/i.test(msg)) return "the system refused to open files (EMFILE/EBUSY)";
  return "a start failure on the router side";
}

export const RETRY_DELAYS_MIN = [5, 30];

export interface RetryDeps {
  /** Run the topic again. attempt = retry number (1, 2, ...). */
  retry: (topicKey: string, text: string, attempt: number, model?: string) => Promise<unknown>;
  /** Final alert when retries are exhausted. */
  notify: (text: string, topicKey: string) => Promise<void>;
}

interface Pending { timer: ReturnType<typeof setTimeout>; attempt: number; dueAt: number }

export class SpawnRetryScheduler {
  private pending = new Map<string, Pending>();
  constructor(private deps: RetryDeps, private delaysMin: number[] = RETRY_DELAYS_MIN) {}

  hasPending(topicKey: string): boolean { return this.pending.has(topicKey); }

  /**
   * A spawn failed on attempt `failedAttempt` (0 = original run, 1 = first retry, ...).
   * Returns the text for the topic: what happened and what comes next.
   */
  onFailure(topicKey: string, topicName: string, text: string, error: string, failedAttempt: number, model?: string): string {
    const why = describeInfraError(error);
    const nextAttempt = failedAttempt + 1;
    if (failedAttempt < this.delaysMin.length) {
      const existing = this.pending.get(topicKey);
      if (existing) {
        const mins = Math.max(1, Math.round((existing.dueAt - Date.now()) / 60000));
        // Only one pending retry per topic: this second task is not kept, say so plainly.
        console.warn(`[spawn-retry] ${topicKey}: retry already pending, task not kept: ${text.slice(0, 120)}`);
        return `Could not start Claude: ${why}. A retry of the earlier task is already scheduled in ${mins} min; ` +
          `this task was not queued, send it again after that.`;
      }
      const delayMs = this.delaysMin[failedAttempt] * 60_000;
      const timer = setTimeout(() => {
        this.pending.delete(topicKey);
        console.log(`[spawn-retry] ${topicKey}: retry ${nextAttempt} after a spawn failure`);
        Promise.resolve()
          .then(() => this.deps.retry(topicKey, text, nextAttempt, model))
          .catch((e) => console.error(`[spawn-retry] retry ${nextAttempt} for ${topicKey} threw: ${(e as Error).message}`));
      }, delayMs);
      this.pending.set(topicKey, { timer, attempt: nextAttempt, dueAt: Date.now() + delayMs });
      const mins = Math.max(1, Math.round(this.delaysMin[failedAttempt]));
      console.warn(`[spawn-retry] ${topicKey}: spawn failed (${error.slice(0, 160)}), retry ${nextAttempt} in ${mins} min`);
      const tries = failedAttempt === 0 ? "" : ` (attempt ${failedAttempt + 1} of ${this.delaysMin.length + 1} failed)`;
      return `Could not start Claude: ${why}. This is a router failure, not a task failure${tries}. ` +
        `I will retry automatically in ${mins} min, no need to write anything.`;
    }
    const total = this.delaysMin.length + 1;
    const spanMin = this.delaysMin.reduce((a, b) => a + b, 0);
    Promise.resolve()
      .then(() => this.deps.notify(
        `[spawn-retry] Topic "${topicName}" (${topicKey}) does not start: ${total} attempts over ${Math.round(spanMin)} min failed. ` +
        `Cause: ${why}. Error: ${error.slice(0, 300)}. Task: ${text.slice(0, 200)}`,
        topicKey,
      ))
      .catch((e) => console.error(`[spawn-retry] notify failed: ${(e as Error).message}`));
    return `Could not start Claude after ${total} attempts: ${why}. The alert has been sent; run the task again after the fix.`;
  }

  cancelAll(): void {
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }
}

export function defaultDrive(): string {
  return process.platform === "win32" ? "C:\\" : "/";
}

export function freeGb(drive = defaultDrive()): number | null {
  try {
    const s = statfsSync(drive);
    return (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3;
  } catch {
    return null;
  }
}

export interface DiskGuardOpts {
  drive?: string;           // default: C:\ on Windows, / elsewhere
  minFreeGb?: number;       // 5
  intervalMin?: number;     // 10
  repeatHours?: number;     // 6
  notify: (text: string, kind: "low" | "ok") => Promise<void>;
  /** For tests. */
  freeGbFn?: (drive: string) => number | null;
}

export class DiskGuard {
  private timer?: ReturnType<typeof setInterval>;
  private lastAlertAt = 0;
  private low = false;
  constructor(private o: DiskGuardOpts) {}

  start(): void {
    this.check();
    this.timer = setInterval(() => this.check(), (this.o.intervalMin ?? 10) * 60_000);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  check(): void {
    const drive = this.o.drive ?? defaultDrive();
    const min = this.o.minFreeGb ?? 5;
    const gb = (this.o.freeGbFn ?? freeGb)(drive);
    if (gb === null) return;
    const now = Date.now();
    const send = (t: string, kind: "low" | "ok") => Promise.resolve().then(() => this.o.notify(t, kind))
      .catch((e) => console.error(`[disk-guard] notify failed: ${(e as Error).message}`));
    if (gb < min) {
      const repeatMs = (this.o.repeatHours ?? 6) * 3600_000;
      if (!this.low || now - this.lastAlertAt > repeatMs) {
        this.low = true;
        this.lastAlertAt = now;
        console.warn(`[disk-guard] ${drive} free ${gb.toFixed(2)} GB < ${min} GB`);
        void send(
          `[disk-guard] ${drive} has ${gb.toFixed(1)} GB free (threshold ${min} GB). At zero, Claude spawns fail ` +
          `with ENOSPC and topics go silent. Usual suspects: the temp folder, old session logs in ~/.claude/projects, ` +
          `runner logs, npm/bun/pip caches.`,
          "low",
        );
      }
    } else if (this.low && gb >= min + 1) {
      this.low = false;
      console.log(`[disk-guard] ${drive} recovered: ${gb.toFixed(2)} GB free`);
      void send(`[disk-guard] ${drive} is back to normal: ${gb.toFixed(1)} GB free.`, "ok");
    }
  }
}
