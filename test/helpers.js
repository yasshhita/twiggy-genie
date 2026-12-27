// Starts the real app on a free port with a throwaway in-memory database.
process.env.DATABASE_URL = '';
process.env.CHAT_PER_MINUTE = '10000';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const { app } = await import('../src/app.js');
export const { query, closeDb } = await import('../src/db.js');
const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
export const base = `http://localhost:${server.address().port}`;
export async function stop() { server.close(); server.closeAllConnections(); await closeDb(); }

export async function api(path, { token, body, method, cookie } = {}) {
  const res = await fetch(base + path, {
    method: method ?? (body ? 'POST' : 'GET'), body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...(cookie && { Cookie: cookie }) },
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { /* a stream */ }
  return { status: res.status, json, text, headers: res.headers };
}
export const newUser = async (profile = {}) => (await api('/api/eval/token', { body: { diet: 'nonveg', allergens: [], city: 'Bengaluru', ...profile } })).json.token;

// A real MCP client over HTTP, like Claude Desktop or Cursor.
export async function mcpClient(token) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    if (!r.isError) return { ok: true, ...r.structuredContent };
    const text = r.content[0].text;
    let code; try { code = JSON.parse(text).error.code; } catch { code = 'SCHEMA'; }
    return { ok: false, code, text };
  };
  return { client, call };
}
export async function chat(token, message, conversationId) {
  const { text } = await api('/api/chat', { token, body: { message, conversation_id: conversationId } });
  const events = text.split('\n\n').filter(Boolean).map((b) => { const [, event, data] = /^event: (\w+)\ndata: ([\s\S]*)$/.exec(b); return { event, data: JSON.parse(data) }; });
  return { id: events[0].data.conversation_id, events, reply: events.filter((e) => e.event === 'text').map((e) => e.data.delta).join('') };
}
