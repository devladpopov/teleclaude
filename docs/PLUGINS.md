# Plugins

TeleClaude 0.4.0 can load plugins: TypeScript modules that add commands, react to events (an incoming message, a spawn, an outgoing reply), adjust a spawn before it starts, add text to the system prompt and run jobs on a timer. The core stays the same when no plugin is configured.

Plugin API version: **1**.

> **Warning.** A plugin runs inside the router process with the permissions of your user account. It can read your config and tokens, run programs and send messages to any topic. Install only plugins whose code you have read or whose author you trust, the same as any other program you run.

## Contents

- [Quick start: the hello plugin](#quick-start-the-hello-plugin)
- [config/plugins.json](#configpluginsjson)
- [Writing a plugin](#writing-a-plugin)
- [Context (ctx)](#context-ctx)
- [Events](#events)
- [Guarantees](#guarantees)
- [Commands, routes, prompt fragments, schedules](#commands-routes-prompt-fragments-schedules)
- [Versioning](#versioning)
- [Troubleshooting](#troubleshooting)

## Quick start: the hello plugin

The repository ships an example in [`examples/plugin-hello`](../examples/plugin-hello): a `/hello` command and a counter of finished spawns.

1. Copy the example config:

   ```bash
   cp config/plugins.example.json config/plugins.json
   ```

   It contains one entry:

   ```json
   {
     "plugins": [
       { "path": "./examples/plugin-hello", "enabled": true, "options": { "greeting": "Hello" } }
     ]
   }
   ```

2. Restart the router. The log shows:

   ```
   [Plugins] hello 1.0.0 loaded
   [Plugins] 1/1 plugin(s) loaded from .../config/plugins.json
   ```

3. In any topic send `/plugins`: you see `hello 1.0.0: loaded`. Send `/hello`: the bot answers with the greeting and the number of spawns since the start. `/hello` is also in `/help all` and in the Telegram command menu.

To switch a plugin off, set `"enabled": false` or remove its entry, then restart. Delete `config/plugins.json` to run the core without plugins.

## config/plugins.json

```json
{
  "plugins": [
    { "path": "../my-plugin", "enabled": true, "options": { "anything": "the plugin reads" } }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `path` | Plugin location: absolute, or relative to the TeleClaude directory. A directory (its `package.json` `main`, else `index.ts`, `index.js`, `index.mjs`) or a file. |
| `enabled` | `false` = not loaded, shown as `disabled` in `/plugins`. Default `true`. |
| `options` | Any JSON object, passed to the plugin as `ctx.options`. |

The file is gitignored (it holds local paths). Plugins load in the order of this list once, at start, before the command menu is sent to Telegram. Only paths listed here are loaded: TeleClaude never scans directories for plugins.

## Writing a plugin

A plugin is a module whose default export (or a named export `plugin`) is an object:

```ts
// Types only: a relative path to src/plugins.ts of your TeleClaude checkout
import type { TeleclaudePlugin } from "../teleclaude/src/plugins";

const plugin: TeleclaudePlugin = {
  name: "my-plugin",      // letters, digits, - and _; must be unique
  version: "1.0.0",
  apiVersion: 1,
  async setup(ctx) {
    ctx.registerCommand({
      name: "ping",
      description: "Answer pong",
      handler: async (c) => c.reply("pong"),
    });
    ctx.on("spawn:after", (res) => {
      ctx.log("info", `${res.topicKey}: ${res.reason} in ${res.durationMs} ms`);
    });
  },
};

export default plugin;
```

`setup` runs once and may be async. Register everything inside `setup`: registrations made later are not picked up. If `setup` throws or does not finish in 10 seconds, the plugin is marked `failed` and everything it registered is dropped.

Plugins are plain TypeScript run by Bun; no build step is needed. A plugin may have its own `package.json` and dependencies (run `bun install` in its directory).

## Context (ctx)

| Member | What it does |
|--------|--------------|
| `apiVersion`, `coreVersion` | `1` and the TeleClaude version, for example `0.4.0`. |
| `options` | `options` from `plugins.json`. |
| `paths.root`, `paths.config` | TeleClaude directory and its `config/`. |
| `paths.memoryDir`, `paths.projectsRoot` | Shared memory directory and the root of topic projects. |
| `paths.pluginData` | A private writable directory for this plugin (`$TELECLAUDE_HOME/plugin-data/<name>`, default `~/.teleclaude/plugin-data/<name>`). Created before `setup`. |
| `log(level, msg)` | Writes `[Plugins] <name>: msg` to the router log. |
| `settings()` | Current `config/settings.json`, read-only. |
| `topics()` | Registered topics: `key` (`chatId:threadId`), `name`, `projectDir`. |
| `sendToTopic(topicKey, text)` | Sends a message to a topic (long text is split, Markdown is converted as for Claude replies). |
| `triggerTopic(topicKey, text, { model?, inbox? })` | Starts a spawn in a topic with `text` as the user message, like `/loop`. `inbox: true` only posts the text, without starting Claude. |
| `registerCommand`, `registerHttpRoute`, `registerPromptFragment`, `schedule` | See [below](#commands-routes-prompt-fragments-schedules). |
| `registerMcpServer(name, def)` | Recorded, not applied yet (planned for a later release); a warning is logged at start. |
| `on(event, handler)` | Subscribes to an [event](#events). |

## Events

| Event | When | Payload | Return value |
|-------|------|---------|--------------|
| `message:received` | After the `allowedUsers` check, before the topic queue | `{ topicKey, text, fromId, messageId }` | Ignored (read only) |
| `spawn:before` | Before a job goes to the runner (or direct spawn) | `{ topicKey, executor, model, effort, resume, maxTurns, extraPrompt }` | Optional patch: `{ model?, effort?, resume?, maxTurns?, extraPrompt? }` |
| `spawn:after` | After the job ends, also on errors | `{ topicKey, request, sessionId, usage, durationMs, reason, resultText }` | Ignored |
| `outgoing:format` | Before a reply is split into Telegram messages | `{ topicKey, text }` | Optional new text (string) |
| `director:tick` | After each Director tick | `{ registry }` | Ignored |
| `director:summary` | When the morning summary is built | `{ date }` (`YYYY-MM-DD`) | Optional section (string), appended to the summary |
| `topic:created` | After a new topic project is created from templates | `{ topicKey, name, projectDir }` | Ignored (add your files to `projectDir`) |
| `shutdown` | When the router stops | none | Ignored; all plugins together get 3 seconds |

Details:

- **`spawn:before` is a chain.** Handlers run in `plugins.json` order; each one gets the request as changed by the previous ones. Fields of the wrong type are ignored. `resume: false` starts a new session instead of continuing the topic's one. `maxTurns` becomes `--max-turns` for Claude. `extraPrompt` is appended to the system prompt of this spawn only.
- **`spawn:after`.** `usage` has `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` when the executor reported them (Claude does). `reason` is `success`, the result subtype (for example `error_max_turns`), `error`, `timeout` or `cancelled`. `request` is the request after `spawn:before`.
- **`outgoing:format` is a chain** as well. It also applies to `ctx.sendToTopic`.

## Guarantees

- **No plugins, no change.** Without `config/plugins.json` nothing is imported and the router behaves exactly as before. With plugins that do not use `spawn:before` or `spawn:after`, the spawn request is the same as without plugins.
- **Isolation.** Every hook call is wrapped in try/catch with a 2-second timeout. A failed or slow hook is skipped: the core uses the value it had before that plugin, and the remaining plugins still run.
- **Circuit breaker.** 5 hook errors or timeouts in a row disable the plugin until the router restarts. The log gets a line and the owner (first user in `telegram.allowedUsers`) gets one Telegram message. `/plugins` shows `disabled` with the reason.
- **Loading errors** (bad path, import error, wrong `apiVersion`, duplicate name, `setup` failure or timeout) mark only that plugin `failed`, with one log line. The router starts and the other plugins load.
- **Built-in commands win.** A plugin cannot replace a built-in command.
- **Memory first.** Plugin prompt fragments only use the space left in the memory block (about 6,500 characters); plugins are cut, core memory is not.
- **HTTP only on loopback.** Plugin routes are served only under `/plugins/<name>/` and only to local clients, never through a tunnel.

Hooks that do long work (network calls, indexing) should start it and return, not await it: anything slower than 2 seconds is cut off.

## Commands, routes, prompt fragments, schedules

### registerCommand

```ts
ctx.registerCommand({
  name: "usage",                  // without the slash, [a-z0-9_]{1,32}
  description: "Token usage",     // shown in /help all and the Telegram menu
  handler: async (c) => {
    // c.topicKey, c.chatId, c.threadId, c.args (text after the command), c.fromId
    await c.reply(`args: ${c.args}`);
  },
});
```

Plugin commands are checked after every built-in one. A name taken by a built-in command (for example `status`) is skipped with a warning in the log; if two plugins register the same name, the first one in `plugins.json` keeps it. A handler that throws answers with one error line in the topic. Commands are available only to `telegram.allowedUsers`, like all other commands.

### registerHttpRoute

```ts
ctx.registerHttpRoute("GET", "/status", async (req) => Response.json({ ok: true }));
// served at http://127.0.0.1:7885/plugins/<name>/status
```

The path is always placed under `/plugins/<name>/`. Requests are accepted only from loopback (`127.0.0.1`, `::1`) and are rejected with 403 if they carry `cf-connecting-ip` or `x-forwarded-for`, the same rule as `/internal/trigger`. A handler error returns 500.

### registerPromptFragment

```ts
ctx.registerPromptFragment((topicKey) => `Remember the style guide of ${topicKey}.`, { maxChars: 400 });
```

Called for every spawn while the system prompt is built. Return `undefined` or an empty string to add nothing. Each fragment is cut to `maxChars`; all fragments together get only what is left of the memory block after `VISION.md`, `SOUL.md`, `topic-memory.md` and the other memory files.

### schedule

```ts
ctx.schedule(15 * 60_000, async () => { /* every 15 minutes */ });
```

Minimum interval 10 seconds. A run is skipped if the previous one is still going. Errors are logged. Timers stop when the router shuts down or the plugin is disabled.

## Versioning

- The plugin declares `apiVersion: 1`. A plugin with another value is not loaded and `/plugins` says why.
- Breaking changes to this contract come only with `apiVersion: 2`, and the core will then accept both versions for at least one minor release.
- New events and new optional context members can appear in any minor release.

## Troubleshooting

| Symptom | What to check |
|---------|---------------|
| `/plugins` says `config/plugins.json` not found | The file is in `config/` of the TeleClaude directory, not in the project of a topic. |
| `failed (not found: ...)` | `path` is relative to the TeleClaude directory; use an absolute path if in doubt. |
| `failed (import failed: ...)` | A syntax or dependency error in the plugin; run `bun run <path>/index.ts` to see it. |
| `failed (apiVersion ...)` | The plugin is made for another TeleClaude version. |
| `disabled (disabled after 5 hook errors in a row ...)` | Fix the plugin and restart the router. The log has each error. |
| A command does not appear in the Telegram menu | The menu is sent at start; restart the router after adding a plugin. |
