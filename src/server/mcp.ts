import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { AgentContext } from "../context.js";
import { registerTools } from "./tools.js";
import { logger } from "../util/logger.js";

export function buildServer(ctx: AgentContext): McpServer {
  const server = new McpServer(
    { name: "anything-agent", version: "0.1.0" },
    {
      instructions:
        "Anything-Agent drives a real browser to accomplish web tasks. Call `capabilities` to discover models/strategies/limits. Use `agent_run` for high-level autonomous goals, or the `browser_*` tools for step-by-step control. Sensitive actions (credential autofill, captcha) require authorized:true.",
    },
  );
  registerTools(server, ctx);
  return server;
}

/** Start the server on the stdio transport (default for MCP clients like Claude Desktop). */
export async function startStdio(ctx: AgentContext): Promise<void> {
  const server = buildServer(ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("anything-agent MCP server started (stdio)");
}

/**
 * Start the server on Streamable HTTP. Each session gets its own transport
 * keyed by the mcp-session-id header. Handy for remote/hosted deployments.
 */
export async function startHttp(ctx: AgentContext, port: number): Promise<void> {
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer(async (req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end("Not found");
      return;
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;

    let transport = sessionId ? transports.get(sessionId) : undefined;
    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          transports.set(id, transport!);
        },
      });
      transport.onclose = () => {
        if (transport!.sessionId) transports.delete(transport!.sessionId);
      };
      const server = buildServer(ctx);
      await server.connect(transport);
    }
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) => httpServer.listen(port, resolve));
  logger.info("anything-agent MCP server started (http)", { port, endpoint: `http://localhost:${port}/mcp` });
}
