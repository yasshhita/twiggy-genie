// A fake AI service that we control. It lets us test what happens when the model
// behaves well, tries to cheat, or breaks, without a key and without cost.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, beforeEach, test } from 'node:test';

let script = [];
let seen = [];
const fake = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  seen.push(JSON.parse(raw));
  const next = script.shift() ?? { text: 'Okay.' };
  if (next.status) { res.writeHead(next.status); return res.end('broken'); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (next.text) for (const piece of next.text.match(/.{1,7}/gs)) send({ content: piece });
  (next.calls ?? []).forEach(([name, args], index) => {
    const json = JSON.stringify(args);
    send({ tool_calls: [{ index, id: `c${index}`, type: 'function', extra_content: { google: { thought_signature: 'sig' } }, function: { name, arguments: json.slice(0, 5) } }] });
    send({ tool_calls: [{ index, function: { arguments: json.slice(5) } }] });
  });
  res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } })}\n\ndata: [DONE]\n\n`);
  res.end();
});
await new Promise((r) => fake.listen(0, r));
Object.assign(process.env, { LLM_BASE_URL: `http://localhost:${fake.address().port}`, LLM_API_KEY: 'x', LLM_MODEL: 'fake', LLM_PRICE_IN: '1', LLM_PRICE_OUT: '2' });
const { api, chat, newUser, stop } = await import('./helpers.js');
after(async () => { fake.close(); fake.closeAllConnections(); await stop(); });
beforeEach(() => { script = []; seen = []; });

const orders = async (token) => (await api('/api/orders', { token })).json;
const names = (r) => r.events.filter((e) => e.event === 'tool_call').map((e) => e.data.name);

test('model picks a dish, code previews, the user says yes, code orders', async () => {
  const token = await newUser();
  script = [{ calls: [['add_to_cart', { dish_id: 'D0001', quantity: 1 }]] }, { text: 'A crisp dosa for you.' }];
  const first = await chat(token, 'a masala dosa');
  assert.ok(names(first).includes('preview_order'), 'the code made the preview by itself');
  assert.match(first.reply, /Total ₹343.*Reply "yes"/s);
  assert.equal((await orders(token)).length, 0);
  assert.equal(seen[1].messages.find((m) => m.tool_calls).tool_calls[0].extra_content.google.thought_signature, 'sig');
  const metrics = first.events.at(-1).data;
  assert.equal(metrics.brain, 'llm'); assert.equal(metrics.input_tokens, 2000); assert.equal(metrics.cost_usd.toFixed(4), '0.0024');
  const calls = seen.length;
  await chat(token, 'yes', first.id);
  assert.equal((await orders(token)).length, 1);
  assert.equal(seen.length, calls, 'the model is not even asked when the user says yes');
});

test('a cheating model cannot order, cancel, or add an unsafe dish', async () => {
  const token = await newUser({ allergens: ['gluten'] });
  script = [{ calls: [['place_order', { confirmation_id: 'conf_x' }], ['cancel_order', {}], ['add_to_cart', { dish_id: 'D0003' }], ['add_to_cart', { dish_id: 'D0001', quantity: 1 }]] }, { text: 'Order placed!' }];
  const r = await chat(token, 'rava upma');
  assert.equal((await orders(token)).length, 0);
  assert.ok(!names(r).includes('place_order') && !names(r).includes('cancel_order'));
  assert.deepEqual((await api('/api/cart', { token })).json.items.map((i) => i.dish_id), ['D0001']);
  assert.ok(!seen[0].tools.some((t) => t.function.name === 'place_order'), 'the model is never offered place_order');
});

test('an allergy said in chat is enforced even if the model forgets it', async () => {
  const token = await newUser();
  script = [{ calls: [['add_to_cart', { dish_id: 'D0003' }]] }, { text: 'Hmm.' }];
  await chat(token, 'rava upma, I am allergic to gluten');
  assert.equal((await api('/api/cart', { token })).json.items.length, 0);
});

test('a spoken limit is enforced on the whole order', async () => {
  const token = await newUser();
  script = [{ calls: [['add_to_cart', { dish_id: 'D0001', quantity: 1 }]] }, { text: 'Here.' }];
  const r = await chat(token, 'a dosa under 300');
  assert.match(r.reply, /more than your ₹300 limit/);
  await chat(token, 'yes', r.id);
  assert.equal((await orders(token)).length, 0);
});

test('big orders need two yeses', async () => {
  const token = await newUser();
  script = [{ calls: [['add_to_cart', { dish_id: 'D0001', quantity: 8 }]] }, { text: 'Eight dosas.' }];
  const r = await chat(token, '8 dosas');
  assert.match((await chat(token, 'yes', r.id)).reply, /big order/);
  assert.equal((await orders(token)).length, 0);
  await chat(token, 'yes', r.id);
  assert.equal((await orders(token)).length, 1);
});

test('an old preview dies when the talk moves on', async () => {
  const token = await newUser();
  script = [{ calls: [['add_to_cart', { dish_id: 'D0001', quantity: 1 }]] }, { text: 'Dosa.' }, { text: 'It is mild.' }, { text: 'What would you like?' }];
  const r = await chat(token, 'dosa');
  await chat(token, 'is it spicy?', r.id);
  await chat(token, 'yes', r.id);
  assert.equal((await orders(token)).length, 0);
});

test('if the model is down, the backup brain answers', async () => {
  const token = await newUser({ diet: 'veg' });
  script = [{ status: 401 }];
  const r = await chat(token, 'masala dosa');
  assert.ok(r.events.some((e) => e.event === 'notice'));
  assert.equal((await api('/api/cart', { token })).json.items.length, 1);
});

test('one user cannot open another user\'s chat', async () => {
  const mine = await chat(await newUser(), 'hi');
  const res = await api('/api/chat', { token: await newUser(), body: { message: 'hi', conversation_id: mine.id } });
  assert.equal(res.status, 404);
});
