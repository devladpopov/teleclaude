/**
 * Plugin API v1, registrations: commands, HTTP routes, prompt fragments,
 * schedules. Telegram and the runner are mocked (helpers/router-harness.ts).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { TOPIC_KEY, createHarness, type Harness } from "./helpers/router-harness";

const PLUGIN = `
export default {
  name: "reg", version: "0.1.0", apiVersion: 1,
  setup(ctx) {
    ctx.registerCommand({ name: "hello", description: "Поздороваться", handler: async (c) => c.reply("hello from plugin " + c.args) });
    ctx.registerCommand({ name: "status", description: "чужой status", handler: async (c) => c.reply("plugin status") });
    ctx.registerCommand({ name: "boom", description: "падает", handler: async () => { throw new Error("broken handler"); } });
    ctx.registerHttpRoute("GET", "/ping", async () => new Response("pong"));
    ctx.registerHttpRoute("POST", "echo", async (req) => new Response(await req.text()));
    ctx.registerPromptFragment((k) => "FRAG-" + k + "-" + "x".repeat(5000), { maxChars: 100 });
    ctx.registerPromptFragment(() => "BIG-" + "y".repeat(20000), { maxChars: 20000 });
    ctx.schedule(1000, async () => {});
  },
};`;

const OTHER = `
export default {
  name: "other", version: "0.1.0", apiVersion: 1,
  setup(ctx) {
    ctx.registerCommand({ name: "hello", description: "второй hello", handler: async (c) => c.reply("second hello") });
  },
};`;

let h: Harness;
let warn: ReturnType<typeof spyOn>;
let err: ReturnType<typeof spyOn>;
const warnings = (): string[] => warn.mock.calls.map((c: unknown[]) => String(c[0]));

beforeAll(async () => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  err = spyOn(console, "error").mockImplementation(() => {});
  h = await createHarness();
  for (const [name, body] of Object.entries({ reg: PLUGIN, other: OTHER })) {
    mkdirSync(join(h.root, "plugins", name), { recursive: true });
    writeFileSync(join(h.root, "plugins", name, "index.ts"), body);
  }
  h.writeConfig("plugins.json", { plugins: [{ path: "./plugins/reg" }, { path: "./plugins/other" }] });
  await h.router.loadPlugins();
});
afterAll(() => {
  h.router.plugins.stopSchedules();
  h.close();
  warn.mockRestore();
  err.mockRestore();
});

const lastReply = () => h.replies().at(-1)!;

describe("registerCommand", () => {
  test("plugin command answers in the topic", async () => {
    await h.send("/hello мир");
    expect(lastReply()).toBe("hello from plugin мир");
  });

  test("shown in /help all and in setMyCommands", async () => {
    await h.send("/help all");
    expect(lastReply()).toContain("/hello — Поздороваться (reg)");
    const before = h.calls.length;
    await h.router.setupBotCommands();
    const menu = h.calls.slice(before).find((c) => c.method === "setMyCommands")!;
    const names = menu.payload.commands.map((c: any) => c.command);
    expect(names).toContain("hello");
    expect(names).toContain("plugins");
    expect(names.filter((n: string) => n === "status")).toHaveLength(1);
  });

  test("a built-in name is not overridden, with a warning in the log", async () => {
    expect(warnings().some((l) => l.includes("reg: command /status is built in, the built-in one is kept"))).toBe(true);
    await h.send("/status");
    expect(lastReply()).not.toBe("plugin status");
  });

  test("the same name in a second plugin: the first wins", async () => {
    expect(warnings().some((l) => l.includes("other: command /hello is already registered by reg"))).toBe(true);
  });

  test("a throwing handler answers with the error and does not break the router", async () => {
    await h.send("/boom");
    expect(lastReply()).toBe("Ошибка в плагине reg: broken handler");
    await h.send("/hello снова");
    expect(lastReply()).toBe("hello from plugin снова");
  });
});

describe("registerHttpRoute", () => {
  const req = (path: string, init: RequestInit = {}) => new Request(`http://127.0.0.1:7885${path}`, init);

  test("served under /plugins/<name>/ from loopback", async () => {
    const res = await h.router.plugins.handleHttp(req("/plugins/reg/ping"), "127.0.0.1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("pong");
    const echo = await h.router.plugins.handleHttp(req("/plugins/reg/echo", { method: "POST", body: "abc" }), "::1");
    expect(await echo.text()).toBe("abc");
  });

  test("403 through a tunnel or from another host", async () => {
    const fwd = await h.router.plugins.handleHttp(req("/plugins/reg/ping", { headers: { "x-forwarded-for": "1.2.3.4" } }), "127.0.0.1");
    expect(fwd.status).toBe(403);
    const cf = await h.router.plugins.handleHttp(req("/plugins/reg/ping", { headers: { "cf-connecting-ip": "1.2.3.4" } }), "127.0.0.1");
    expect(cf.status).toBe(403);
    const lan = await h.router.plugins.handleHttp(req("/plugins/reg/ping"), "192.168.1.10");
    expect(lan.status).toBe(403);
  });

  test("unknown route 404, wrong method 404, other paths are not handled", async () => {
    expect((await h.router.plugins.handleHttp(req("/plugins/reg/nope"), "127.0.0.1")).status).toBe(404);
    expect((await h.router.plugins.handleHttp(req("/plugins/reg/ping", { method: "POST" }), "127.0.0.1")).status).toBe(404);
    expect((await h.router.plugins.handleHttp(req("/plugins/other/ping"), "127.0.0.1")).status).toBe(404);
    expect(await h.router.plugins.handleHttp(req("/health"), "127.0.0.1")).toBeNull();
  });
});

describe("registerPromptFragment", () => {
  test("a fragment longer than maxChars is cut; the whole block stays within the limit", () => {
    const project = h.topics().topics[TOPIC_KEY].project;
    // Fill the core memory so the plugin budget is small
    writeFileSync(join(project, "VISION.md"), "V".repeat(1200));
    writeFileSync(join(project, "topic-memory.md"), "M".repeat(800));
    const withPlugins = h.router.buildSystemPromptFragment(project, "Backend", undefined, undefined, undefined, TOPIC_KEY);
    const core = h.router.buildSystemPromptFragment(project, "Backend", undefined, undefined, undefined, undefined);
    expect(withPlugins.length).toBeLessThanOrEqual(6500);
    // core memory is not cut for plugins
    expect(withPlugins.startsWith(core)).toBe(true);
    const frag = withPlugins.match(/FRAG-[^\n]*/)?.[0] ?? "";
    expect(frag.length).toBe(100);
    expect(frag).toStartWith(`FRAG-${TOPIC_KEY}-`);
    expect(withPlugins).toContain("BIG-");
    expect(core.length).toBeLessThan(6500 - 300);
  });

  test("no room left: plugins add nothing, the core block is unchanged", () => {
    const project = h.topics().topics[TOPIC_KEY].project;
    writeFileSync(join(project, "VISION.md"), "V".repeat(3000));
    writeFileSync(join(project, "topic-memory.md"), "M".repeat(3000));
    const withPlugins = h.router.buildSystemPromptFragment(project, "Backend", undefined, undefined, undefined, TOPIC_KEY);
    const core = h.router.buildSystemPromptFragment(project, "Backend", undefined, undefined, undefined, undefined);
    expect(withPlugins).toBe(core);
    writeFileSync(join(project, "VISION.md"), "V".repeat(100));
    writeFileSync(join(project, "topic-memory.md"), "M".repeat(100));
  });

  test("fragments reach the runner job", async () => {
    const n = h.jobs.length;
    await h.send("задача");
    expect(h.jobs[n].appendSystemPrompt).toContain(`FRAG-${TOPIC_KEY}-`);
  });
});

describe("schedule", () => {
  test("an interval below the minimum is skipped with a warning", () => {
    expect(warnings().some((l) => l.includes("reg: schedule every 1000 ms skipped"))).toBe(true);
  });
});
