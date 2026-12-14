// Discover the external library through the exact MCP client used by Pi; no inference.
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const workspace = resolve(process.argv[2]);
const config = JSON.parse(await readFile(resolve(workspace, '.rspi/mcp.json'), 'utf8'));
const piRoot = await realpath(new URL('../../packages/cli/node_modules/@earendil-works/pi-coding-agent', import.meta.url));
const mcpRoot = await realpath(resolve(piRoot, '../pi-mcp'));
const { McpClient, StdioTransport } = await import(pathToFileURL(resolve(mcpRoot, 'dist/index.js')).href);
const client = new McpClient({ name: 'rspi-library-catalog', version: '1', requestTimeoutMs: 150_000 });
try {
  const server = config.mcpServers['local-inspection'];
  await client.connect(new StdioTransport({ command: server.command, args: server.args, cwd: workspace }));
  const tools = await client.listTools();
  const result = await client.callTool('rs_algorithm_catalog', {});
  if (result.isError) throw new Error('Catalog request failed');
  const catalog = result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text);
  await writeFile(resolve(workspace, 'catalog.json'), JSON.stringify({ transport: 'native_pi_mcp_stdio', inference_performed: false, tools, catalog }, null, 2));
  console.log(JSON.stringify({ discovered: tools.length, algorithms: catalog.tools.length }));
} finally { await client.close(); }
