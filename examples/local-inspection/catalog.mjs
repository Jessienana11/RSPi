// Discover the external library through the exact MCP client used by Pi; no inference.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadPiMcp, parseToolResponse } from "./mcp-client.mjs";

const workspaceArg = process.argv[2];
if (!workspaceArg) {
  console.error("Usage: node examples/local-inspection/catalog.mjs <workspace>");
  process.exit(1);
}

const workspace = resolve(workspaceArg);
const config = JSON.parse(await readFile(resolve(workspace, ".rspi/mcp.json"), "utf8"));
const server = config.mcpServers?.["local-inspection"];
if (!server?.command) {
  throw new Error("Missing local-inspection MCP server configuration in .rspi/mcp.json");
}

const { McpClient, StdioTransport } = await loadPiMcp();
const client = new McpClient({ name: "rspi-library-catalog", version: "1", requestTimeoutMs: 150_000 });
try {
  await client.connect(new StdioTransport({ command: server.command, args: server.args ?? [], cwd: workspace }));
  const tools = await client.listTools();
  const response = await client.callTool("rs_algorithm_catalog", {});
  const catalog = parseToolResponse(response);
  if (response.isError) {
    throw new Error(`Catalog request failed: ${JSON.stringify(catalog).slice(0, 600)}`);
  }
  await writeFile(
    resolve(workspace, "catalog.json"),
    JSON.stringify({ transport: "native_pi_mcp_stdio", inference_performed: false, tools, catalog }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ discovered: tools.length, algorithms: Array.isArray(catalog?.tools) ? catalog.tools.length : 0 }));
} finally {
  await client.close().catch(() => {});
}
