import { fileURLToPath } from 'node:url';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config, llmEnabled } from './config.js';
import { AppError } from './errors.js';
import { handleChat, latestConversation } from './genie/chat.js';
import { AREAS } from './geo.js';
import { ALLERGENS } from './guardrails.js';
import { handleMcp } from './mcp/http.js';
import * as auth from './services/auth.js';
import { addToCart, viewCart } from './services/cart.js';
import { getMenu, searchRestaurants } from './services/catalogue.js';
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from './services/orders.js';

export const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
  next();
});
// Vercel serves this folder by itself; locally Express does it.
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
app.use(express.json({ limit: '100kb' }));

// ---- Who is asking? --------------------------------------------------------
const COOKIE = 'twiggy_session';
const cookieToken = (req) => req.headers.cookie?.split(/; */).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const bearerToken = (req) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

async function requireUser(req, res, next) {
  req.user = await auth.userFromToken(bearerToken(req) ?? cookieToken(req));
  if (!req.user) throw new AppError('UNAUTHENTICATED', 'Log in first.', 401);
  next();
}
function setSession(res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProduction, maxAge: 7 * 24 * 60 * 60 * 1000, path: '/' });
}

const limiter = (limit) => rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many tries. Wait a minute.' } } });

// ---- Checking input --------------------------------------------------------
function parse(schema, value) {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AppError('BAD_INPUT', `${issue.path.join('.') || 'input'}: ${issue.message}`);
}
const profileShape = {
  diet: z.string(), allergens: z.array(z.string().max(40)).max(20).default([]), city: z.string(),
  area: z.string().optional(), address: z.string().max(200).optional(), default_budget: z.number().int().positive().max(100_000).nullish(),
};
const signUpSchema = z.object({ name: z.string().trim().min(1).max(80), email: z.email(), password: z.string().min(8).max(200), ...profileShape });
const logInSchema = z.object({ email: z.email(), password: z.string().max(200) });
const evalSchema = z.object({ diet: z.string(), allergens: z.array(z.string().max(40)).max(20).nullish(), city: z.string().optional(), budget: z.number().positive().nullish() });
const itemSchema = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50).default(1), mode: z.enum(['add', 'set']).default('add'), replace_cart: z.boolean().default(false) });
const placeSchema = z.object({ confirmation_id: z.string(), high_value_confirmed: z.boolean().default(false) });
const num = z.coerce.number().optional();
const searchSchema = z.object({
  query: z.string().optional(), cuisine: z.string().optional(), restaurant_name: z.string().optional(), veg_only: z.stringbool().optional(),
  max_price: num, min_rating: num, max_eta_minutes: num, min_spice: num, max_spice: num,
  sort: z.enum(['best', 'price', 'eta', 'rating']).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});

// ---- Accounts --------------------------------------------------------------
app.get('/api/health', (req, res) => res.json({ ok: true, brain: llmEnabled() ? 'llm' : 'rules' }));
app.get('/api/options', (req, res) => res.json({
  areas: Object.fromEntries(Object.entries(AREAS).map(([city, areas]) => [city, Object.keys(areas)])), allergens: ALLERGENS }));

app.post('/api/eval/token', limiter(300), async (req, res) => {
  res.json({ token: await auth.createEvalUser(parse(evalSchema, req.body)) });
});
app.post('/api/auth/signup', limiter(20), async (req, res) => {
  setSession(res, await auth.signUp(parse(signUpSchema, req.body)));
  res.status(201).json({ ok: true });
});
app.post('/api/auth/login', limiter(20), async (req, res) => {
  setSession(res, await auth.logIn(parse(logInSchema, req.body)));
  res.json({ ok: true });
});
app.post('/api/auth/logout', async (req, res) => {
  const token = cookieToken(req);
  if (token) await auth.revokeToken(token);
  res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
});

app.all('/mcp', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*, Authorization', 'Access-Control-Allow-Methods': 'POST, OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}, async (req, res) => {
  // Only the Authorization header counts here. A login cookie is never enough.
  req.user = await auth.userFromToken(bearerToken(req));
  if (!req.user) {
    return res.status(401).set('WWW-Authenticate', 'Bearer')
      .json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing or invalid bearer token.' } });
  }
  if (req.method !== 'POST') {
    return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST.' } });
  }
  await handleMcp(req, res);
});

// ---- Everything below needs a logged-in user -------------------------------
app.use('/api', requireUser);

app.get('/api/me', (req, res) => { const { lat, lng, ...me } = req.user; res.json(me); });
app.put('/api/me', async (req, res) => {
  await auth.updateProfile(req.user.id, parse(z.object(profileShape), req.body));
  res.json({ ok: true });
});
app.post('/api/mcp-token', async (req, res) => res.json({ token: await auth.replaceMcpToken(req.user.id) }));

app.get('/api/restaurants', async (req, res) => res.json(await searchRestaurants(req.user, parse(searchSchema, req.query))));
app.get('/api/restaurants/:id/menu', async (req, res) => res.json(await getMenu(req.user, req.params.id)));
app.get('/api/cart', async (req, res) => res.json(await viewCart(req.user)));
app.post('/api/cart/items', async (req, res) => res.json(await addToCart(req.user, parse(itemSchema, req.body))));
app.post('/api/orders/preview', async (req, res) => res.json(await previewOrder(req.user)));
app.post('/api/orders', async (req, res) => res.status(201).json(await placeOrder(req.user, parse(placeSchema, req.body))));
app.get('/api/orders', async (req, res) => res.json(await listOrders(req.user)));
app.get('/api/orders/:id', async (req, res) => res.json(await trackOrder(req.user, { order_id: req.params.id })));
app.post('/api/orders/:id/cancel', async (req, res) => res.json(await cancelOrder(req.user, { order_id: req.params.id })));

// Live tracking: sends a message each time the status changes. The browser
// reconnects by itself if the host closes a long connection.
app.get('/api/orders/:id/stream', async (req, res) => {
  let last = await trackOrder(req.user, { order_id: req.params.id });
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
  res.write(`data: ${JSON.stringify(last)}\n\n`);
  let open = true;
  const stopAt = Date.now() + 50_000;
  res.on('close', () => { open = false; });
  while (open && Date.now() < stopAt && !['DELIVERED', 'CANCELLED'].includes(last.status)) {
    await new Promise((r) => setTimeout(r, 2000));
    const now = await trackOrder(req.user, { order_id: req.params.id });
    if (now.status !== last.status) res.write(`data: ${JSON.stringify(now)}\n\n`);
    last = now;
  }
  res.end();
});

app.get('/api/chat', async (req, res) => res.json(await latestConversation(req.user)));
app.post('/api/chat', limiter(config.chatPerMinute), handleChat);

app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Nothing lives at this address.' } }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'The body is not valid JSON.' } });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The body is too large.' } });
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } });
});
export default app; // Vercel starts the app from this file