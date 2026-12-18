# TeleClaude v0.4.1

## RU

Версия 0.4.1 про надёжность: роутер сам переживает сбои машины, о которых раньше было видно только по тишине в топике, и пишет понятные логи.

### Главное

- **Повтор запуска.** Если автоматический запуск упал из-за машины (кончился диск, runner недоступен или занят), топик получает понятное объяснение, а запуск повторяется через 5 и 30 минут. После этого одно оповещение уходит в `reliability.alertTopicKey` (или в лог). Ошибки модели и сессии не повторяются. Выключается `reliability.spawnRetry: false`.
- **Служебные оповещения** идут напрямую в Bot API, мимо runner, с защитой от повторов 30 минут. Runner сообщает о трёх подряд неудачных отправках.
- **Логи:** ISO-время в начале каждой строки, `[loop-lag]` при зависании event loop больше 2 секунд, `[mem]` раз в 15 минут. Выключается `TELECLAUDE_LOG_SETUP=0`.
- **Контроль диска** (по желанию, `reliability.diskGuard.enabled`): оповещение, когда свободного места меньше `minFreeGb`.
- **Формат исходящих** (по желанию, `outgoingFormat.enabled`): markdown-таблицы превращаются в выровненные блоки кода, ёлочки и фигурные кавычки в прямые. Код, ссылки и пути не трогаются.

### Обновление с 0.4.0

`git pull`, `bun install`, перезапуск роутера и runner. Новых обязательных настроек нет; новые блоки `reliability` и `outgoingFormat` описаны в `config/settings.example.json`.

## EN

TeleClaude 0.4.1 is a reliability release: automatic runs that fail because of the machine are retried with a plain explanation in the topic, service alerts go straight to the Bot API, log lines carry ISO time plus event loop lag and memory lines, and two opt-in features arrive: a disk space guard and outgoing format clean-up (pipe tables to aligned code blocks, curly quotes to straight quotes). See [CHANGELOG.md](CHANGELOG.md) for the full list.

Upgrade from 0.4.0: `git pull`, `bun install`, restart the router and the runner. No new required settings; see `config/settings.example.json` for the new `reliability` and `outgoingFormat` blocks.
