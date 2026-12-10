/**
 * examples/plugin-hello through config/plugins.example.json, as described in
 * docs/PLUGINS.md "Quick start".
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { claudeReply, createHarness, type Harness } from "./helpers/router-harness";

const REPO = resolve(import.meta.dir, "..");
let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  // Same layout as a checkout: examples/ next to src/, config from the example file
  cpSync(join(REPO, "examples"), join(h.root, "examples"), { recursive: true });
  h.writeConfig("plugins.json", JSON.parse(readFileSync(join(REPO, "config", "plugins.example.json"), "utf-8")));
  await h.router.loadPlugins();
});
afterAll(() => h.close());

test("plugins.example.json loads plugin-hello", async () => {
  await h.send("/plugins");
  expect(h.replies().at(-1)).toContain("• hello 1.0.0: loaded");
});

test("/hello counts finished spawns and output tokens", async () => {
  await h.send("/hello Anna");
  expect(h.replies().at(-1)).toBe("Hello, Anna! Spawns since start: 0, output tokens: 0.");
  const reply = claudeReply("ok");
  (reply.events[2] as any).usage = { input_tokens: 1, output_tokens: 42 };
  h.scripts.push(reply);
  await h.send("сделай что-нибудь");
  await new Promise((r) => setTimeout(r, 50));
  await h.send("/hello");
  expect(h.replies().at(-1)).toBe("Hello, there! Spawns since start: 1, output tokens: 42.");
});
