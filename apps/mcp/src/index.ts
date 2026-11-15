import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ApiError, createReadClient } from './client';
import { createMcpServer } from './server';
// Read-only MCP stdio server (task 23, R22). Run by an MCP client as a child process. It reads PGG_API_URL and PGG_MCP_TOKEN from its environment, never prints the token, and writes
// nothing to stdout except the protocol itself (diagnostics go to stderr). It has no database, no provider and no write route: it only calls GET /api/v1/read/* on that one origin.
async function main(): Promise<number> {
  let client;
  try {
    client = createReadClient({ baseUrl: process.env.PGG_API_URL, token: process.env.PGG_MCP_TOKEN });
  } catch (err) {
    console.error(err instanceof ApiError ? `purposegovgate-mcp: ${err.message}` : 'purposegovgate-mcp: configuration error');
    return 1;
  }
  await createMcpServer(client).connect(new StdioServerTransport());
  console.error(`purposegovgate-mcp: read-only server ready (${client.origin})`);
  return 0;
}
const code = await main();
if (code !== 0) process.exit(code);
