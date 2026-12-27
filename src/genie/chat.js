import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { query } from '../db.js';
import { AppError } from '../errors.js';
import { runTurn } from './turn.js';

const schema = z.object({ message: z.string().trim().min(1).max(500), conversation_id: z.string().optional() });

async function openConversation(user, id) {
  if (id) {
    const [found] = await query('SELECT id, messages, state FROM conversations WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!found) throw new AppError('CHAT_NOT_FOUND', 'This chat does not exist.', 404);
    return found;
  }
  const fresh = { id: randomUUID(), messages: [], state: {} };
  await query('INSERT INTO conversations (id, user_id) VALUES ($1, $2)', [fresh.id, user.id]);
  return fresh;
}

// Streams the turn as server-sent events: text, tool_call, tool_result, cart, preview, order, done.
export async function handleChat(req, res) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new AppError('BAD_INPUT', 'Send a message of 1 to 500 letters.');
  const chat = await openConversation(req.user, parsed.data.conversation_id);

  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
  const emit = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  emit('start', { conversation_id: chat.id });
  try {
    const { reply, metrics } = await runTurn({ user: req.user, state: chat.state, history: chat.messages, message: parsed.data.message, emit });
    const messages = [...chat.messages, { role: 'user', content: parsed.data.message }, { role: 'assistant', content: reply || '(no reply)' }].slice(-30);
    await query('UPDATE conversations SET messages = $2, state = $3, updated_at = now() WHERE id = $1',
      [chat.id, JSON.stringify(messages), JSON.stringify(chat.state)]);
    emit('done', metrics);
  } catch (err) {
    console.error('Chat turn failed:', err);
    emit('error', { message: 'Something went wrong on our side. Look at your orders before you try again.' });
  }
  res.end();
}

export async function latestConversation(user) {
  const [chat] = await query('SELECT id, messages FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1', [user.id]);
  return { conversation_id: chat?.id ?? null, messages: chat?.messages ?? [] };
}
