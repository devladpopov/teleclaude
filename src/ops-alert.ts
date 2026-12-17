/**
 * ops-alert.ts: service alerts sent straight to the Bot API.
 *
 * Why: an alert about a broken runner must not travel through the runner, the
 * grammY bot instance or any internal HTTP route, because those are exactly the
 * parts that may be dead. This module needs only the bot token and fetch.
 *
 * Target: settings.reliability.alertTopicKey ("chatId:threadId" or
 * "chatId:general"). Without it alerts go to the log only.
 *
 * Deduplication: one key at most once per dedupeMinutes (default 30). The
 * timestamps are kept in a state file (config/ops-alert-state.json, ignored by
 * git) so a restart loop cannot flood the topic; if the file cannot be read or
 * written, dedupe still works in memory for this process.
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const DEFAULT_STATE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "config", "ops-alert-state.json");

export interface OpsAlertOpts {
  token: string;
  topicKey?: string;
  /** Bot API server, default https://api.telegram.org */
  apiRoot?: string;
  stateFile?: string;
  dedupeMinutes?: number;
  /** For tests. */
  fetchFn?: typeof fetch;
}

/** Parse "chatId:threadId" / "chatId:general". Returns null when unusable. */
export function parseTopicKey(key: string | undefined): { chatId: number; threadId?: number } | null {
  if (!key) return null;
  const m = /^(-?\d+):(general|\d+)$/.exec(key.trim());
  if (!m) return null;
  return { chatId: Number(m[1]), threadId: m[2] === "general" ? undefined : Number(m[2]) };
}

export class OpsAlert {
  private memory: Record<string, number> = {};
  constructor(private o: OpsAlertOpts) {}

  private stateFile(): string { return this.o.stateFile ?? DEFAULT_STATE_FILE; }

  private loadState(): Record<string, number> {
    try {
      const f = this.stateFile();
      if (!existsSync(f)) return {};
      const s = JSON.parse(readFileSync(f, "utf-8"));
      return s && typeof s === "object" && !Array.isArray(s) ? s : {};
    } catch { return {}; }
  }

  /** Returns true only when the alert was delivered. Never throws. */
  async send(key: string, text: string, dedupeMinutes = this.o.dedupeMinutes ?? 30): Promise<boolean> {
    const target = parseTopicKey(this.o.topicKey);
    if (!target) {
      console.warn(`[ops-alert] no alert topic configured (reliability.alertTopicKey): ${key}: ${text.slice(0, 300)}`);
      return false;
    }
    const now = Date.now();
    const state = { ...this.loadState(), ...this.memory };
    const last = state[key];
    if (typeof last === "number" && now - last < dedupeMinutes * 60_000) {
      console.warn(`[ops-alert] suppressed (dedupe) ${key}: ${text.slice(0, 120)}`);
      return false;
    }
    // Drop old entries so the file stays small (never younger than the dedupe window).
    const keepMs = Math.max(86_400_000, dedupeMinutes * 60_000);
    for (const k of Object.keys(state)) if (typeof state[k] !== "number" || now - state[k] > keepMs) delete state[k];
    // Reserve the key before the await so concurrent sends of the same key are suppressed;
    // released again below if delivery fails, so a lost alert is not muted for the window.
    const prevMemory = this.memory[key];
    state[key] = now;
    this.memory[key] = now;
    this.writeState(state);
    const release = () => {
      if (this.memory[key] !== now) return; // a newer send owns the key
      if (prevMemory === undefined) delete this.memory[key]; else this.memory[key] = prevMemory;
      const cur = this.loadState();
      if (cur[key] === now) { delete cur[key]; this.writeState(cur); }
    };

    const apiRoot = (this.o.apiRoot || "https://api.telegram.org").replace(/\/+$/, "");
    try {
      const resp = await (this.o.fetchFn ?? fetch)(`${apiRoot}/bot${this.o.token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: target.chatId,
          ...(target.threadId !== undefined ? { message_thread_id: target.threadId } : {}),
          text: `[ops-alert] ${text}`.slice(0, 4000),
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (resp.ok) { console.warn(`[ops-alert] sent ${key}`); return true; }
      const body = this.mask(await resp.text().catch(() => "")).slice(0, 300);
      console.error(`[ops-alert] send failed ${key}: HTTP ${resp.status} ${body}`);
      release();
      return false;
    } catch (err) {
      console.error(`[ops-alert] send failed ${key}: ${this.mask((err as Error).message || String(err))}`);
      release();
      return false;
    }
  }

  private writeState(state: Record<string, number>): void {
    try { writeFileSync(this.stateFile(), JSON.stringify(state, null, 2)); } catch { /* memory dedupe still applies */ }
  }

  private mask(s: string): string {
    return this.o.token ? s.split(this.o.token).join("<token>") : s;
  }
}

/**
 * Consecutive failure counter. fail() returns true exactly once per streak,
 * on the failure that reaches the threshold; ok() resets the streak.
 */
export class FailStreak {
  count = 0;
  constructor(private threshold = 3) {}
  fail(): boolean { this.count++; return this.count === this.threshold; }
  ok(): void { this.count = 0; }
}
