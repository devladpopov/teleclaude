/**
 * Example TeleClaude plugin (MIT, part of the TeleClaude repository).
 *
 *  - /hello [name]: answers with a greeting and the number of spawns
 *    finished since the router started;
 *  - spawn:after: counts finished spawns and their tokens.
 *
 * Enable it with config/plugins.json (copy config/plugins.example.json).
 * See docs/PLUGINS.md.
 */
import type { TeleclaudePlugin } from "../../src/plugins";

let spawns = 0;
let outputTokens = 0;

const plugin: TeleclaudePlugin = {
  name: "hello",
  version: "1.0.0",
  apiVersion: 1,

  setup(ctx) {
    const greeting = typeof ctx.options.greeting === "string" ? ctx.options.greeting : "Hello";

    ctx.registerCommand({
      name: "hello",
      description: "Greeting and spawn counter (example plugin)",
      handler: async (c) => {
        const who = c.args || "there";
        await c.reply(`${greeting}, ${who}! Spawns since start: ${spawns}, output tokens: ${outputTokens}.`);
      },
    });

    ctx.on("spawn:after", (res) => {
      spawns++;
      outputTokens += res.usage?.outputTokens ?? 0;
    });

    ctx.log("info", `ready, core ${ctx.coreVersion}`);
  },
};

export default plugin;
