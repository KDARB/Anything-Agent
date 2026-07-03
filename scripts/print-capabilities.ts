/**
 * Prints the agent's capability map (and, with --example-config, a ready-to-use
 * production config). Handy for humans and for LLM coding agents discovering
 * what the system can do before writing against it.
 *
 *   npm run capabilities
 *   npm run capabilities -- --example-config
 */
import { loadConfig, exampleConfig } from "../src/config/load.js";
import { AgentContext } from "../src/context.js";

async function main() {
  if (process.argv.includes("--example-config")) {
    process.stdout.write(JSON.stringify(exampleConfig(), null, 2) + "\n");
    return;
  }
  const ctx = new AgentContext(loadConfig());
  process.stdout.write(JSON.stringify(ctx.capabilities(), null, 2) + "\n");
  await ctx.shutdown();
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n");
  process.exit(1);
});
