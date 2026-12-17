import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FailStreak, OpsAlert } from "../src/ops-alert";

const dir = mkdtempSync(join(tmpdir(), "tc-opsalert-"));
let n = 0;
const freshState = () => join(dir, `state-${n++}.json`);

type Call = { url: string; body: any };
function fakeFetch(status = 200, throws = false) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (throws) throw new Error("network down");
    return new Response("{}", { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("OpsAlert", () => {
  test("sends to the configured topic via the Bot API, with a prefix", async () => {
    const f = fakeFetch();
    const a = new OpsAlert({ token: "T", topicKey: "-100500:42", apiRoot: "http://bot.local/", stateFile: freshState(), fetchFn: f.fn });
    expect(await a.send("k", "runner is down")).toBe(true);
    expect(f.calls.length).toBe(1);
    expect(f.calls[0].url).toBe("http://bot.local/botT/sendMessage");
    expect(f.calls[0].body.chat_id).toBe(-100500);
    expect(f.calls[0].body.message_thread_id).toBe(42);
    expect(f.calls[0].body.text).toBe("[ops-alert] runner is down");
  });

  test("general topic and plain chat have no thread id", async () => {
    const f = fakeFetch();
    const a = new OpsAlert({ token: "T", topicKey: "-100500:general", stateFile: freshState(), fetchFn: f.fn });
    await a.send("k", "x");
    expect(f.calls[0].body.message_thread_id).toBeUndefined();
    expect(f.calls[0].url.startsWith("https://api.telegram.org/")).toBe(true);
  });

  test("without a topic nothing is sent and send() returns false", async () => {
    const f = fakeFetch();
    for (const topicKey of [undefined, "", "nonsense", "abc:1"]) {
      const a = new OpsAlert({ token: "T", topicKey, stateFile: freshState(), fetchFn: f.fn });
      expect(await a.send("k", "x")).toBe(false);
    }
    expect(f.calls.length).toBe(0);
  });

  test("same key is deduplicated within the window, other keys pass", async () => {
    const f = fakeFetch();
    const a = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: freshState(), fetchFn: f.fn, dedupeMinutes: 30 });
    expect(await a.send("k1", "a")).toBe(true);
    expect(await a.send("k1", "b")).toBe(false);
    expect(await a.send("k2", "c")).toBe(true);
    expect(f.calls.length).toBe(2);
  });

  test("dedupe survives a restart through the state file", async () => {
    const file = freshState();
    const f = fakeFetch();
    await new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: f.fn }).send("loop", "a");
    await new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: f.fn }).send("loop", "a");
    expect(f.calls.length).toBe(1);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf-8")))).toContain("loop");
  });

  test("expired dedupe entry lets the alert through again", async () => {
    const file = freshState();
    writeFileSync(file, JSON.stringify({ old: Date.now() - 31 * 60_000 }));
    const f = fakeFetch();
    const a = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: f.fn });
    expect(await a.send("old", "x")).toBe(true);
  });

  test("corrupt or unwritable state file does not break sending, memory dedupe still works", async () => {
    const file = freshState();
    writeFileSync(file, "{not json");
    const f = fakeFetch();
    const a = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: f.fn });
    expect(await a.send("k", "x")).toBe(true);
    const b = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: join(dir, "no-such-dir", "s.json"), fetchFn: f.fn });
    expect(await b.send("k", "x")).toBe(true);
    expect(await b.send("k", "x")).toBe(false);
  });

  test("network error or HTTP error returns false and never throws", async () => {
    const a = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: freshState(), fetchFn: fakeFetch(0, true).fn });
    expect(await a.send("k", "x")).toBe(false);
    const b = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: freshState(), fetchFn: fakeFetch(400).fn });
    expect(await b.send("k", "x")).toBe(false);
  });

  test("the bot token never appears in log output", async () => {
    const logs: string[] = [];
    const orig = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = (...x: unknown[]) => { logs.push(x.join(" ")); };
    try {
      const a = new OpsAlert({ token: "SECRET123", topicKey: "-1:2", stateFile: freshState(), fetchFn: fakeFetch(0, true).fn });
      await a.send("k", "x");
    } finally { [console.log, console.warn, console.error] = orig; }
    expect(logs.join("\n")).not.toContain("SECRET123");
  });
});

describe("OpsAlert delivery failures", () => {
  test("a failed delivery does not mute the key", async () => {
    const file = freshState();
    const bad = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: fakeFetch(500).fn });
    expect(await bad.send("k", "x")).toBe(false);
    expect(await bad.send("k", "x")).toBe(false); // retried, not suppressed: still 500
    const good = fakeFetch();
    expect(await new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: file, fetchFn: good.fn }).send("k", "x")).toBe(true);
    expect(good.calls.length).toBe(1);
  });
  test("network error releases the key too", async () => {
    const a = new OpsAlert({ token: "T", topicKey: "-1:2", stateFile: freshState(), fetchFn: fakeFetch(0, true).fn });
    await a.send("k", "x");
    const logs: string[] = []; const orig = console.warn;
    console.warn = (...x: unknown[]) => { logs.push(x.join(" ")); };
    try { await a.send("k", "x"); } finally { console.warn = orig; }
    expect(logs.join("\n")).not.toContain("suppressed");
  });
  test("empty token keeps logs readable", async () => {
    const logs: string[] = []; const orig = console.error;
    console.error = (...x: unknown[]) => { logs.push(x.join(" ")); };
    try {
      await new OpsAlert({ token: "", topicKey: "-1:2", stateFile: freshState(), fetchFn: fakeFetch(0, true).fn }).send("k", "x");
    } finally { console.error = orig; }
    expect(logs.join("\n")).toContain("network down");
  });
});

describe("FailStreak", () => {
  test("alerts on the threshold failure and again only after a success resets it", () => {
    const s = new FailStreak(3);
    expect([s.fail(), s.fail(), s.fail(), s.fail()]).toEqual([false, false, true, false]);
    expect(s.count).toBe(4);
    s.ok();
    expect(s.count).toBe(0);
    expect([s.fail(), s.fail(), s.fail()]).toEqual([false, false, true]);
  });
});
