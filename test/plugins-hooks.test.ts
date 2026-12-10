/**
 * Plugin API v1, hooks: spawn:before chain and isolation, spawn:after usage,
 * message:received, outgoing:format, topic:created. Telegram and the runner
 * are mocked (helpers/router-harness.ts).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { CHAT_ID, TOPIC_KEY, USER_ID, UUID, createHarness, type Harness, type JobScript } from "./helpers/router-harness";

const T = (globalThis as any).__tcHooks = {
  seenBySecond: [] as any[],
  after: [] as any[],
  received: [] as any[],
  created: [] as any[],
  flaky: "ok" as "ok" | "throw" | "hang",
  flakyCalls: 0,
};

const PLUGINS: Record<string, string> = {
  first: `
export default {
  name: "first", version: "1.0.0", apiVersion: 1,
  setup(ctx) {
    ctx.on("spawn:before", () => ({ model: "sonnet", effort: "low", maxTurns: 7, extraPrompt: "EXTRA-A" }));
    ctx.on("message:received", (e) => { globalThis.__tcHooks.received.push(e); });
    ctx.on("topic:created", (e) => { globalThis.__tcHooks.created.push(e); });
  },
};`,
  second: `
export default {
  name: "second", version: "1.0.0", apiVersion: 1,
  setup(ctx) {
    ctx.on("spawn:before", (req) => {
      globalThis.__tcHooks.seenBySecond.push({ ...req });
      return { extraPrompt: req.extraPrompt + "|B", resume: false };
    });
    ctx.on("spawn:after", (res) => { globalThis.__tcHooks.after.push(res); });
    ctx.on("outgoing:format", (e) => e.text + " [fmt]");
  },
};`,
  flaky: `
export default {
  name: "flaky", version: "0.0.1", apiVersion: 1,
  setup(ctx) {
    ctx.on("spawn:before", () => {
      const t = globalThis.__tcHooks;
      t.flakyCalls++;
      if (t.flaky === "throw") throw new Error("flaky broke");
      if (t.flaky === "hang") return new Promise(() => {});
      return { model: "fable" };
    });
  },
};`,
};

function replyWithUsage(text: string): JobScript {
  return {
    events: [
      { type: "system", subtype: "init", session_id: UUID },
      { type: "assistant", message: { content: [{ type: "text", text }] }, session_id: UUID },
      {
        type: "result", subtype: "success", result: text, session_id: UUID,
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      },
    ],
    exitCode: 0,
  };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

let h: Harness;
let warn: ReturnType<typeof spyOn>;
let err: ReturnType<typeof spyOn>;

beforeAll(async () => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  err = spyOn(console, "error").mockImplementation(() => {});
  h = await createHarness();
  for (const [name, body] of Object.entries(PLUGINS)) {
    mkdirSync(join(h.root, "plugins", name), { recursive: true });
    writeFileSync(join(h.root, "plugins", name, "index.ts"), body);
  }
  // A first message without plugins gives the topic a session to resume.
  await h.send("привет");
  h.writeConfig("plugins.json", {
    plugins: [{ path: "./plugins/first" }, { path: "./plugins/second" }, { path: "./plugins/flaky" }],
  });
  await h.router.loadPlugins();
});
afterAll(() => {
  h.close();
  warn.mockRestore();
  err.mockRestore();
});

describe("spawn:before", () => {
  test("baseline job without plugins resumed the session and had no plugin flags", () => {
    const job = h.jobs[0];
    expect(job.flags).not.toContain("--max-turns");
    expect(job.appendSystemPrompt ?? "").not.toContain("EXTRA-A");
    expect(h.router.plugins.active().map((p: any) => p.name)).toEqual(["first", "second", "flaky"]);
  });

  test("changes from a chain of plugins reach the runner request, in plugins.json order", async () => {
    T.flaky = "ok";
    const n = h.jobs.length;
    await h.send("сделай задачу");
    const job = h.jobs[n];
    // flaky (last) wins the model; first set effort and maxTurns; second chained extraPrompt and resume
    expect(job.model).toContain("fable");
    expect(job.flags).toEqual(expect.arrayContaining(["--effort", "low", "--max-turns", "7"]));
    expect(job.appendSystemPrompt).toContain("EXTRA-A|B");
    expect(job.sessionId).toBeUndefined();
    // second got what first returned
    expect(T.seenBySecond.at(-1)).toMatchObject({ topicKey: TOPIC_KEY, executor: "claude", model: "sonnet", effort: "low", maxTurns: 7, extraPrompt: "EXTRA-A", resume: true });
  });

  test("exception in a hook: the request keeps the value from before that plugin", async () => {
    T.flaky = "throw";
    const n = h.jobs.length;
    await h.send("ещё задача");
    const job = h.jobs[n];
    expect(job.model).toContain("sonnet");
    expect(job.flags).toEqual(expect.arrayContaining(["--max-turns", "7"]));
  });

  test("a hook that hangs is cut at 2 s and the spawn goes on", async () => {
    T.flaky = "hang";
    const n = h.jobs.length;
    const t0 = Date.now();
    await h.send("задача с зависшим хуком");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
    expect(h.jobs[n].model).toContain("sonnet");
  }, 10_000);

  test("5 errors in a row disable the plugin until restart, owner gets one message", async () => {
    T.flaky = "throw";
    // 2 errors so far (throw + hang); 3 more
    for (let i = 0; i < 3; i++) await h.send(`ошибка ${i}`);
    const flaky = h.router.plugins.list().find((p: any) => p.name === "flaky");
    expect(flaky.state).toBe("disabled");
    expect(flaky.error).toContain("5 hook errors in a row");
    await until(() => h.calls.some((c) => c.method === "sendMessage" && c.payload.chat_id === USER_ID));
    const calls = T.flakyCalls;
    await h.send("после отключения");
    expect(T.flakyCalls).toBe(calls);
    const owner = h.calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === USER_ID);
    expect(owner).toHaveLength(1);
    expect(String(owner[0].payload.text)).toContain("Плагин flaky отключён до перезапуска");
    await h.send("/plugins");
    expect(h.replies().at(-1)).toContain("• flaky 0.0.1: disabled");
  });
});

describe("spawn:after", () => {
  test("gets usage, duration, reason and the request", async () => {
    T.after.length = 0;
    h.scripts.push(replyWithUsage("готово"));
    await h.send("посчитай");
    await until(() => T.after.length > 0);
    const res = T.after[0];
    expect(res).toMatchObject({
      topicKey: TOPIC_KEY, reason: "success", sessionId: UUID, resultText: "готово",
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 },
      request: { model: "sonnet", maxTurns: 7, resume: false },
    });
    expect(typeof res.durationMs).toBe("number");
  });

  test("a failed job is reported with its reason", async () => {
    T.after.length = 0;
    h.scripts.push({
      events: [{ type: "result", subtype: "error_max_turns", is_error: true, result: "", session_id: UUID }],
      exitCode: 0,
    });
    await h.send("длинная задача");
    await until(() => T.after.length > 0);
    expect(T.after[0].reason).toBe("error_max_turns");
  });
});

describe("other events", () => {
  test("message:received sees the text after the allowedUsers check, not before", async () => {
    T.received.length = 0;
    await h.send("чужое", { from: 999 });
    expect(T.received).toEqual([]);
    await h.send("/plugins");
    expect(T.received).toEqual([expect.objectContaining({ topicKey: TOPIC_KEY, text: "/plugins", fromId: USER_ID })]);
  });

  test("outgoing:format rewrites the reply text", async () => {
    h.scripts.push(replyWithUsage("ответ"));
    await h.send("скажи");
    expect(h.replies().some((r) => r.includes("ответ [fmt]"))).toBe(true);
  });

  test("topic:created fires for a new topic", async () => {
    T.created.length = 0;
    await h.send("новый топик", { threadId: 77 });
    await until(() => T.created.length > 0);
    expect(T.created[0]).toMatchObject({ topicKey: `${CHAT_ID}:77` });
    expect(typeof T.created[0].projectDir).toBe("string");
  });
});
