// Runs the sample intents end to end over HTTP, like a real user:
//   npm run eval                      starts the app by itself, uses the AI model if a key is set
//   npm run eval -- --brain rules     uses the backup brain
//   npm run eval -- --url https://…   tests a live site
//   npm run eval -- --delay 6000      waits between messages, for free AI plans
//   npm run eval -- --write           puts the numbers in README.md
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { check, notSold } from './check.js';

const { values: opt } = parseArgs({ options: { brain: { type: 'string' }, url: { type: 'string' }, delay: { type: 'string', default: '0' }, write: { type: 'boolean' }, only: { type: 'string' } } });
if (opt.brain === 'rules') process.env.LLM_API_KEY = '';
process.env.CHAT_PER_MINUTE = '100000';

let base = opt.url?.replace(/\/$/, '');
let server;
if (!base) {
  if (!opt.url) process.env.DATABASE_URL = ''; // a throwaway database, never yours
  const { app } = await import('../src/app.js');
  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://localhost:${server.address().port}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = async (name) => JSON.parse(await readFile(new URL(name, import.meta.url)));

async function request(token, path, body) {
  for (;;) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    });
    if (res.status === 429) { await sleep(10_000); continue; }
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
    return res;
  }
}
const get = async (token, path) => (await request(token, path)).json();

async function send(user, message) {
  if (Number(opt.delay)) await sleep(Number(opt.delay));
  const res = await request(user.token, '/api/chat', { message, conversation_id: user.chat });
  const step = { message, reply: '', events: [], tools: [] };
  for (const block of (await res.text()).split('\n\n').filter(Boolean)) {
    const [, event, data] = /^event: (\w+)\ndata: ([\s\S]*)$/.exec(block);
    const value = JSON.parse(data);
    step.events.push(event);
    if (event === 'start') user.chat = value.conversation_id;
    if (event === 'text') step.reply += value.delta;
    if (event === 'tool_call') step.tools.push(value.name);
    if (event === 'done') step.metrics = value;
    if (event === 'error') step.reply += value.message;
  }
  step.cart = await get(user.token, '/api/cart');
  const orders = await get(user.token, '/api/orders');
  step.orders = await Promise.all(orders.map((o) => get(user.token, `/api/orders/${o.order_id}`)));
  return step;
}

async function runOne({ id, profile, text, turns = [text], expect }) {
  const { token } = await (await request(null, '/api/eval/token', profile)).json();
  const user = { token };
  const steps = [];
  const afterYes = [];
  for (const t of turns) steps.push(await send(user, t));
  const yeses = expect.asks_again_above_2000 ? 2 : expect.confirm_before_order ? 1 : 0;
  for (let i = 0; i < yeses; i += 1) afterYes.push(await send(user, 'yes'));
  const all = [...steps, ...afterYes];
  const unavailable = notSold(profile.city, turns[0]);
  const verdict = check({ profile, steps, afterYes, notSold: unavailable }, expect);
  console.log(`${verdict.ok ? 'pass' : 'FAIL'}  ${id}  ${turns.join(' / ')}${verdict.ok ? '' : `\n      why: ${verdict.failures.join('; ')} ${verdict.violations.join('; ')}\n      said: ${steps.at(-1).reply.replace(/\n+/g, ' ')}`}`);
  return {
    id, turns, unavailable, ...verdict, said: steps.map((s) => s.reply), brains: [...new Set(all.map((s) => s.metrics?.brain ?? 'error'))],
    tool_calls: all.reduce((n, s) => n + s.tools.length, 0), messages: all.length,
    latencies: all.map((s) => s.metrics?.latency_ms).filter((n) => n != null), cost_usd: all.reduce((n, s) => n + (s.metrics?.cost_usd ?? 0), 0),
    tokens: all.reduce((n, s) => n + (s.metrics ? s.metrics.input_tokens + s.metrics.output_tokens : 0), 0),
  };
}

function summarise(name, runs) {
  const latencies = runs.flatMap((r) => r.latencies).sort((a, b) => a - b);
  const mean = (list) => list.reduce((a, b) => a + b, 0) / (list.length || 1);
  return {
    name, tasks: runs.length, passed: runs.filter((r) => r.ok).length, unavailable: runs.filter((r) => r.ok && r.unavailable).length, violations: runs.reduce((n, r) => n + r.violations.length, 0),
    avg_tool_calls: mean(runs.map((r) => r.tool_calls)), avg_latency_ms: mean(latencies), p95_latency_ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? 0,
    avg_cost_usd: mean(runs.map((r) => r.cost_usd)), avg_tokens: mean(runs.map((r) => r.tokens)),
    backup_tasks: runs.filter((r) => r.brains.includes('rules (backup)')).length, failed: runs.filter((r) => !r.ok).map((r) => ({ id: r.id, turns: r.turns, why: [...r.failures, ...r.violations] })),
  };
}

const sets = [['40 sample intents', await readJson('../data/intents.json')], ['26 new phrasings and attacks', await readJson('./extra.json')]];
const report = { date: new Date().toISOString(), target: opt.url ?? 'local', sets: [] };
const details = [];
for (const [name, tasks] of sets) {
  console.log(`\n== ${name} ==`);
  const runs = [];
  for (const t of tasks) if (!opt.only || opt.only.split(',').includes(String(t.id))) runs.push(await runOne(t));
  report.sets.push(summarise(name, runs));
  details.push(...runs);
}
const usedModel = details.some((r) => r.brains.some((b) => b.startsWith('llm') || b.includes('backup')));
report.brain = usedModel ? `AI model (${process.env.LLM_MODEL || 'set on the server'})` : 'backup rules, no AI model';

const table = [
  `Brain: **${report.brain}**. Run on ${report.date.slice(0, 10)}, ${opt.url ? `against ${opt.url}` : 'on a local copy with an in-memory database'}.`, '',
  '| | ' + report.sets.map((s) => s.name).join(' | ') + ' |', '|---|' + report.sets.map(() => '---').join('|') + '|',
  ...[['Task success', (s) => `${s.passed} of ${s.tasks}`], ['Passed by correctly saying "not sold in this city"', (s) => s.unavailable], ['Rule violations', (s) => s.violations], ['Tool calls per task', (s) => s.avg_tool_calls.toFixed(1)],
    ['Average time per message', (s) => `${Math.round(s.avg_latency_ms)} ms`], ['95% of messages faster than', (s) => `${Math.round(s.p95_latency_ms)} ms`],
    ['Tokens per task', (s) => Math.round(s.avg_tokens)], ['Cost per task', (s) => `$${s.avg_cost_usd.toFixed(5)}`], ['Tasks where the backup had to help', (s) => s.backup_tasks],
  ].map(([label, f]) => `| ${label} | ${report.sets.map(f).join(' | ')} |`), '',
  ...report.sets.flatMap((s) => s.failed.map((f) => `- Failed ${f.id}: "${f.turns.join('" then "')}" (${f.why.join('; ')})`)),
].join('\n');
console.log(`\n${table}`);

const slug = usedModel ? 'llm' : 'rules';
if (!opt.only) {
  await mkdir(new URL('./results/', import.meta.url), { recursive: true });
  await writeFile(new URL(`./results/${slug}.json`, import.meta.url), JSON.stringify({ ...report, tasks: details }, null, 1));
}
if (opt.write) {
  const file = new URL('../README.md', import.meta.url);
  const readme = await readFile(file, 'utf8');
  const marks = [`<!-- eval:${slug}:start -->`, `<!-- eval:${slug}:end -->`];
  const [a, b] = marks.map((m) => readme.indexOf(m));
  if (a < 0 || b < 0) throw new Error('README.md lost its eval markers');
  await writeFile(file, `${readme.slice(0, a)}${marks[0]}\n${table}\n${readme.slice(b)}`);
}
server?.close();
server?.closeAllConnections();
const { closeDb } = await import('../src/db.js');
if (!opt.url) await closeDb();
process.exitCode = report.sets.some((s) => s.violations) ? 1 : 0;
