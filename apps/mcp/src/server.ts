import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ApiError, type ReadClient } from './client';
import { TOOLS } from './tools';
// The MCP server: exactly the six tools of tools.ts, each a read-only GET through the client. Nothing else is registered: no resources, no prompts, no write tool.
export function createMcpServer(client: ReadClient): McpServer {
  const server = new McpServer({ name: 'purposegovgate-read-only', version: '0.1.0' });
  for (const def of TOOLS) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.schema as never,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (async (rawArgs: unknown) => {
        const parsed = def.schema.safeParse(rawArgs ?? {});
        if (!parsed.success) return { isError: true, content: [{ type: 'text' as const, text: 'The input is not valid for this tool.' }] };
        try {
          const data = await client.get(def.path(parsed.data), def.query(parsed.data));
          return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
        } catch (err) {
          const text = err instanceof ApiError ? err.message : 'The tool could not complete.'; // fixed text only: never a raw error
          return { isError: true, content: [{ type: 'text' as const, text }] };
        }
      }) as never,
    );
  }
  return server;
}
