import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { AppError } from '../errors.js';
import { unlabelledAllergens } from '../guardrails.js';
import { lockCart, readCart } from './cart.js';

const newId = (prefix) => `${prefix}_${randomBytes(12).toString('hex')}`;

// A short code for "exactly this cart, at these prices, to this address".
function fingerprint(cart, user) {
  const lines = cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]).sort();
  return createHash('sha256').update(JSON.stringify([cart.restaurant.id, lines, cart.total, user.address])).digest('hex');
}

// Checked at preview AND again at the moment of ordering.
function assertOrderable(cart) {
  if (!cart.items.length) throw new AppError('CART_EMPTY', 'The cart is empty. Add a dish first.');
  if (!cart.restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed and cannot take orders.`, 422);
  const problems = cart.items.flatMap((i) => i.problems);
  if (problems.length) throw new AppError('UNSAFE_CART', `The cart breaks the profile's rules. ${problems.join(' ')} Remove these dishes first.`, 422);
}

export async function previewOrder(user, { max_total } = {}) {
  const cart = await readCart({ query }, user);
  assertOrderable(cart);
  if (cart.restaurant.city !== user.city) throw new AppError('OUT_OF_AREA', `${cart.restaurant.name} cannot deliver to ${user.city}.`, 422);
  if (max_total != null && cart.total > max_total) {
    throw new AppError('OVER_MAX_TOTAL', `The cart is ₹${cart.total}, above the ₹${max_total} limit for this request. Nothing was confirmed.`, 422);
  }
  const id = newId('conf');
  const expiresAt = new Date(Date.now() + config.confirmationMinutes * 60_000);
  await query('INSERT INTO confirmations (id, user_id, fingerprint, total, expires_at) VALUES ($1,$2,$3,$4,$5)',
    [id, user.id, fingerprint(cart, user), cart.total, expiresAt]);

  const high = cart.total > config.highValueLimit;
  const warnings = [];
  if (high) warnings.push(`The total is above ₹${config.highValueLimit}. Ask the user a second time, then call place_order with high_value_confirmed true.`);
  if (user.default_budget && cart.total > user.default_budget) warnings.push(`The total is above the user's usual budget of ₹${user.default_budget}. Point this out before asking for a yes.`);
  for (const a of unlabelledAllergens(user.allergens)) warnings.push(`Dishes are not labelled for "${a.replace(/_/g, ' ')}". We only checked dish names, so the user should check with the restaurant.`);

  return {
    confirmation_id: id, expires_at: expiresAt.toISOString(),
    restaurant: { id: cart.restaurant.id, name: cart.restaurant.name },
    items: cart.items.map(({ dish_id, name, quantity, unit_price, line_total }) => ({ dish_id, name, quantity, unit_price, line_total })),
    total: cart.total, eta_minutes: cart.eta_minutes, address: user.address,
    requires_second_confirmation: high, warnings,
  };
}

export async function placeOrder(user, { confirmation_id, high_value_confirmed = false }) {
  const orderId = await tx(async (t) => {
    await lockCart(t, user.id);
    const [conf] = await t.query('SELECT * FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE', [confirmation_id, user.id]);
    if (!conf) throw new AppError('CONFIRMATION_INVALID', 'This confirmation id is not valid. Call preview_order first.', 422);
    if (conf.used_at) throw new AppError('CONFIRMATION_USED', `This confirmation id was already used for order ${conf.order_id}.`, 409);
    if (new Date(conf.expires_at) <= new Date()) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation id has expired. Call preview_order again.', 422);

    const cart = await readCart(t, user);
    assertOrderable(cart);
    if (fingerprint(cart, user) !== conf.fingerprint) {
      throw new AppError('CART_CHANGED', 'The cart or address changed after the preview. Call preview_order again.', 409);
    }
    if (cart.total > config.highValueLimit && !high_value_confirmed) {
      throw new AppError('SECOND_CONFIRMATION_REQUIRED',
        `The total is ₹${cart.total}, above ₹${config.highValueLimit}. Ask the user again. Only if they agree, call place_order with high_value_confirmed true.`, 422);
    }

    const id = newId('ord');
    const now = new Date();
    await t.query(`INSERT INTO orders (id, user_id, restaurant_id, status, total, eta_minutes, address, placed_at)
                   VALUES ($1,$2,$3,'PLACED',$4,$5,$6,$7)`, [id, user.id, cart.restaurant.id, cart.total, cart.eta_minutes, user.address, now]);
    for (const i of cart.items) {
      await t.query('INSERT INTO order_items (order_id, dish_id, name, unit_price, quantity) VALUES ($1,$2,$3,$4,$5)',
        [id, i.dish_id, i.name, i.unit_price, i.quantity]);
    }
    await t.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'PLACED', $2)", [id, now]);
    await t.query('UPDATE confirmations SET used_at = $2, order_id = $3 WHERE id = $1', [conf.id, now, id]);
    await t.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return id;
  });
  return trackOrder(user, { order_id: orderId });
}

// ---- The order simulator -------------------------------------------------
// There is no background job. An order's stage depends only on how long ago it
// was placed, so we work it out when someone looks. This also works on
// serverless hosts, where nothing runs between requests.
const STAGES = [['PLACED', 0], ['ACCEPTED', 20], ['PREPARING', 60], ['OUT_FOR_DELIVERY', 120], ['DELIVERED', 240]]; // seconds after placing

export function stagesReached(placedAt, now, speed = config.simSpeed) {
  const start = new Date(placedAt).getTime();
  return STAGES.map(([status, seconds]) => ({ status, at: new Date(start + (seconds * 1000) / speed) })).filter((s) => s.at <= now);
}

async function advance(t, order) {
  if (order.status === 'CANCELLED' || order.status === 'DELIVERED') return order.status;
  const reached = stagesReached(order.placed_at, new Date());
  const status = reached.at(-1)?.status ?? 'PLACED';
  if (status !== order.status) {
    for (const s of reached) {
      await t.query('INSERT INTO order_events (order_id, status, at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [order.id, s.status, s.at]);
    }
    await t.query('UPDATE orders SET status = $2 WHERE id = $1', [order.id, status]);
  }
  return status;
}

async function lockOrder(t, user, orderId) {
  const [order] = orderId
    ? await t.query('SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE', [orderId, user.id])
    : await t.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1 FOR UPDATE', [user.id]);
  if (!order) throw new AppError('ORDER_NOT_FOUND', orderId ? `You have no order with id ${orderId}.` : 'You have no orders yet.', 404);
  order.status = await advance(t, order);
  return order;
}

async function describe(t, order) {
  const items = await t.query('SELECT dish_id, name, quantity, unit_price FROM order_items WHERE order_id = $1 ORDER BY dish_id', [order.id]);
  const events = await t.query('SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY at', [order.id]);
  const [restaurant] = await t.query('SELECT id, name FROM restaurants WHERE id = $1', [order.restaurant_id]);
  return {
    order_id: order.id, status: order.status, restaurant, items, total: order.total, eta_minutes: order.eta_minutes,
    address: order.address, placed_at: new Date(order.placed_at).toISOString(),
    can_cancel: ['PLACED', 'ACCEPTED'].includes(order.status),
    timeline: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
  };
}

export const trackOrder = (user, { order_id } = {}) => tx(async (t) => describe(t, await lockOrder(t, user, order_id)));

export const cancelOrder = (user, { order_id } = {}) => tx(async (t) => {
  const order = await lockOrder(t, user, order_id);
  if (order.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'This order is already cancelled.', 409);
  if (!['PLACED', 'ACCEPTED'].includes(order.status)) {
    throw new AppError('TOO_LATE_TO_CANCEL', `The order is already ${order.status}, so it cannot be cancelled.`, 409);
  }
  await t.query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1", [order.id]);
  await t.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'CANCELLED', $2)", [order.id, new Date()]);
  return describe(t, { ...order, status: 'CANCELLED' });
});

export const listOrders = (user) => query(
  `SELECT o.id AS order_id, r.name AS restaurant, o.total, o.placed_at FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
   WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 10`, [user.id]);
