# Changelog

All notable changes to TeleClaude are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.1] - 2026-12-18

### Added

- **Spawn retry.** When an automatic run fails because of the machine (disk full, runner down or busy), the topic gets a plain explanation and the run is retried after 5 and 30 minutes; after that one alert goes to `reliability.alertTopicKey` (or to the log). Model and session errors are not retried. Turn off with `reliability.spawnRetry: false`.
- **Ops alerts** (`src/ops-alert.ts`): service alerts go straight to the Bot API, not through the runner or the bot instance, to `reliability.alertTopicKey`; one key at most once per 30 minutes, remembered across restarts in `config/ops-alert-state.json`. Spawn-retry, disk guard and a new runner check use it: 3 failed job submissions in a row (runner busy does not count) send one alert.
- **Log setup** (`src/log-setup.ts`, loaded first): ISO time at the start of every log line, `[loop-lag]` when the event loop stalls for more than 2 seconds, and a `[mem]` line every 15 minutes. Turn off with `TELECLAUDE_LOG_SETUP=0`.
- **Outgoing format** (opt-in, `outgoingFormat.enabled`): before an answer is sent, pipe tables (Telegram does not render them) become aligned code blocks, and guillemets and curly double quotes become straight quotes. Code blocks, inline code, URLs and file paths are never touched; each rule can be switched off. Runs after the plugin `outgoing:format` hook; taste rules such as emoji or dashes belong in a plugin on that hook.
- **Disk guard** (opt-in, `reliability.diskGuard.enabled`): one alert when free space drops below `minFreeGb` (default 5 GB), repeated every 6 hours while low, and one message when it is back to normal.

## [0.4.0] - 2026-12-10

### Added

- **Plugin API v1.** Plugins listed in `config/plugins.json` (example in `config/plugins.example.json`) are loaded at start, in order, with an `apiVersion` check. Without the file nothing is loaded and the core behaves as before. See [docs/PLUGINS.md](docs/PLUGINS.md).
- Events: `message:received`, `spawn:before` (change model, effort, resume, max turns, extra prompt; chained in `plugins.json` order), `spawn:after` (usage, duration, reason), `outgoing:format`, `director:tick`, `director:summary`, `topic:created`, `shutdown`.
- Plugin registrations: commands (in `/help all` and the Telegram menu; built-in commands always win), HTTP routes under `/plugins/<name>/` (loopback only), system prompt fragments (within the memory block limit, plugins are cut first), timers.
- Isolation: every hook call has try/catch and a 2-second timeout; 5 errors in a row disable the plugin until restart and notify the owner once. A plugin that fails to load does not stop the router or the other plugins.
- `/plugins`: loaded plugins with version and state (`loaded`, `failed`, `disabled`).
- `examples/plugin-hello`: `/hello` and a spawn counter.
- `docs/PROVIDERS.md` (and `docs/PROVIDERS.ru.md`): the Providers section moved out of the README.
- `TELEGRAM_API_ROOT` (optional): Bot API server for a local `telegram-bot-api` or a test double; default `https://api.telegram.org`.

### Changed

- Runner jobs and direct spawns accept `--max-turns` and a forced new session when a plugin asks for them; the router keeps the usage of the last job per topic.
- README: a short Providers section with a link to `docs/PROVIDERS.md`, a Plugins section, a Security note on plugin permissions.

### Fixed

- Daemons: a stale lock whose pid was reused by another process after a reboot no longer blocks startup (the process name, command line and start time are checked).
- CI: `scripts/leak-check.ts` checks for private names, owner paths, chat ids and tokens before tests.

### Removed

- README Roadmap item on verified YandexGPT and GigaChat agent mode.

### Not yet

- `registerMcpServer` is accepted but not applied; planned for 0.4.1.

## [0.3.0] - 2026-10-23

### Added

- **Providers.** A second executor next to Claude Code: [OpenCode](https://opencode.ai) with any OpenAI-compatible API (DeepSeek, Qwen, others). `config/providers.json` (example in `config/providers.example.json`) lists providers; `/provider [id]` switches a topic, with buttons, without a restart.
- Runner executors (`runner/src/executors/`): `claude` keeps the exact previous command line; `opencode` runs `opencode run --format json` and converts its events into the Claude stream-json shape, so the router, Director and rate-limit detection see one format.
- Sessions per executor: `config/topics.json` keeps the Claude session in `sessionId` and others in `sessions`; moving a topic to another provider and back continues both conversations.
- Memory and rules reach OpenCode as an instructions file; MCP servers from `spawn-mcp-config.json` are converted into OpenCode's `mcp` config.
- Reply prefix with the real provider and model, for example `[deepseek:deepseek-chat]`.
- README sections "Your data" and "Providers".

### Changed

- Director pauses per quota pool: the Claude authentication mode, or `provider:<id>` for other providers. A limit on one provider no longer pauses topics on another.
- `/account` is described as the Claude authentication mode in bot texts and docs. `config/accounts.example.json` shows one API key mode and one personal login.
- Requirements recommend an Anthropic API key; your own Claude Code login is for personal use (see Terms of use).
- `runner/src/claude-spawn.ts` is now `runner/src/spawn.ts`.

### Fixed

- Director now pauses a provider when its rate limit comes back as reply text (every OpenCode 429): the router reported such a trigger as a plain success.
- `--mcp-config` is passed only when the file exists; on a fresh install without `spawn-mcp-config.json` every Claude spawn failed with "Invalid MCP configuration".
- Runner: a job finishes when the worker has written its exit code, not when the CLI pid disappears; a clean run is no longer recorded as failed in that gap.
- Runner: a CLI that cannot be started (missing `opencode`, wrong path) fails at once with the spawn error instead of hanging until the idle timeout.
- Runner: the last lines of a job (result, `runner_exit`) are read before the completion event; Cyrillic characters split between two reads are no longer broken.
- `/remind`, `/unremind` and `/reminders` re-read `config/reminders.json`, so reminders created by `reminder-mcp` in the meantime are not lost.
- No "Dashboard uploaded" log line when dashboard sync is off.

### Tests and CI

- `bun test` covers runner executors (command lines, event parsing, 429, errors), the runner job lifecycle with a fake CLI, `config/providers.json` and `/provider`, sessions per (topic, executor), the Director pause per provider, `/loop` and reminders. Telegram and the CLIs are mocked.
- GitHub Actions: install, typecheck and tests on Ubuntu and Windows.

### Security

- Provider keys are read from `keyFile` (relative to `TELECLAUDE_HOME`, default `~/.teleclaude`) at spawn time and go only into that job's environment; OpenCode gets them as an `{env:NAME}` reference.
- Jobs on other providers do not receive the router's own secrets (bot token, webhook secret, Claude credentials, other providers' keys).
- The runner worker deletes `env.json` right after reading it, and job metadata (`meta.json`) no longer stores the job environment.

### Documentation

- Windows services: run the router and the runner under the account where Bun and Claude Code are installed, not LocalSystem, and pass `PATH` through `AppEnvironmentExtra`. Under LocalSystem the runner failed on the first job with `Executable not found in $PATH: "bun"` (found by a clean install in Windows Sandbox).
- `icacls` command that leaves `.env` readable only by your account and SYSTEM; by default every local user could read it.
- Install steps checked on a clean Ubuntu machine and a clean Windows 11.

### Known issues

- When the Anthropic credit balance is zero, the bot replies with the raw CLI error instead of a short explanation.
- `scripts/doctor.ps1` reports false FAIL lines on a fresh install before the first run.
- nssm.cc is sometimes unavailable (HTTP 503); keep a copy of `nssm.exe`.

## [0.2.0] - 2026-09-23

### Added

**Sessions and memory**

- Topics are now isolated Claude Code sessions. The router stores the real Claude Code session id (UUID) per topic in `config/topics.json` and passes it as `--resume <session-id>`.
- Per-topic mutex: messages inside one topic run strictly in order, so two `--resume` calls never hit the same session at once. Different topics still run in parallel up to `processes.maxConcurrent`.
- Memory injection on every spawn through `--append-system-prompt` (`VISION.md`, `SOUL.md`, `topic-memory.md`, `main-memory.md` and optional per-topic `contextFiles`), because the appended prompt is not persisted across `--resume`. The block is capped to stay within Windows command-line limits.
- `VISION.md` per topic and the `/vision` command to show or edit the topic goal.
- Checkpoint discipline: the injected rules ask the agent to keep `CHECKPOINT.md` (`STATUS`, `TASK`, `LAST_ACTION`, `NEXT`, `DO_NOT_REDO`, `VERIFY_BEFORE_ACT`) in the project root.
- `templates/TG-RULES.md`: a short generic template of Telegram formatting rules, shown by `/rules`, with a condensed version in every system prompt.

**Runner sidecar**

- `runner/`: a separate process that owns the `claude` spawns. Processes run detached with file-based stdio, job state lives on disk, and the router reads events over SSE with `Last-Event-ID`, so a router restart does not kill running jobs. Includes an idle watchdog and a concurrency limit. Enabled with `runner.enabled`.

**Director** (`src/director.ts`, no LLM calls)

- Scans every mapped project's `CHECKPOINT.md` every 15 minutes and writes `config/director-registry.json`, `config/director-dashboard.json` and an activity log.
- Auto-triggers stale `IN_PROGRESS` topics with guards: allowed chats (`DIRECTOR_ALLOWED_CHATS`), per-tick cap, base and adaptive cooldowns, daily budget per topic, consecutive-trigger cap that resets on human activity, self-trigger blacklist, night window for communication topics, per-account quota pause after rate limits, fast retry after failed runner jobs.
- PEV mode (`EXECUTION_MODE: pev`): plan, execute, verify, with an optional visual verification phase in the browser.
- Dependencies between topics with `BLOCKS` and `BLOCKED_BY`.
- Checkpoint fields `PRIORITY`, `AUTO_MODEL`, `ARCHIVED`, `BLOCKED_AT_NIGHT`, and the `/priority`, `/archive`, `/unarchive` commands.
- Morning summary posted to `DIRECTOR_SUMMARY_TOPIC`.
- Optional dashboard sync over SSH to a static host (`src/dashboard-sync.ts`, `DASHBOARD_SYNC_*` variables), off while `DASHBOARD_SYNC_REMOTE` is unset.
- Topic classification in the optional `config/director-topics.json`.
- Clusters of topics and periodic deep audits are documented as a usage pattern (a dedicated Director topic plus `/loop`), not as built-in code.

**Cross-topic work and scheduling**

- `mcp-router` MCP server with `trigger_topic(topicKey, text)` to start work in another topic and `current_topic()` to get the caller's own topic key.
- `mcp-reminder` MCP server (`schedule_reminder`, `list_reminders`, `cancel_reminder`) and the `/remind`, `/reminders`, `/unremind` commands. Reminders missed while the router was down fire on startup.
- Recurring tasks: `/loop <interval> <text>`, `/loops`, `/unloop`, stored in `config/recurring.json`, intervals from `1m` to `30d`.

**Accounts and models**

- `/account` slots in `config/accounts.json` with types `default`, `token` (`CLAUDE_CODE_OAUTH_TOKEN` from a file), `configDir` (`CLAUDE_CONFIG_DIR`) and `apikey` (`ANTHROPIC_API_KEY` from a file). The active slot applies to new spawns without a restart.
- Rate-limit detection in replies and errors. Director pauses auto-triggers for the affected account until the quota window resets. Switching slots stays manual; there is no automatic slot switching.
- `/model` and `/effort` per topic (`--model`, `--effort`), with alias to exact slug mapping in `MODEL_SLUGS`.
- `ensureModelPrefix`: the router adds a model tag such as `[opus-5.5]` when a reply does not start with one.

**Browser pool**

- Broker (`scripts/browser-pool-broker.ts`, loopback only) that gives each topic its own browser MCP process with an isolated context on a shared, logged-in Chrome over CDP.
- Dedicated Chrome profiles for selected topics (own `user-data-dir` and CDP port, no shared cookies), mapped in `config/browser-dedicated.json`.
- Limits on concurrent browsers, an idle reaper, orphan cleanup, and fallback to the static MCP config on any broker error.

**Media**

- Whisper voice transcription with on-demand start of the Docker container (`whisper.autoStart`, `scripts/ensure-whisper.ps1`). Transcripts are saved in the project.
- Video: audio track through Whisper plus evenly spaced frames through ffmpeg.
- Photos: the largest size is downloaded and passed to the agent by path.
- Documents: downloaded and passed by path, with an optional installer for PDF, DOCX, XLSX and PPTX skills.

**Optional integrations** (both off by default)

- Knowledge base hook (`config/kb.local.json`). When enabled, it sends the text of every incoming message to your own endpoint.
- Realtime extractor. Created only when `GEMINI_API_KEY` is set. When enabled, it sends message text to the Google Gemini API and saves extracted facts into memory.

**Operations and output**

- Per-block streaming to Telegram, fence-aware splitting of long messages, heartbeat status edits during long tool runs.
- Single-instance lock (`.router.pid`), `/health` endpoint, optional webhook mode, recovery of orphaned "thinking..." messages after a crash.
- New commands: `/cancel`, `/killall`, `/alive`, `/topics`, `/pause`, `/resume`, `/quiet`, `/mode`, `/rules`, `/project`, `/whoami`, `/uptime`, `/version`, `/runner`, `/logs`.
- Windows helper scripts: `doctor.ps1`, `mcp-health-watchdog.ps1`, `playwright-mcp-daemon.ps1`, `setup-cloudflared.ps1`, `set-telegram-webhook.ps1`.

### Changed

- Session continuity no longer uses `--continue`. Each topic resumes its own session by id, so sessions from different topics cannot mix. Old non-UUID session ids are ignored and the topic starts a fresh session.
- Optional configuration moved to environment variables (see `.env.example`) and to new `config/*.example.json` files: `accounts`, `director-topics`, `browser-dedicated`. All runtime `config/*.json` files are gitignored.
- `config/settings.json` gained new keys: `processes.defaultModel`, `processes.idleTimeoutMinutes`, `processes.heartbeatAfterSeconds`, `processes.heartbeatIntervalSeconds`, `runner`, `browserPool`, `whisper.autoStart`, `whisper.startupTimeoutSeconds`, `whisper.healthTimeoutMs`. Keys from 0.1.0 remain valid.
- Default data directories live under `~/.teleclaude/`: shared memory `~/.teleclaude/memory` (`TELECLAUDE_MEMORY_DIR`), browser pool profiles `~/.teleclaude/browser-pool` (`BROWSER_POOL_PROFILE_ROOT`), bot browser profile `~/.teleclaude/browser-profile` (`BOT_BROWSER_PROFILE`).
- `browser-mcp` depends only on pinned `@modelcontextprotocol/sdk` 1.29.0 and `playwright-core` 1.63.0.

### Removed

- `--continue` based session handling.

### Security

- The router HTTP server binds to `127.0.0.1` by default (`ROUTER_BIND_HOST`).
- The runner binds to `127.0.0.1` (`CLAUDE_RUNNER_HOST`), since it accepts jobs without authentication.
- `/internal/trigger` accepts only loopback peers, rejects requests carrying `cf-connecting-ip` or `x-forwarded-for` (traffic that came through a tunnel or proxy), and optionally requires the `x-router-internal-secret` header to match `ROUTER_INTERNAL_SECRET`. `mcp-router` sends the header automatically when the variable is set.
- Webhook mode checks `ROUTER_WEBHOOK_SECRET` on every request.
- Only `telegram.allowedUsers` are obeyed; messages from other users and from bots are ignored.
- `ANTHROPIC_API_KEY` is removed from the child environment unless the active slot is of type `apikey`.
- Secrets and runtime configs (`.env`, `config/*.json`, logs, start scripts with tokens) are gitignored.
- Optional integrations that send message text to external services (knowledge base hook, Gemini extractor) are off by default and documented as such.

## [0.1.0] - 2026-04-05

Initial release.

### Added

- Router that maps each topic of a Telegram supergroup to its own project directory and Claude Code process.
- Session continuity with `--continue`.
- Three-level memory: `SOUL.md`, `main-memory.md`, `topic-memory.md`, with a memory manager for periodic cleanup and deduplication.
- Context compactor that saves key decisions to memory when the context grows.
- Optional voice transcription through a local Whisper server.
- Project factory that creates a project directory from `templates/` for new topics.
- Bot commands: `/help`, `/status`, `/ttl`, `/name`, `/compact`, `/reset`, `/kill`, `/memory`.

[0.4.1]: https://github.com/devladpopov/teleclaude/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/devladpopov/teleclaude/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/devladpopov/teleclaude/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/devladpopov/teleclaude/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/devladpopov/teleclaude/releases/tag/v0.1.0
