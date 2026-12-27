import { query, tx } from '../db.js';
import { AppError } from '../errors.js';
import { etaMinutes } from '../geo.js';
import { dishProblems } from '../guardrails.js';

const MAX_QUANTITY = 50;

// Locking the user's cart row makes two clicks at the same moment wait in line.
export async function lockCart(t, userId) {
  await t.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  await t.query('SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);
}

export async function readCart(db, user) {
  const rows = await db.query(
    `SELECT i.quantity, d.*, r.name AS r_name, r.is_open, r.lat, r.lng, r.city
     FROM cart_items i JOIN dishes d ON d.id = i.dish_id JOIN restaurants r ON r.id = d.restaurant_id
     WHERE i.user_id = $1 ORDER BY i.added_at, d.id`, [user.id]);
  const first = rows[0];
  return {
    restaurant: first ? { id: first.restaurant_id, name: first.r_name, is_open: first.is_open, city: first.city } : null,
    items: rows.map((d) => ({
      dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price, line_total: d.price * d.quantity,
      spice_level: d.spice_level, veg_type: d.veg_type, allergens: d.allergens,
      problems: dishProblems(d, user).map((p) => p.message),
    })),
    total: rows.reduce((sum, d) => sum + d.price * d.quantity, 0),
    eta_minutes: first ? etaMinutes(Math.max(...rows.map((d) => d.prep_minutes)), first, user) : null,
  };
}

export const viewCart = (user) => readCart({ query }, user);

/**
 * mode "add": put this many more in the cart.
 * mode "set": make the quantity exactly this. 0 removes the dish.
 */
export async function addToCart(user, { dish_id, quantity = 1, mode = 'add', replace_cart = false, exclude_allergens = [], diet }) {
  return tx(async (t) => {
    await lockCart(t, user.id);
    const [dish] = await t.query(
      `SELECT d.*, r.name AS r_name, r.is_open, r.city FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1`, [dish_id]);
    if (!dish) throw new AppError('DISH_NOT_FOUND', `There is no dish with id ${dish_id}.`, 404);

    if (mode === 'set' && quantity === 0) {
      await t.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [user.id, dish_id]);
      return readCart(t, user);
    }
    if (quantity < 1) throw new AppError('BAD_QUANTITY', 'quantity must be at least 1. To remove a dish use mode "set" with quantity 0.');

    const problems = dishProblems(dish, user, { exclude_allergens, diet });
    if (problems.length) {
      throw new AppError(problems[0].code === 'ALLERGEN' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
        `Not added. ${problems.map((p) => p.message).join(' ')} This cannot be overridden. Offer a different dish.`, 422);
    }
    if (dish.city !== user.city) throw new AppError('OUT_OF_AREA', `${dish.r_name} is in ${dish.city} and cannot deliver to ${user.city}.`, 422);
    if (!dish.is_open) throw new AppError('RESTAURANT_CLOSED', `${dish.r_name} is closed and cannot take orders.`, 422);

    const items = await t.query(
      'SELECT i.dish_id, i.quantity, d.restaurant_id FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $1', [user.id]);
    if (items.some((i) => i.restaurant_id !== dish.restaurant_id)) {
      if (!replace_cart) {
        throw new AppError('DIFFERENT_RESTAURANT',
          'The cart already has food from another restaurant. Ask the user if they want to empty it, then call again with replace_cart true.', 409);
      }
      await t.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    }
    const already = mode === 'add' ? items.find((i) => i.dish_id === dish_id)?.quantity ?? 0 : 0;
    if (already + quantity > MAX_QUANTITY) throw new AppError('BAD_QUANTITY', `You can order at most ${MAX_QUANTITY} of one dish.`);

    await t.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`, [user.id, dish_id, already + quantity]);
    return readCart(t, user);
  });
}
