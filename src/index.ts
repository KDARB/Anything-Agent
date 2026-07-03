import { loadConfig } from "./config/load.js";
import { AgentContext } from "./context.js";
import { startStdio, startHttp } from "./server/mcp.js";
import { logger } from "./util/logger.js";
import { toAgentError } from "./util/errors.js";

interface CliArgs {
  transport: "stdio" | "http";
  config?: string;
  port: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { transport: "stdio", port: Number(process.env.PORT ?? 8787) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--transport") args.transport = (argv[++i] as "stdio" | "http") ?? "stdio";
    else if (a === "--config") args.config = argv[++i];
    else if (a === "--port") args.port = Number(argv[++i]);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(args.config);
  const ctx = new AgentContext(config);

  const shutdown = async (signal: string) => {
    logger.info("shutting down", { signal });
    await ctx.shutdown().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  if (args.transport === "http") await startHttp(ctx, args.port);
  else await startStdio(ctx);
}

main().catch((e) => {
  const err = toAgentError(e);
  logger.error("fatal", { code: err.code, message: err.message });
  process.exit(1);
});
