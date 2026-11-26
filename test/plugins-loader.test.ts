/**
 * Plugin API v1, loader (src/plugins.ts) and the /plugins command.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PluginManager, type PluginHost } from "../src/plugins";
import { createHarness, type Harness } from "./helpers/router-harness";

let dir: string;

function host(root: string): PluginHost {
  return {
    coreVersion: "0.4.0",
    root,
    memoryDir: join(root, "memory"),
    pluginDataRoot: join(root, "plugin-data"),
    settings: () => ({ projectsRoot: join(root, "projects") }) as any,
    topics: () => [],
    sendToTopic: async () => {},
    triggerTopic: async () => {},
  };
}

/** Write a plugin module under dir/<name>/index.ts. */
function plugin(name: string, body: string): string {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "index.ts"), body);
  return `./${name}`;
}

function config(entries: unknown[]): string {
  const p = join(dir, "config", "plugins.json");
  mkdirSync(join(dir, "config"), { recursive: true });
  writeFileSync(p, JSON.stringify({ plugins: entries }));
  return p;
}

const GOOD = (name: string, extra = "") => `
export default {
  name: "${name}", version: "1.2.3", apiVersion: 1,
  setup(ctx) {
    ctx.registerCommand({ name: "hello", description: "hi", handler: async (c) => c.reply("hi") });
    ctx.on("spawn:after", () => {});
    ${extra}
  },
};`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tc-plugins-"));
  plugin("good", GOOD("good"));
  plugin("second", GOOD("second"));
  plugin("throws", `
export default {
  name: "throws", version: "0.1.0", apiVersion: 1,
  setup(ctx) {
    ctx.registerCommand({ name: "leak", description: "x", handler: async () => {} });
    throw new Error("boom in setup");
  },
};`);
  plugin("v2", `export default { name: "v2", version: "9.0.0", apiVersion: 2, setup() {} };`);
  plugin("slow", `export default { name: "slow", version: "0.0.1", apiVersion: 1, setup: () => new Promise(() => {}) };`);
  plugin("noexport", `export const x = 1;`);
  plugin("syntax", `export default {{{ not valid`);
  plugin("named", `export const plugin = { name: "named", version: "1.0.0", apiVersion: 1, setup() {} };`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("loader", () => {
  test("no config/plugins.json: nothing loaded, not configured", async () => {
    const pm = new PluginManager(host(dir), join(dir, "config", "absent.json"));
    await pm.load();
    expect(pm.list()).toEqual([]);
    expect(pm.configured).toBe(false);
    expect(pm.describe()).toStartWith("Плагинов нет: config/plugins.json не найден.");
  });

  test("one good plugin: loaded with its registrations", async () => {
    const pm = new PluginManager(host(dir), config([{ path: plugin("good", GOOD("good")), options: { a: 1 } }]));
    await pm.load();
    const [p] = pm.list();
    expect(p).toMatchObject({ name: "good", version: "1.2.3", state: "loaded", options: { a: 1 } });
    expect(p.reg.commands.map((c) => c.name)).toEqual(["hello"]);
    expect(p.reg.hooks["spawn:after"]).toHaveLength(1);
    expect(pm.configured).toBe(true);
  });

  test("broken path, exception, wrong apiVersion: failed with a log line, the rest still load", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const pm = new PluginManager(host(dir), config([
        { path: "./does-not-exist" },
        { path: "./throws" },
        { path: "./v2" },
        { path: "./good" },
        { path: "./noexport" },
        { path: "./syntax" },
      ]));
      await pm.load();
      const byName = Object.fromEntries(pm.list().map((p) => [p.name, p]));
      expect(byName["does-not-exist"]).toMatchObject({ state: "failed" });
      expect(byName["does-not-exist"].error).toStartWith("not found:");
      expect(byName["throws"]).toMatchObject({ state: "failed", error: "setup threw: boom in setup" });
      // whatever it registered before throwing is dropped
      expect(byName["throws"].reg.commands).toEqual([]);
      expect(byName["v2"]).toMatchObject({ state: "failed", version: "9.0.0" });
      expect(byName["v2"].error).toContain("apiVersion 2 is not supported");
      expect(byName["good"].state).toBe("loaded");
      expect(byName["noexport"]).toMatchObject({ state: "failed", error: "no default export" });
      expect(byName["syntax"].state).toBe("failed");
      expect(byName["syntax"].error).toStartWith("import failed:");
      expect(pm.active().map((p) => p.name)).toEqual(["good"]);
      // one log line per failed plugin
      const lines = err.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[Plugins]"));
      expect(lines).toHaveLength(5);
    } finally {
      err.mockRestore();
    }
  });

  test("setup that never resolves times out", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    const mod = await import("../src/plugins");
    try {
      const pm = new PluginManager(host(dir), config([{ path: "./slow" }, { path: "./good" }]));
      const t0 = Date.now();
      await pm.load();
      expect(Date.now() - t0).toBeGreaterThanOrEqual(mod.SETUP_TIMEOUT_MS - 50);
      expect(pm.list()[0]).toMatchObject({ name: "slow", state: "failed" });
      expect(pm.list()[0].error).toContain("timed out");
      expect(pm.list()[1].state).toBe("loaded");
    } finally {
      err.mockRestore();
    }
  }, 15_000);

  test("disabled entry is not imported; order is kept; named export works", async () => {
    const pm = new PluginManager(host(dir), config([
      { path: "./second" }, { path: "./good", enabled: false }, { path: "./named" },
    ]));
    await pm.load();
    expect(pm.list().map((p) => [p.name, p.state])).toEqual([
      ["second", "loaded"], ["good", "disabled"], ["named", "loaded"],
    ]);
  });

  test("invalid JSON in plugins.json: no plugins, no throw", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const p = join(dir, "config", "broken.json");
      writeFileSync(p, "{ not json");
      const pm = new PluginManager(host(dir), p);
      await pm.load();
      expect(pm.list()).toEqual([]);
      expect(pm.describe()).toBe("В config/plugins.json нет плагинов.");
    } finally {
      err.mockRestore();
    }
  });

  test("duplicate name: the second copy fails", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      plugin("good-copy", GOOD("good"));
      const pm = new PluginManager(host(dir), config([{ path: "./good" }, { path: "./good-copy" }]));
      await pm.load();
      expect(pm.list().map((p) => p.state)).toEqual(["loaded", "failed"]);
      expect(pm.list()[1].error).toBe('duplicate plugin name "good"');
    } finally {
      err.mockRestore();
    }
  });
});

describe("/plugins in the router", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  test("without plugins.json the command says so and the router works", async () => {
    await h.router.loadPlugins();
    expect(h.router.plugins.configured).toBe(false);
    await h.send("/plugins");
    expect(h.replies().at(-1)).toStartWith("Плагинов нет");
  });

  test("lists name, version and state", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const pdir = join(h.root, "my-plugins");
      mkdirSync(join(pdir, "ok"), { recursive: true });
      writeFileSync(join(pdir, "ok", "index.ts"), GOOD("ok"));
      h.writeConfig("plugins.json", {
        plugins: [{ path: "./my-plugins/ok" }, { path: "./my-plugins/missing" }, { path: "./my-plugins/ok", enabled: false }],
      });
      const { PluginManager: PM } = await import(join(h.root, "src", "plugins.ts"));
      h.router.plugins = new PM((h.router.plugins as any).host);
      await h.router.loadPlugins();
      await h.send("/plugins");
      const text = h.replies().at(-1)!;
      expect(text).toStartWith("Плагины (1 из 3 загружено):");
      expect(text).toContain("• ok 1.2.3: loaded");
      expect(text).toContain("• missing ?: failed (not found:");
      expect(text).toContain("• ok ?: disabled");
    } finally {
      err.mockRestore();
    }
  });
});
