/**
 * Minimal in-process MCP smoke test: connects an MCP client to the server over
 * an in-memory transport pair, lists tools, and calls `capabilities`. Proves the
 * MCP wiring works without needing an external client.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config/load.js";
import { AgentContext } from "../src/context.js";
import { buildServer } from "../src/server/mcp.js";

async function main() {
  const ctx = new AgentContext(loadConfig());
  const server = buildServer(ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(clientTransport);

  const tools = await client.listTools();
  process.stdout.write(`tools: ${tools.tools.map((t) => t.name).join(", ")}\n`);

  const caps = await client.callTool({ name: "capabilities", arguments: {} });
  const text = (caps.content as { type: string; text: string }[])[0]?.text ?? "";
  process.stdout.write(`capabilities ok: ${text.length} bytes\n`);

  await client.close();
  await ctx.shutdown();
  process.exit(0);
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n");
  process.exit(1);
});
