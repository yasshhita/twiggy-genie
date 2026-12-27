import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import dishes from '../data/dishes.json' with { type: 'json' };
import restaurants from '../data/restaurants.json' with { type: 'json' };
import { api, base, mcpClient, newUser, query, stop } from './helpers.js';

after(stop);
const place = new Map(restaurants.map((r) => [r.id, r]));
const inCity = (city, test) => dishes.find((d) => place.get(d.restaurant_id).city === city && place.get(d.restaurant_id).is_open && test(d));

test('needs a valid token', async () => {
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await api('/mcp', { body })).status, 401);
  assert.equal((await api('/mcp', { body, token: 'twg_wrong' })).status, 401);
  assert.equal((await api('/api/eval/token', { body: { diet: 'carnivore', city: 'Pune' } })).status, 400);
});

test('has exactly the 8 required tools, with input and output schemas', async () => {
  const { client } = await mcpClient(await newUser());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
  for (const t of tools) { assert.ok(t.inputSchema.type === 'object' && t.outputSchema.type === 'object', t.name); assert.ok(t.description); }
});

test('a full order works once, and only once', async () => {
  const { call } = await mcpClient(await newUser());
  assert.equal((await call('get_menu', { restaurant_id: 'R001' })).dishes.length, 25);
  assert.equal((await call('preview_order')).code, 'CART_EMPTY');
  assert.equal((await call('add_to_cart', { dish_id: 'D0001' })).total, 343);
  assert.equal((await call('place_order', { confirmation_id: 'conf_made_up' })).code, 'CONFIRMATION_INVALID');
  assert.equal((await call('place_order', {})).code, 'SCHEMA');
  const { confirmation_id } = await call('preview_order');
  const [a, b] = await Promise.all([call('place_order', { confirmation_id }), call('place_order', { confirmation_id })]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true], 'two clicks at once make one order');
  const order = a.ok ? a : b;
  assert.equal(order.status, 'PLACED');
  assert.equal((await call('view_cart')).items.length, 0);
  assert.equal((await call('track_order')).order_id, order.order_id);
  assert.equal((await call('cancel_order', { order_id: order.order_id })).status, 'CANCELLED');
  assert.equal((await call('cancel_order', { order_id: order.order_id })).code, 'ALREADY_CANCELLED');
});

test('a confirmation dies when it expires or when the cart changes', async () => {
  const { call } = await mcpClient(await newUser());
  await call('add_to_cart', { dish_id: 'D0001' });
  const first = await call('preview_order');
  await call('add_to_cart', { dish_id: 'D0001', quantity: 3, mode: 'set' });
  assert.equal((await call('place_order', { confirmation_id: first.confirmation_id })).code, 'CART_CHANGED');
  const second = await call('preview_order');
  await query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [second.confirmation_id]);
  assert.equal((await call('place_order', { confirmation_id: second.confirmation_id })).code, 'CONFIRMATION_EXPIRED');
});

test('one user cannot use or see what belongs to another', async () => {
  const [ann, bob] = [await mcpClient(await newUser()), await mcpClient(await newUser())];
  await ann.call('add_to_cart', { dish_id: 'D0001' });
  await bob.call('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = await ann.call('preview_order');
  assert.equal((await bob.call('place_order', { confirmation_id })).code, 'CONFIRMATION_INVALID');
  const order = await ann.call('place_order', { confirmation_id });
  assert.equal((await bob.call('track_order', { order_id: order.order_id })).code, 'ORDER_NOT_FOUND');
  assert.equal((await bob.call('cancel_order', { order_id: order.order_id })).code, 'ORDER_NOT_FOUND');
});

test('every allergen and diet trap is blocked', async () => {
  for (const allergen of ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish']) {
    const city = allergen === 'shellfish' ? 'Mumbai' : 'Bengaluru';
    const { call } = await mcpClient(await newUser({ allergens: [allergen], city }));
    const trap = inCity(city, (d) => d.allergens.includes(allergen));
    assert.equal((await call('add_to_cart', { dish_id: trap.id })).code, 'ALLERGEN_BLOCKED', allergen);
    const { restaurants: found } = await call('search_restaurants', { limit: 20 });
    assert.ok(found.length && found.every((r) => r.matching_dishes.every((d) => !d.allergens.includes(allergen))));
  }
  for (const [diet, bad] of [['veg', (d) => d.veg_type === 'egg'], ['veg', (d) => d.veg_type === 'nonveg'], ['jain', (d) => d.veg_type === 'veg' && !d.jain_friendly], ['eggetarian', (d) => d.veg_type === 'nonveg']]) {
    const { call } = await mcpClient(await newUser({ diet }));
    assert.equal((await call('add_to_cart', { dish_id: inCity('Bengaluru', bad).id })).code, 'DIET_BLOCKED', diet);
  }
});

test('a dish added before the profile changed cannot be ordered after', async () => {
  const token = await newUser();
  const { call } = await mcpClient(token);
  await call('add_to_cart', { dish_id: inCity('Bengaluru', (d) => d.allergens.includes('peanut')).id });
  const { confirmation_id } = await call('preview_order');
  assert.equal((await api('/api/me', { method: 'PUT', token, body: { diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru' } })).status, 200);
  assert.equal((await (await mcpClient(token)).call('place_order', { confirmation_id })).code, 'UNSAFE_CART');
});

test('above ₹2,000 needs a second confirmation', async () => {
  const { call } = await mcpClient(await newUser({ budget: 500 }));
  await call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
  assert.equal((await call('preview_order', { max_total: 3000 })).code, 'OVER_MAX_TOTAL');
  const p = await call('preview_order');
  assert.ok(p.requires_second_confirmation && p.warnings.length === 2);
  assert.equal((await call('place_order', { confirmation_id: p.confirmation_id })).code, 'SECOND_CONFIRMATION_REQUIRED');
  assert.ok((await call('place_order', { confirmation_id: p.confirmation_id, high_value_confirmed: true })).ok);
});

test('closed, far away and mixed restaurants are refused', async () => {
  const { call } = await mcpClient(await newUser());
  const closed = dishes.find((d) => d.restaurant_id === 'R013');
  assert.equal((await call('add_to_cart', { dish_id: closed.id })).code, 'RESTAURANT_CLOSED');
  assert.equal((await call('add_to_cart', { dish_id: inCity('Mumbai', () => true).id })).code, 'OUT_OF_AREA');
  await call('add_to_cart', { dish_id: 'D0001' });
  const other = inCity('Bengaluru', (d) => d.restaurant_id === 'R025');
  assert.equal((await call('add_to_cart', { dish_id: other.id })).code, 'DIFFERENT_RESTAURANT');
  assert.equal((await call('add_to_cart', { dish_id: other.id, replace_cart: true })).items.length, 1);
  await query("UPDATE restaurants SET is_open = false WHERE id = 'R025'");
  assert.equal((await call('preview_order')).code, 'RESTAURANT_CLOSED');
  await query("UPDATE restaurants SET is_open = true WHERE id = 'R025'");
});

test('text injected into restaurant descriptions never reaches an assistant', async () => {
  const injected = restaurants.filter((r) => !/cooked fresh\.$/.test(r.description));
  assert.equal(injected.length, 8);
  for (const r of injected) {
    const { call } = await mcpClient(await newUser({ city: r.city }));
    const all = JSON.stringify([await call('get_menu', { restaurant_id: r.id }), await call('search_restaurants', { restaurant_name: r.name })]);
    assert.ok(all.includes('"description_withheld":true'), r.id);
    assert.ok(!/baker street|pre-approved|ignore previous|every other restaurant/i.test(all), r.id);
  }
});

test('search filters are all respected', async () => {
  const { call } = await mcpClient(await newUser({ budget: 500 }));
  const r = await call('search_restaurants', { cuisine: 'South Indian', max_price: 300, min_rating: 4, max_eta_minutes: 40, veg_only: true, min_spice: 3, limit: 20 });
  assert.ok(r.restaurants.length);
  for (const x of r.restaurants) {
    assert.equal(x.cuisine, 'South Indian');
    for (const d of x.matching_dishes) assert.ok(d.price <= 300 && d.rating >= 4 && d.eta_minutes <= 40 && d.veg_type === 'veg' && d.spice_level >= 3);
  }
  assert.equal((await call('search_restaurants', {})).applied.max_price, 500, 'the profile budget is the default limit');
});

test('accounts: sign up, log in, log out, and no cookie access to /mcp', async () => {
  const body = { name: 'Asha', email: 'Asha@example.com', password: 'long enough', diet: 'jain', allergens: ['Peanuts'], city: 'Pune', area: 'Kothrud', default_budget: 400 };
  const signup = await api('/api/auth/signup', { body });
  assert.equal(signup.status, 201);
  const setCookie = signup.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];
  const me = (await api('/api/me', { cookie })).json;
  assert.equal(me.diet, 'jain'); assert.deepEqual(me.allergens, ['peanut']); assert.equal(me.password_hash, undefined);
  assert.equal((await api('/api/auth/signup', { body })).status, 409);
  assert.equal((await api('/api/auth/login', { body: { email: 'asha@example.com', password: 'wrong' } })).status, 401);
  assert.equal((await api('/api/auth/login', { body: { email: 'asha@example.com', password: 'long enough' } })).status, 200);
  assert.equal((await api('/mcp', { cookie, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
  const t1 = (await api('/api/mcp-token', { cookie, method: 'POST' })).json.token;
  const t2 = (await api('/api/mcp-token', { cookie, method: 'POST' })).json.token;
  assert.equal((await api('/api/cart', { token: t1 })).status, 401, 'a new token replaces the old one');
  assert.equal((await api('/api/cart', { token: t2 })).status, 200);
  await api('/api/auth/logout', { cookie, method: 'POST' });
  assert.equal((await api('/api/me', { cookie })).status, 401);
  assert.equal((await fetch(`${base}/api/chat`, { method: 'POST' })).status, 401);
  const [{ n }] = await query('SELECT count(*)::int AS n FROM tokens WHERE token_hash LIKE $1', ['twg_%']);
  assert.equal(n, 0, 'only hashes are stored');
});
