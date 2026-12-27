// Genie talks to Twiggy ONLY through the MCP tools, like any outside assistant.
// We link an MCP client and the MCP server in memory, so there is no extra
// network trip, but it is the same server code and the same 8 tools.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';

export async function connectTools(user) {
  const server = createMcpServer(user);
  const client = new Client({ name: 'genie', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  return {
    list: tools,
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      if (!result.isError) return { ok: true, data: result.structuredContent };
      const text = result.content?.[0]?.text ?? '';
      try { return { ok: false, error: JSON.parse(text).error }; } catch { return { ok: false, error: { code: 'BAD_ARGUMENTS', message: text } }; }
    },
    close: () => client.close(),
  };
}
