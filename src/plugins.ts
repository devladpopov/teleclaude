/**
 * Plugin API v1: loader and registry.
 *
 * Plugins are listed explicitly in config/plugins.json:
 *
 *   { "plugins": [ { "path": "../my-plugin", "enabled": true, "options": {} } ] }
 *
 * Each path (relative to the repo root, or absolute) points to a module or a
 * directory with index.ts / package.json "main". Its default export (or a
 * named export `plugin`) must be { name, version, apiVersion: 1, setup(ctx) }.
 *
 * Guarantees:
 *  - no config/plugins.json = nothing is loaded, the core behaves exactly as
 *    before;
 *  - a broken plugin (bad path, wrong apiVersion, exception or timeout in
 *    setup) is marked "failed" with one log line and does not stop the others;
 *  - whatever a plugin registered before setup failed is discarded.
 *
 * Plugins run inside the router process with the user's permissions. Only
 * load code you trust. See docs/PLUGINS.md.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Settings } from "./config";

export const PLUGIN_API_VERSION = 1 as const;

/** How long setup() may take before the plugin is marked failed. */
export const SETUP_TIMEOUT_MS = 10_000;

/** How long one hook call may take; after that the core goes on without it. */
export const HOOK_TIMEOUT_MS = 2_000;

/** This many hook errors or timeouts in a row disable the plugin until restart. */
export const MAX_CONSECUTIVE_ERRORS = 5;

// --- Contract ----------------------------------------------------------------

export interface TeleclaudePlugin {
  name: string;
  version: string;
  apiVersion: 1;
  setup(ctx: PluginContext): Promise<void> | void;
}

export interface CommandCtx {
  topicKey: string;
  chatId: string;
  threadId?: number;
  /** Text after the command name, trimmed. */
  args: string;
  fromId?: number;
  reply(text: string): Promise<void>;
}

export interface CommandDef {
  /** Without the leading slash, [a-z0-9_]{1,32}. */
  name: string;
  description: string;
  handler(c: CommandCtx): Promise<void>;
}

export interface McpServerDef {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface SpawnRequest {
  topicKey: string;
  executor: string;
  model?: string;
  effort?: string;
  /** false = start a fresh session instead of resuming. */
  resume: boolean;
  maxTurns?: number;
  /** Appended to the system prompt of this spawn. */
  extraPrompt?: string;
}

export type SpawnPatch = Partial<Pick<SpawnRequest, "model" | "effort" | "resume" | "maxTurns" | "extraPrompt">>;

export interface SpawnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface SpawnResult {
  topicKey: string;
  request: SpawnRequest;
  sessionId?: string;
  usage?: SpawnUsage;
  durationMs: number;
  /** "success" | "error" | "cancelled" | "timeout" | ... */
  reason: string;
  resultText?: string;
}

export interface PluginEvents {
  "message:received": (e: { topicKey: string; text: string; fromId?: number; messageId?: number }) => void | Promise<void>;
  "spawn:before": (req: Readonly<SpawnRequest>) => SpawnPatch | void | Promise<SpawnPatch | void>;
  "spawn:after": (res: Readonly<SpawnResult>) => void | Promise<void>;
  "outgoing:format": (e: { topicKey: string; text: string }) => string | void | Promise<string | void>;
  "director:tick": (e: { registry: unknown }) => void | Promise<void>;
  "director:summary": (e: { date: string }) => string | void | Promise<string | void>;
  "topic:created": (e: { topicKey: string; name: string; projectDir: string }) => void | Promise<void>;
  shutdown: () => void | Promise<void>;
}

export type PluginEventName = keyof PluginEvents;

export interface PluginPaths {
  root: string;
  config: string;
  memoryDir: string;
  projectsRoot: string;
  /** Private writable directory of this plugin. */
  pluginData: string;
}

export interface PluginContext {
  apiVersion: 1;
  coreVersion: string;
  options: Record<string, unknown>;
  paths: PluginPaths;
  log(level: "info" | "warn" | "error", msg: string): void;
  settings(): Readonly<Settings>;
  topics(): ReadonlyArray<{ key: string; name: string; projectDir: string }>;
  sendToTopic(topicKey: string, text: string): Promise<void>;
  triggerTopic(topicKey: string, text: string, opts?: { model?: string; inbox?: boolean }): Promise<void>;
  registerCommand(def: CommandDef): void;
  registerHttpRoute(method: "GET" | "POST", path: string, handler: (req: Request) => Promise<Response>): void;
  registerPromptFragment(fn: (topicKey: string) => string | undefined, opts: { maxChars: number }): void;
  registerMcpServer(name: string, def: McpServerDef): void;
  schedule(everyMs: number, fn: () => Promise<void>): void;
  on<E extends PluginEventName>(event: E, fn: PluginEvents[E]): void;
}

/** What the router provides to plugins. Kept small so tests can fake it. */
export interface PluginHost {
  coreVersion: string;
  root: string;
  memoryDir: string;
  pluginDataRoot: string;
  settings(): Readonly<Settings>;
  topics(): ReadonlyArray<{ key: string; name: string; projectDir: string }>;
  sendToTopic(topicKey: string, text: string): Promise<void>;
  triggerTopic(topicKey: string, text: string, opts?: { model?: string; inbox?: boolean }): Promise<void>;
  /** One message to the owner (first of telegram.allowedUsers). */
  notifyOwner?(text: string): Promise<void>;
}

// --- Registry ----------------------------------------------------------------

export type PluginState = "loaded" | "failed" | "disabled";

export interface PluginEntryConfig {
  path: string;
  enabled?: boolean;
  options?: Record<string, unknown>;
}

export interface PluginRegistrations {
  commands: CommandDef[];
  routes: Array<{ method: "GET" | "POST"; path: string; handler: (req: Request) => Promise<Response> }>;
  fragments: Array<{ fn: (topicKey: string) => string | undefined; maxChars: number }>;
  mcpServers: Array<{ name: string; def: McpServerDef }>;
  schedules: Array<{ everyMs: number; fn: () => Promise<void> }>;
  hooks: { [E in PluginEventName]?: Array<PluginEvents[E]> };
}

export interface LoadedPlugin {
  /** Plugin name, or the path's basename if the module never loaded. */
  name: string;
  version: string;
  path: string;
  state: PluginState;
  error?: string;
  options: Record<string, unknown>;
  reg: PluginRegistrations;
  /** Hook errors in a row; reset by any successful hook call. */
  consecutiveErrors: number;
}

function emptyRegistrations(): PluginRegistrations {
  return { commands: [], routes: [], fragments: [], mcpServers: [], schedules: [], hooks: {} };
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** Directory, file, or file without extension -> importable file path. */
export function resolvePluginEntry(p: string): string | null {
  if (existsSync(p) && statSync(p).isDirectory()) {
    const pkg = join(p, "package.json");
    if (existsSync(pkg)) {
      try {
        const main = JSON.parse(readFileSync(pkg, "utf-8")).main;
        if (typeof main === "string" && existsSync(join(p, main))) return join(p, main);
      } catch { /* fall through to index.* */ }
    }
    for (const f of ["index.ts", "index.js", "index.mjs"]) {
      if (existsSync(join(p, f))) return join(p, f);
    }
    return null;
  }
  if (existsSync(p)) return p;
  for (const ext of [".ts", ".js", ".mjs"]) {
    if (existsSync(p + ext)) return p + ext;
  }
  return null;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** Merge a spawn:before result, ignoring fields of the wrong type. */
export function applySpawnPatch(req: SpawnRequest, patch: SpawnPatch): SpawnRequest {
  const out = { ...req };
  if (typeof patch.model === "string" && patch.model.trim()) out.model = patch.model.trim();
  if (typeof patch.effort === "string" && patch.effort.trim()) out.effort = patch.effort.trim();
  if (typeof patch.resume === "boolean") out.resume = patch.resume;
  if (typeof patch.maxTurns === "number" && Number.isFinite(patch.maxTurns) && patch.maxTurns >= 1) {
    out.maxTurns = Math.floor(patch.maxTurns);
  }
  if (typeof patch.extraPrompt === "string") out.extraPrompt = patch.extraPrompt;
  return out;
}

export const COMMAND_NAME_RE = /^[a-z0-9_]{1,32}$/;

/** Shortest interval accepted by ctx.schedule(). */
export const MIN_SCHEDULE_MS = 10_000;

export interface ResolvedCommand {
  plugin: LoadedPlugin;
  def: CommandDef;
}

export class PluginManager {
  readonly configPath: string;
  private plugins: LoadedPlugin[] = [];
  private loadedOnce = false;
  private commandMap = new Map<string, ResolvedCommand>();
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(private host: PluginHost, configPath?: string) {
    this.configPath = configPath ?? join(host.root, "config", "plugins.json");
  }

  /** True when config/plugins.json exists (even if every plugin failed). */
  get configured(): boolean {
    return this.loadedOnce && existsSync(this.configPath);
  }

  list(): ReadonlyArray<LoadedPlugin> {
    return this.plugins;
  }

  /** Loaded plugins only, in plugins.json order. */
  active(): LoadedPlugin[] {
    return this.plugins.filter((p) => p.state === "loaded");
  }

  private log(level: "info" | "warn" | "error", msg: string): void {
    const line = `[Plugins] ${msg}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  }

  private readConfig(): PluginEntryConfig[] | null {
    if (!existsSync(this.configPath)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.configPath, "utf-8"));
    } catch (err) {
      this.log("error", `config/plugins.json is not valid JSON, no plugins loaded: ${(err as Error).message}`);
      return [];
    }
    const list = (raw as { plugins?: unknown })?.plugins;
    if (!Array.isArray(list)) {
      this.log("error", `config/plugins.json has no "plugins" array, no plugins loaded`);
      return [];
    }
    return list.filter((e): e is PluginEntryConfig => {
      const ok = !!e && typeof (e as PluginEntryConfig).path === "string";
      if (!ok) this.log("warn", `skipping entry without "path": ${JSON.stringify(e)}`);
      return ok;
    });
  }

  /** Read config/plugins.json and load every enabled plugin, in order. */
  async load(): Promise<void> {
    if (this.loadedOnce) return;
    this.loadedOnce = true;
    const entries = this.readConfig();
    if (entries === null) return;
    for (const entry of entries) {
      this.plugins.push(await this.loadOne(entry));
    }
    const ok = this.active().length;
    this.log("info", `${ok}/${this.plugins.length} plugin(s) loaded from ${this.configPath}`);
  }

  private async loadOne(entry: PluginEntryConfig): Promise<LoadedPlugin> {
    const abs = isAbsolute(entry.path) ? entry.path : resolve(this.host.root, entry.path);
    const rec: LoadedPlugin = {
      name: basename(abs).replace(/\.(ts|js|mjs)$/, ""),
      version: "?",
      path: entry.path,
      state: "failed",
      options: entry.options && typeof entry.options === "object" ? entry.options : {},
      reg: emptyRegistrations(),
      consecutiveErrors: 0,
    };
    if (entry.enabled === false) {
      rec.state = "disabled";
      this.log("info", `${rec.name}: disabled in plugins.json`);
      return rec;
    }
    const fail = (msg: string): LoadedPlugin => {
      rec.state = "failed";
      rec.error = msg;
      rec.reg = emptyRegistrations();
      this.log("error", `${rec.name} (${entry.path}): ${msg}`);
      return rec;
    };

    const file = resolvePluginEntry(abs);
    if (!file) return fail(`not found: ${abs}`);

    let plugin: TeleclaudePlugin;
    try {
      const mod = await import(pathToFileURL(file).href);
      plugin = (mod?.default ?? mod?.plugin) as TeleclaudePlugin;
    } catch (err) {
      return fail(`import failed: ${(err as Error).message}`);
    }
    if (!plugin || typeof plugin !== "object") return fail("no default export");
    if (typeof plugin.name === "string" && NAME_RE.test(plugin.name)) rec.name = plugin.name;
    else return fail(`invalid name ${JSON.stringify(plugin.name)} (letters, digits, - and _)`);
    if (typeof plugin.version === "string") rec.version = plugin.version;
    if (this.plugins.some((p) => p.state === "loaded" && p.name === rec.name)) {
      return fail(`duplicate plugin name "${rec.name}"`);
    }
    if (plugin.apiVersion !== PLUGIN_API_VERSION) {
      return fail(`apiVersion ${JSON.stringify(plugin.apiVersion)} is not supported (core supports ${PLUGIN_API_VERSION})`);
    }
    if (typeof plugin.setup !== "function") return fail("setup is not a function");

    const ctx = this.makeContext(rec);
    try {
      await withTimeout(Promise.resolve().then(() => plugin.setup(ctx)), SETUP_TIMEOUT_MS, "setup");
    } catch (err) {
      return fail(`setup threw: ${(err as Error)?.message ?? String(err)}`);
    }
    rec.state = "loaded";
    this.log("info", `${rec.name} ${rec.version} loaded`);
    return rec;
  }

  private makeContext(rec: LoadedPlugin): PluginContext {
    const host = this.host;
    const pluginData = join(host.pluginDataRoot, rec.name);
    const ensureData = () => {
      try { mkdirSync(pluginData, { recursive: true }); } catch { /* reported on first write */ }
    };
    ensureData();
    const reg = () => rec.reg;
    return {
      apiVersion: PLUGIN_API_VERSION,
      coreVersion: host.coreVersion,
      options: rec.options,
      paths: {
        root: host.root,
        config: join(host.root, "config"),
        memoryDir: host.memoryDir,
        projectsRoot: host.settings().projectsRoot,
        pluginData,
      },
      log: (level, msg) => this.log(level, `${rec.name}: ${msg}`),
      settings: () => host.settings(),
      topics: () => host.topics(),
      sendToTopic: (k, t) => host.sendToTopic(k, t),
      triggerTopic: (k, t, o) => host.triggerTopic(k, t, o),
      registerCommand: (def) => {
        reg().commands.push(def);
      },
      registerHttpRoute: (method, path, handler) => {
        reg().routes.push({ method, path, handler });
      },
      registerPromptFragment: (fn, opts) => {
        reg().fragments.push({ fn, maxChars: Math.max(0, Math.floor(opts?.maxChars ?? 0)) });
      },
      registerMcpServer: (name, def) => {
        reg().mcpServers.push({ name, def });
      },
      schedule: (everyMs, fn) => {
        reg().schedules.push({ everyMs, fn });
      },
      on: (event, fn) => {
        const hooks = reg().hooks as Record<string, unknown[]>;
        (hooks[event] ??= []).push(fn);
      },
    };
  }

  // --- Hooks ---------------------------------------------------------------

  /** True if any loaded plugin listens to the event. */
  hasHooks(event: PluginEventName): boolean {
    return this.active().some((p) => (p.reg.hooks[event]?.length ?? 0) > 0);
  }

  /**
   * One hook call: try/catch + timeout. Returns ok=false on error or timeout
   * (the caller keeps the value it had before this plugin). Counts errors in
   * a row and disables the plugin at MAX_CONSECUTIVE_ERRORS.
   */
  private async call<T>(rec: LoadedPlugin, event: PluginEventName, fn: () => T | Promise<T>): Promise<{ ok: boolean; value?: T }> {
    try {
      const value = await withTimeout(Promise.resolve().then(fn), HOOK_TIMEOUT_MS, `hook ${event}`);
      rec.consecutiveErrors = 0;
      return { ok: true, value };
    } catch (err) {
      rec.consecutiveErrors++;
      const msg = (err as Error)?.message ?? String(err);
      this.log("warn", `${rec.name}: ${event} failed (${rec.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS} in a row): ${msg}`);
      if (rec.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS && rec.state === "loaded") {
        rec.state = "disabled";
        rec.error = `disabled after ${MAX_CONSECUTIVE_ERRORS} hook errors in a row, last: ${msg}`;
        this.log("error", `${rec.name}: ${rec.error}. Restart the router to enable it again.`);
        const note = `Плагин ${rec.name} отключён до перезапуска: ${MAX_CONSECUTIVE_ERRORS} ошибок подряд в хуках. Последняя: ${msg}`;
        this.host.notifyOwner?.(note).catch((e) => this.log("warn", `notifyOwner failed: ${(e as Error).message}`));
      }
      return { ok: false };
    }
  }

  /** Handlers of an event, in plugins.json order, skipping plugins disabled meanwhile. */
  private *handlers<E extends PluginEventName>(event: E): Generator<[LoadedPlugin, PluginEvents[E]]> {
    for (const rec of this.active()) {
      for (const fn of (rec.reg.hooks[event] ?? []) as Array<PluginEvents[E]>) {
        if (rec.state !== "loaded") break;
        yield [rec, fn];
      }
    }
  }

  /** Read-only events: every handler is called, results ignored. */
  async emit<E extends "message:received" | "spawn:after" | "director:tick" | "topic:created">(
    event: E, payload: Parameters<PluginEvents[E]>[0],
  ): Promise<void> {
    for (const [rec, fn] of this.handlers(event)) {
      await this.call(rec, event, () => (fn as (p: unknown) => unknown)(Object.freeze({ ...(payload as object) })));
    }
  }

  /**
   * spawn:before chain: each plugin gets the request as changed by the ones
   * before it. A failing plugin leaves the request as it was.
   */
  async runSpawnBefore(req: SpawnRequest): Promise<SpawnRequest> {
    let cur: SpawnRequest = { ...req };
    for (const [rec, fn] of this.handlers("spawn:before")) {
      const snapshot = Object.freeze({ ...cur });
      const r = await this.call(rec, "spawn:before", () => fn(snapshot));
      if (r.ok && r.value && typeof r.value === "object") cur = applySpawnPatch(cur, r.value as SpawnPatch);
    }
    return cur;
  }

  /** outgoing:format chain: a string result replaces the text. */
  async runOutgoingFormat(topicKey: string, text: string): Promise<string> {
    let cur = text;
    for (const [rec, fn] of this.handlers("outgoing:format")) {
      const r = await this.call(rec, "outgoing:format", () => fn({ topicKey, text: cur }));
      if (r.ok && typeof r.value === "string") cur = r.value;
    }
    return cur;
  }

  /** director:summary: sections returned by plugins, in order. */
  async collectSummary(date: string): Promise<string[]> {
    const out: string[] = [];
    for (const [rec, fn] of this.handlers("director:summary")) {
      const r = await this.call(rec, "director:summary", () => fn({ date }));
      if (r.ok && typeof r.value === "string" && r.value.trim()) out.push(r.value.trim());
    }
    return out;
  }

  /** shutdown: give every plugin a chance to close its resources. */
  async shutdown(): Promise<void> {
    for (const [rec, fn] of this.handlers("shutdown")) {
      await this.call(rec, "shutdown", () => fn());
    }
  }

  // --- Registrations: commands, routes, prompt fragments, schedules -------

  /**
   * Build the command table. Built-in commands always win: a plugin command
   * with a built-in name is skipped with a warning; between plugins the first
   * in plugins.json wins.
   */
  resolveCommands(builtin: ReadonlySet<string>): void {
    this.commandMap.clear();
    for (const rec of this.active()) {
      for (const def of rec.reg.commands) {
        const name = String(def?.name ?? "").replace(/^\//, "").toLowerCase();
        if (!COMMAND_NAME_RE.test(name) || typeof def.handler !== "function") {
          this.log("warn", `${rec.name}: command ${JSON.stringify(def?.name)} skipped (name must match [a-z0-9_]{1,32}, handler required)`);
          continue;
        }
        if (builtin.has(name)) {
          this.log("warn", `${rec.name}: command /${name} is built in, the built-in one is kept`);
          continue;
        }
        const taken = this.commandMap.get(name);
        if (taken) {
          this.log("warn", `${rec.name}: command /${name} is already registered by ${taken.plugin.name}, skipped`);
          continue;
        }
        this.commandMap.set(name, { plugin: rec, def: { ...def, name } });
      }
    }
  }

  /** Commands of plugins that are still loaded, in registration order. */
  commands(): ResolvedCommand[] {
    return [...this.commandMap.values()].filter((c) => c.plugin.state === "loaded");
  }

  findCommand(name: string): ResolvedCommand | undefined {
    const c = this.commandMap.get(name.toLowerCase());
    return c && c.plugin.state === "loaded" ? c : undefined;
  }

  /** Run a plugin command. Errors are reported to the chat, never thrown. */
  async runCommand(c: ResolvedCommand, cctx: CommandCtx): Promise<void> {
    try {
      await c.def.handler(cctx);
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      this.log("error", `${c.plugin.name}: /${c.def.name} failed: ${msg}`);
      try { await cctx.reply(`Ошибка в плагине ${c.plugin.name}: ${msg}`); } catch { /* chat unavailable */ }
    }
  }

  /** Full path of a plugin route: always under /plugins/<name>/. */
  static routePath(pluginName: string, path: string): string {
    const rel = String(path || "/").replace(/^\/+/, "");
    return `/plugins/${pluginName}/${rel}`;
  }

  /**
   * HTTP routes of plugins. Only loopback peers, never through a tunnel
   * (cf-connecting-ip or x-forwarded-for present = 403). Returns null when
   * the path is not under /plugins/.
   */
  async handleHttp(req: Request, peer: string): Promise<Response | null> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/plugins/")) return null;
    const isLoopback = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
    const viaTunnel = req.headers.has("cf-connecting-ip") || req.headers.has("x-forwarded-for");
    if (!isLoopback || viaTunnel) {
      this.log("warn", `${url.pathname} rejected (peer=${peer || "?"}, tunnel=${viaTunnel})`);
      return new Response("forbidden", { status: 403 });
    }
    for (const rec of this.active()) {
      for (const r of rec.reg.routes) {
        if (r.method !== req.method) continue;
        if (PluginManager.routePath(rec.name, r.path) !== url.pathname) continue;
        try {
          return await r.handler(req);
        } catch (err) {
          this.log("error", `${rec.name}: ${req.method} ${url.pathname} failed: ${(err as Error)?.message ?? err}`);
          return new Response("plugin error", { status: 500 });
        }
      }
    }
    return new Response("not found", { status: 404 });
  }

  /**
   * Prompt fragments for a topic. Each is cut to its maxChars, all together
   * to budget (what is left of the core memory block). Plugins are cut, the
   * core memory is not.
   */
  promptFragments(topicKey: string, budget: number): string[] {
    const out: string[] = [];
    let left = Math.max(0, Math.floor(budget));
    for (const rec of this.active()) {
      for (const f of rec.reg.fragments) {
        if (left <= 0) return out;
        let text: string | undefined;
        try {
          text = f.fn(topicKey);
        } catch (err) {
          this.log("warn", `${rec.name}: prompt fragment failed: ${(err as Error)?.message ?? err}`);
          continue;
        }
        if (typeof text !== "string" || !text.trim()) continue;
        text = text.trim();
        if (text.length > f.maxChars) text = text.slice(0, f.maxChars);
        if (text.length > left) text = text.slice(0, left);
        if (!text) continue;
        out.push(text);
        left -= text.length + 2; // "\n\n" between parts
      }
    }
    return out;
  }

  /** MCP servers registered by plugins (applied in a later version). */
  mcpServers(): Array<{ plugin: string; name: string; def: McpServerDef }> {
    return this.active().flatMap((rec) => rec.reg.mcpServers.map((m) => ({ plugin: rec.name, ...m })));
  }

  /** Start ctx.schedule() timers. A run is skipped while the previous one is still going. */
  startSchedules(): void {
    for (const rec of this.active()) {
      for (const job of rec.reg.schedules) {
        if (!Number.isFinite(job.everyMs) || job.everyMs < MIN_SCHEDULE_MS || typeof job.fn !== "function") {
          this.log("warn", `${rec.name}: schedule every ${job.everyMs} ms skipped (minimum ${MIN_SCHEDULE_MS} ms)`);
          continue;
        }
        let running = false;
        const t = setInterval(async () => {
          if (running || rec.state !== "loaded") return;
          running = true;
          try {
            await job.fn();
          } catch (err) {
            this.log("warn", `${rec.name}: scheduled job failed: ${(err as Error)?.message ?? err}`);
          } finally {
            running = false;
          }
        }, job.everyMs);
        (t as any).unref?.();
        this.timers.push(t);
      }
    }
  }

  stopSchedules(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** Text for the /plugins command. */
  describe(): string {
    if (!this.configured) {
      return "Плагинов нет: config/plugins.json не найден. Пример: config/plugins.example.json, описание: docs/PLUGINS.md.";
    }
    if (this.plugins.length === 0) return "В config/plugins.json нет плагинов.";
    const lines = [`Плагины (${this.active().length} из ${this.plugins.length} загружено):`];
    for (const p of this.plugins) {
      let line = `• ${p.name} ${p.version}: ${p.state}`;
      if (p.error) line += ` (${p.error})`;
      lines.push(line);
    }
    return lines.join("\n");
  }
}
