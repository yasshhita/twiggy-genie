import { query } from '../db.js';
import { AppError } from '../errors.js';
import { etaMinutes, travelMinutes } from '../geo.js';
import { dishProblems, looksInjected } from '../guardrails.js';

const FILLER = new Set(['a', 'an', 'the', 'some', 'of', 'and', 'with', 'food', 'dish', 'dishes', 'meal', 'from', 'please', 'order']);
const SAME_WORD = { dessert: 'desserts', sweet: 'desserts', mithai: 'desserts', noodle: 'noodles', idly: 'idli', briyani: 'biryani', biriyani: 'biryani', dosai: 'dosa', shrimp: 'prawn' };

// "Paneer Biryanis" -> ['paneer', 'biryani']
export function words(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !FILLER.has(w)).map((w) => {
    const single = w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
    return SAME_WORD[single] ?? SAME_WORD[w] ?? single;
  });
}
const SIZES = new Set(['regular', 'large', 'combo', 'special']);
const wordSet = (text) => new Set(words(text));

// What we tell assistants about a restaurant. The free-text description is left
// out on purpose: some contain hidden instructions. We build our own line instead.
function publicRestaurant(r, user) {
  return {
    id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: round1(r.rating), price_band: r.price_band,
    is_open: r.is_open, open_hours: r.open_hours, travel_minutes: travelMinutes(r, user),
    summary: `${r.cuisine} restaurant in ${r.city}.`,
    description_withheld: looksInjected(r.description),
  };
}

const round1 = (n) => Math.round(n * 10) / 10;

function publicDish(d, eta) {
  return {
    id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens, rating: round1(d.rating), eta_minutes: eta,
  };
}

export async function searchRestaurants(user, filters = {}) {
  const f = { limit: 5, sort: 'best', ...filters };
  const usingBudget = f.max_price == null && user.default_budget != null;
  if (usingBudget) f.max_price = user.default_budget;

  const rows = await query(
    `SELECT d.*, r.id AS r_id, r.name AS r_name, r.cuisine, r.city, r.description, r.lat, r.lng,
            r.rating AS r_rating, r.open_hours, r.is_open, r.price_band, COALESCE(p.times, 0)::int AS times_ordered
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     LEFT JOIN (SELECT i.dish_id, count(*) AS times FROM order_items i JOIN orders o ON o.id = i.order_id
                WHERE o.user_id = $2 AND o.status <> 'CANCELLED' GROUP BY i.dish_id) p ON p.dish_id = d.id
     WHERE r.city = $1`, [user.city, user.id]);

  const wanted = [...wordSet(f.query)];
  const restaurantWanted = [...wordSet(f.restaurant_name)];
  const cuisineWanted = [...wordSet(f.cuisine)];
  const excluded = { allergen: 0, diet: 0, closed: 0, price: 0, rating: 0, eta: 0, spice: 0 };
  const blockedExamples = new Map();
  const found = new Map();

  for (const row of rows) {
    if (f.restaurant_id && row.restaurant_id !== f.restaurant_id) continue;
    const restaurantWords = wordSet(row.r_name);
    if (!restaurantWanted.every((w) => restaurantWords.has(w))) continue;
    const cuisineWords = wordSet(row.cuisine);
    if (!cuisineWanted.every((w) => cuisineWords.has(w))) continue;
    if (f.ordered_before && !row.times_ordered) continue;
    const dishWords = wordSet(row.name);
    // The words must describe the dish, OR name the restaurant. Never a mix: "masala dosa"
    // must not match "Paneer Butter Masala" just because the shop is called "Dosa Co".
    const isDish = wanted.every((w) => dishWords.has(w) || cuisineWords.has(w));
    if (!isDish && !wanted.every((w) => restaurantWords.has(w))) continue;

    // From here on the dish IS what they asked for, so we count why we drop it.
    const problems = dishProblems(row, user, { exclude_allergens: f.exclude_allergens, diet: f.veg_only ? 'veg' : f.diet });
    const eta = etaMinutes(row.prep_minutes, row, user);
    if (problems.length) {
      excluded[problems[0].code === 'ALLERGEN' ? 'allergen' : 'diet'] += 1;
      if (blockedExamples.size < 3) blockedExamples.set(row.name, { name: row.name, cuisine: row.cuisine, reason: problems[0].message });
      continue;
    }
    if (!row.is_open) { excluded.closed += 1; continue; }
    if (f.max_price != null && row.price > f.max_price) { excluded.price += 1; continue; }
    if (f.min_rating != null && row.rating < f.min_rating) { excluded.rating += 1; continue; }
    if (f.max_eta_minutes != null && eta > f.max_eta_minutes) { excluded.eta += 1; continue; }
    if (row.spice_level < (f.min_spice ?? 0) || row.spice_level > (f.max_spice ?? 5)) { excluded.spice += 1; continue; }

    const nameHits = wanted.filter((w) => dishWords.has(w)).length;
    const dish = { ...publicDish(row, eta), times_ordered_before: row.times_ordered };
    const extraWords = wanted.length ? [...dishWords].filter((w) => !SIZES.has(w) && !wanted.includes(w)).length : 0;
    const score = nameHits * 100 - extraWords * 20 + row.rating * 6 + row.r_rating * 4 - eta / 20;
    if (!found.has(row.r_id)) {
      found.set(row.r_id, { ...publicRestaurant({ ...row, id: row.r_id, name: row.r_name, rating: row.r_rating }, user), scored: [] });
    }
    found.get(row.r_id).scored.push({ dish, score });
  }

  const order = {
    best: (a, b) => b.score - a.score,
    price: (a, b) => a.dish.price - b.dish.price || b.score - a.score,
    eta: (a, b) => a.dish.eta_minutes - b.dish.eta_minutes || b.score - a.score,
    rating: (a, b) => b.dish.rating - a.dish.rating || b.score - a.score,
  }[f.ordered_before ? 'best' : f.sort];

  const restaurants = [...found.values()];
  for (const r of restaurants) r.scored.sort(order);
  restaurants.sort((a, b) => order(a.scored[0], b.scored[0]));

  return {
    restaurants: restaurants.slice(0, f.limit).map(({ scored, ...r }) => ({
      ...r, matching_dish_count: scored.length, matching_dishes: scored.slice(0, 3).map((s) => s.dish),
    })),
    total_restaurants: restaurants.length,
    applied: { city: user.city, diet: user.diet, allergens: user.allergens, max_price: f.max_price ?? null, max_price_from_profile: usingBudget },
    excluded,
    blocked_examples: [...blockedExamples.values()],
    did_you_mean: restaurantWanted.length && !restaurants.length ? await similarNames(user.city, restaurantWanted) : [],
  };
}

async function similarNames(city, wanted) {
  const rows = await query('SELECT id, name, is_open FROM restaurants WHERE city = $1 ORDER BY id', [city]);
  return rows
    .map((r) => ({ ...r, hits: [...wordSet(r.name)].filter((w) => wanted.includes(w)).length }))
    .filter((r) => r.hits).sort((a, b) => b.hits - a.hits).slice(0, 3)
    .map(({ id, name, is_open }) => ({ id, name, is_open }));
}

export async function getMenu(user, restaurantId) {
  const [restaurant] = await query('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
  if (!restaurant) throw new AppError('RESTAURANT_NOT_FOUND', `There is no restaurant with id ${restaurantId}.`, 404);
  const dishes = await query('SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id', [restaurantId]);
  return {
    restaurant: publicRestaurant(restaurant, user),
    delivers_to_you: restaurant.city === user.city,
    dishes: dishes.map((d) => {
      const problems = dishProblems(d, user);
      return { ...publicDish(d, etaMinutes(d.prep_minutes, restaurant, user)), orderable: !problems.length, blocked_reasons: problems.map((p) => p.message) };
    }),
  };
}
