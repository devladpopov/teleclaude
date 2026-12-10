# plugin-hello

The smallest useful TeleClaude plugin: a `/hello` command and a counter of finished spawns (through the `spawn:after` event). MIT, like the rest of the repository.

Enable it:

```bash
cp config/plugins.example.json config/plugins.json
# restart the router
```

Then in a topic: `/plugins` shows `hello 1.0.0: loaded`, `/hello Anna` answers `Hello, Anna! Spawns since start: 0, output tokens: 0.` The greeting comes from `options.greeting` in `config/plugins.json`.

Use it as a template for your own plugin. The full contract is in [docs/PLUGINS.md](../../docs/PLUGINS.md).
