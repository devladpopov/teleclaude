# Провайдеры

Топик работает с одним провайдером. `/provider` показывает текущего и кнопки, `/provider <id>` переключает топик, `/provider default` возвращает к провайдеру по умолчанию. Смена действует со следующего сообщения; идущая задача доработает как начала.

| Провайдер | Исполнитель | Подключение | Статус |
|-----------|-------------|-------------|--------|
| Claude | Claude Code CLI | API-ключ Anthropic (рекомендуется) или ваш собственный вход, см. [Условия провайдеров](../README.ru.md#условия-провайдеров) | Агент: файлы, терминал, браузер, MCP |
| DeepSeek | [OpenCode](https://opencode.ai) | OpenAI-совместимый API, `https://api.deepseek.com/v1` | Агент через инструменты OpenCode |
| Qwen | OpenCode | Alibaba Cloud Model Studio или Cloud.ru Foundation Models, OpenAI-совместимые | Агент через инструменты OpenCode |
| YandexGPT | OpenCode | Yandex AI Studio, OpenAI-совместимый endpoint; в облаке нужен активный платёжный аккаунт | Пока не проверен |
| GigaChat | OpenCode | Только через OpenAI-совместимый прокси (например gpt2giga): сам API GigaChat не OpenAI-совместим | Пока не проверен |

Так же подключается любой другой OpenAI-совместимый endpoint. Провайдеры перечислены в `config/providers.json` (скопируйте `config/providers.example.json`), файл перечитывается при изменении:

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

- **Ключи.** `keyFile` это `.env`-файл с переменной из `apiKeyEnv`; относительные пути считаются от `TELECLAUDE_HOME` (по умолчанию `~/.teleclaude`), поэтому ключи лежат вне репозитория. Ключ читается при запуске и попадает только в окружение этой задачи. Собственные секреты роутера (токен бота, секрет вебхука, учётные данные Claude, ключи других провайдеров) из окружения задач не-Claude удаляются, а runner не хранит окружение на диске после старта.
- **Та же память, те же правила.** `VISION.md`, `SOUL.md`, `topic-memory.md` и правила чекпоинта приходят в OpenCode файлом инструкций рядом с `AGENTS.md` проекта. Каждый ответ помечен реальным провайдером и моделью, например `[deepseek:deepseek-chat]`.
- **Сессии по исполнителям.** `config/topics.json` хранит сессию Claude в `sessionId`, а сессии других исполнителей в `sessions`, поэтому топик можно перевести на DeepSeek и обратно, и оба диалога продолжатся. `/reset` начинает заново для всех.
- **Лимиты.** Ошибка 429 или квоты у любого провайдера обрабатывается как лимит Claude. Director ставит на паузу только топики этого провайдера до сброса окна, топики на других провайдерах продолжают работать. Сам TeleClaude провайдера не меняет, это всегда ваша команда `/provider`.
- **Требования.** `opencode` в `PATH` (`npm i -g opencode-ai`) или `processes.opencodePath` в `config/settings.json`, и `runner.enabled: true`: другие исполнители работают только через runner.
- **MCP.** Серверы из `spawn-mcp-config.json` (напоминания, `trigger_topic`, браузер) для каждой задачи переводятся в конфиг `mcp` OpenCode, поэтому работа между топиками и напоминания ведут себя так же. В OpenCode инструменты называются `<сервер>_<инструмент>` (например `router-mcp_trigger_topic`).

История сессий OpenCode хранится в `~/.local/share/opencode`; бэкапьте её вместе с `~/.claude/projects`.
