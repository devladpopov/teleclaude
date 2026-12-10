# Providers

A topic runs on one provider at a time. `/provider` shows the current one with buttons, `/provider <id>` switches the topic, `/provider default` returns it to the default. The change applies from the next message; a running job finishes as it started.

| Provider | Executor | How it connects | Status |
|----------|----------|-----------------|--------|
| Claude | Claude Code CLI | Anthropic API key (recommended) or your own login, see [Terms of use](../README.md#terms-of-use) | Agent: files, shell, browser, MCP |
| DeepSeek | [OpenCode](https://opencode.ai) | OpenAI-compatible API, `https://api.deepseek.com/v1` | Agent through OpenCode tools |
| Qwen | OpenCode | Alibaba Cloud Model Studio or Cloud.ru Foundation Models, OpenAI-compatible | Agent through OpenCode tools |
| YandexGPT | OpenCode | Yandex AI Studio, OpenAI-compatible endpoint; the cloud needs an active billing account | Not verified yet |
| GigaChat | OpenCode | Only through an OpenAI-compatible proxy (for example gpt2giga): the GigaChat API itself is not OpenAI-compatible | Not verified yet |

Any other OpenAI-compatible endpoint works the same way. Providers are listed in `config/providers.json` (copy `config/providers.example.json`), the file is re-read on change:

```json
{
  "default": "claude",
  "providers": [
    { "id": "claude", "executor": "claude" },
    {
      "id": "deepseek", "executor": "opencode", "name": "DeepSeek",
      "baseURL": "https://api.deepseek.com/v1", "model": "deepseek-chat",
      "apiKeyEnv": "DEEPSEEK_API_KEY", "keyFile": "secrets/deepseek.env"
    }
  ]
}
```

- **Keys.** `keyFile` is a `.env` file with the variable named in `apiKeyEnv`; relative paths are resolved against `TELECLAUDE_HOME` (default `~/.teleclaude`), so keys stay outside the repo. The key is read at spawn time and goes only into that job's environment. The router's own secrets (bot token, webhook secret, Claude credentials, other providers' keys) are removed from the environment of non-Claude jobs, and the runner keeps no environment on disk after the start.
- **Same memory, same rules.** `VISION.md`, `SOUL.md`, `topic-memory.md` and the checkpoint rules reach OpenCode as an instructions file, next to the project's own `AGENTS.md`. Every reply carries the real provider and model, for example `[deepseek:deepseek-chat]`.
- **Sessions per executor.** `config/topics.json` keeps the Claude session in `sessionId` and other executors in `sessions`, so you can move a topic to DeepSeek and back and both conversations continue. `/reset` starts fresh for all of them.
- **Limits.** A 429 or quota error from any provider is handled like a Claude limit. Director pauses only that provider's topics until the window resets; topics on other providers keep working. TeleClaude never changes the provider by itself; that is always your `/provider` command.
- **Requirements.** `opencode` in `PATH` (`npm i -g opencode-ai`) or `processes.opencodePath` in `config/settings.json`, and `runner.enabled: true`: other executors run only through the runner.
- **MCP.** The servers from `spawn-mcp-config.json` (reminders, `trigger_topic`, browser) are converted into OpenCode's `mcp` config for every job, so cross-topic work and reminders behave the same. OpenCode names the tools `<server>_<tool>` (for example `router-mcp_trigger_topic`).

Session history of OpenCode is kept in `~/.local/share/opencode`; back it up together with `~/.claude/projects`.
