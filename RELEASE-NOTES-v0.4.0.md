# TeleClaude v0.4.0

## RU

В версии 0.4.0 у TeleClaude появился Plugin API v1. Плагины из `config/plugins.json` подключаются при старте, подписываются на события роутера и добавляют свои команды, HTTP-маршруты, фрагменты системного промпта и таймеры. Без файла `config/plugins.json` ядро работает как раньше.

### Главное

- **Plugin API v1.** События `message:received`, `spawn:before`, `spawn:after`, `outgoing:format`, `director:tick`, `director:summary`, `topic:created`, `shutdown`. Описание: [docs/PLUGINS.md](docs/PLUGINS.md), пример: `examples/plugin-hello`.
- **Изоляция.** Каждый вызов хука в try/catch с таймаутом 2 секунды; после 5 ошибок подряд плагин отключается до рестарта, владелец получает одно уведомление. Упавший плагин не останавливает роутер.
- **`/plugins`** показывает загруженные плагины, версии и состояние.
- **`TELEGRAM_API_ROOT`** для локального `telegram-bot-api` или тестового двойника.
- **Провайдеры** описаны в [docs/PROVIDERS.md](docs/PROVIDERS.md), README стал короче.
- **Исправлено:** устаревший lock демона после перезагрузки больше не блокирует запуск.

### Обновление с 0.3.0

`git pull`, `bun install`, перезапуск роутера и runner. Новых обязательных настроек нет.

## EN

TeleClaude 0.4.0 adds Plugin API v1: plugins listed in `config/plugins.json` hook into router events and register commands, HTTP routes, system prompt fragments and timers. Without the file the core behaves as before. See [CHANGELOG.md](CHANGELOG.md) for the full list.

Upgrade from 0.3.0: `git pull`, `bun install`, restart the router and the runner. No new required settings.
