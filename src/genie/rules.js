// The backup brain: no AI model, just word matching. It keeps Genie useful when
// the model is down or out of free quota, and lets tests run without any key.
import { words } from '../services/catalogue.js';
import * as said from './understand.js';

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5 };
const CUISINES = [['South Indian', /\bsouth indian\b/i], ['North Indian', /\bnorth indian\b/i], ['Chinese', /\b(chinese|indo[ -]chinese)\b/i], ['Street Food', /\b(street food|chaat|snacks?)\b/i],
  ['Healthy', /\b(healthy|light|halka|diet food)\b/i], ['Desserts', /\b(desserts?|sweets?|mithai|meetha)\b/i], ['Seafood', /\b(sea ?food|coastal)\b/i]];
const SPICY = /\b(spicy|teekha|tikha|hot|masaledar|fiery)\b/i;
const MILD = /\b(mild|less spicy|not (too |so |very )?spicy|kam (teekha|tikha|spicy|masala)|bland|light)\b/i;
const MEAL = /\b(breakfast|lunch|dinner|meal|khana|nashta|vegetarian|veg|jain|vegan)\b/i;
const DISH_WORDS = new Set(('dosa idli sambar vada upma rice lemon mysore masala medu rava chettinad chicken manchurian paneer chilli schezwan fried hakka noodles kung pao egg biryani mutton dum '
  + 'hyderabadi pav bhaji pani puri dabeli bhel kathi roll sprout salad tikka khichdi millet grilled bowl quinoa rasmalai custard fruit chikki gulab jamun brownie chocolate jeera chole bhature dal makhani '
  + 'aloo paratha rogan josh butter kadai thali fish fry crab prawn curry').split(' '));
const SKIP = new Set(('i im me my we us you he want need get give send bring order show find have had can could would like love eat eating something anything nice good tasty best great food dish please some '
  + 'for to in at of on with without no not and or the a an is are it its that this from by under below within less than more max minute min mins rs rupee rupees inr about around arrive arrives arriving deliver '
  + 'delivered delivery fast quick quickly today tonight now lunch dinner breakfast meal light spicy hot mild healthy veg vegetarian vegan jain non free allergic allergy avoid peanut tree nut nuts dairy gluten soy '
  + 'shellfish allergen people person friend friends family office team party hungry feel feeling craving mood thing whatever they recommend what do does there any near nearby cheap cheapest budget south north indian '
  + 'chinese street desserts seafood restaurant plate plates portion serving mujhe mera kuch chahiye khana khane ka ki ke ko hai hu hoon ho andar se kam bhai yaar do de dena mangwa mangao mangwao kar karo aur bina teekha tikha '
  + 'meetha mithai halka one two three four five six seven eight nine ten couple ek teen char chaar paanch am so very too really just also add let lets make sweet snack surprise hello hi hey thanks option options suggest list').split(' '));

const line = (d, r) => `${d.name} from ${r.name} (₹${d.price}, about ${d.eta_minutes} min)`;

function quantityIn(text) {
  const t = text.toLowerCase();
  const people = /\bfor (\d{1,2}|[a-z]+)( people| persons?| of us)?\b(?! ?min)/.exec(t);
  const fromPeople = people && (NUMBERS[people[1]] ?? (Number(people[1]) || null));
  if (fromPeople) return fromPeople;
  const cleaned = t.replace(/(₹|rs\.?)\s*\d+/g, ' ').replace(/\b(under|below|within|than|max|upto|up to|in|budget)\s+\d+/g, ' ').replace(/\b\d+\s*(min|rs|rupee|ke andar|se kam|₹)\w*/g, ' ');
  const digit = /(?:^|\s)(\d{1,2})(?=\s+[a-z])/.exec(cleaned) ?? /\b(?:it|to|that|them)\s+(\d{1,2})\b/.exec(cleaned);
  if (digit) return Number(digit[1]);
  if (/\bdo (plate|dosa|biryani|idli)/.test(t)) return 2;
  const word = cleaned.split(/[^a-z]+/).find((w) => NUMBERS[w]);
  return word ? NUMBERS[word] : null;
}

function readRequest(text) {
  // Words we took as an allergy ("no peanuts") are not a wish for peanuts.
  const restaurant = /\bfrom ([a-z][a-z ]*? ?\d{1,3})\b(?! ?min)/i.exec(text)?.[1] ?? null;
  const rest = restaurant ? text.replace(new RegExp(`from ${restaurant}`, 'i'), ' ') : text;
  const avoided = new Set(said.saidAllergens(rest));
  const all = words(rest);
  const dishWords = [...new Set(all.filter((w) => DISH_WORDS.has(w) && !avoided.has(w)))];
  const cuisine = CUISINES.find(([, pattern]) => pattern.test(rest))?.[0] ?? null;
  const unknown = all.filter((w) => !DISH_WORDS.has(w) && !SKIP.has(w) && !/^\d+$/.test(w) && w.length > 2);
  const mild = MILD.test(rest);
  return {
    restaurant, dishWords, unknown,
    cuisine: dishWords.length ? null : cuisine,
    minSpice: SPICY.test(rest) && !mild ? 4 : null, maxSpice: mild ? 2 : null,
    maxMinutes: said.saidMaxMinutes(rest), quantity: quantityIn(rest),
    cheap: /\b(cheap|cheapest|sasta)\b/i.test(rest), fast: /\b(fast|quick|quickly|jaldi)\b/i.test(rest),
    hasHint: Boolean(restaurant || dishWords.length || cuisine || SPICY.test(rest) || mild || MEAL.test(rest) || avoided.size || said.saidMaxPrice(rest) || said.saidMaxMinutes(rest)),
  };
}

const toFilters = (r) => ({
  ...(r.dishWords.length && { query: r.dishWords.join(' ') }), ...(r.cuisine && { cuisine: r.cuisine }), ...(r.restaurant && { restaurant_name: r.restaurant }),
  ...(r.minSpice && { min_spice: r.minSpice }), ...(r.maxSpice && { max_spice: r.maxSpice }), ...(r.maxMinutes && { max_eta_minutes: r.maxMinutes }),
  ...(r.cheap ? { sort: 'price' } : r.fast ? { sort: 'eta' } : {}),
});

export async function rulesBrain(ctx) {
  const { state, call, say, message } = ctx;
  const text = message.trim();
  const low = text.toLowerCase();

  if (/^(hi|hello|hey|namaste|help|hola)\b[^a-z]*(genie|there|ji)?[^a-z]*$/i.test(text)) return say('Hi! Tell me what you feel like eating. For example: "something spicy under ₹300 in 30 minutes".');
  if (/\b(track|status|kahan|kaha)\b|where.{0,12}(order|food)/i.test(text)) return showOrder(ctx, 'track_order');
  if (said.wantsCancelOrder(text)) return showOrder(ctx, 'cancel_order');

  const cart = (await call('view_cart')).data;
  const inCart = cart.items.length > 0;
  const askedReplace = state.replace;
  state.replace = null;

  if (askedReplace && said.isYes(text)) {
    const r = await call('add_to_cart', { ...askedReplace, replace_cart: true });
    if (!r.ok) return say(r.error.message);
    state.last_dish_id = askedReplace.dish_id;
    return say('Done, I emptied the old cart and added the new dish.');
  }
  if (askedReplace && said.isNo(text)) { ctx.wantsPreview = true; return say('Okay, I kept your cart as it was.'); }

  if (/\b(show|view|see|what'?s in|whats in|check)\b.*\b(cart|basket)\b/.test(low)) {
    if (!inCart) return say('Your cart is empty. What would you like to eat?');
    return say(`Your cart from ${cart.restaurant.name}: ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}. Total ₹${cart.total}.`);
  }
  if (/\b(clear|empty)\b.*\b(cart|basket)\b|\bstart over\b/.test(low)) {
    for (const i of cart.items) await call('add_to_cart', { dish_id: i.dish_id, quantity: 0, mode: 'set' });
    state.last_dish_id = null;
    return say('Your cart is empty now. What would you like instead?');
  }
  if (said.isYes(text)) {
    if (!inCart) return say('There is nothing in your cart yet. What would you like to eat?');
    ctx.wantsPreview = true;
    return say('Here is your order.');
  }

  // "the second one" after we listed options
  const picked = pickOption(low, state.options);
  if (picked) { state.options = null; return add(ctx, picked, quantityFromPick(low), inCart); }

  if (/\b(usual|same as last|last time|phir se)\b/.test(low)) {
    const r = await call('search_restaurants', { ordered_before: true, limit: 3 });
    const top = r.data?.restaurants[0];
    if (!top) return say('I do not know your usual yet, because you have no past orders that I can repeat now. What would you like today?');
    return add(ctx, { ...top.matching_dishes[0], restaurant: top.name }, 1, inCart, 'Your usual: ');
  }

  // ---- Changing the cart -------------------------------------------------
  const swap = /\b(?:swap|replace|change)\s+(?:the |my )?(.+?)\s+(?:for|with|to)\s+(.+)$/i.exec(text) ?? /\b()(?:something|anything)\s+((?:less|more|not so)\s+spicy|cheaper|milder|faster)\b/i.exec(text);
  if (swap) return swapDish(ctx, cart, swap[1], swap[2]);

  const remove = /\b(?:remove|delete|drop|take out|hata do)\s+(?:the |my )?(.+)$/i.exec(text);
  if (remove) {
    const item = findInCart(cart, remove[1], state);
    if (!item) return say(inCart ? 'I could not find that dish in your cart. Which one should I remove?' : 'Your cart is already empty.');
    await call('add_to_cart', { dish_id: item.dish_id, quantity: 0, mode: 'set' });
    return say(`Removed ${item.name}.`);
  }

  const refersBack = /\b(it|that|them|those|these|isko|usko)\b/.test(low);
  const isQuantityEdit = /\b(make|change)\b.*\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|double)\b/.test(low) || /\b(double (it|that)|one more|another one|ek aur)\b/.test(low);
  if (isQuantityEdit) {
    if (!inCart) return say('Your cart is empty, so I am not sure what to change. Which dish would you like?');
    const request = readRequest(text);
    const named = request.dishWords.length ? findInCart(cart, request.dishWords.join(' '), {}) : null;
    if (named || refersBack || !request.dishWords.length) {
      const item = named ?? findInCart(cart, '', state);
      if (!item) return say(`Which dish do you mean: ${cart.items.map((i) => i.name).join(' or ')}?`);
      const quantity = /one more|another one|ek aur/.test(low) ? item.quantity + 1 : /double/.test(low) ? item.quantity * 2 : quantityIn(text);
      if (!quantity) return say('How many would you like?');
      const r = await call('add_to_cart', { dish_id: item.dish_id, quantity, mode: 'set' });
      state.last_dish_id = item.dish_id;
      return say(r.ok ? `Now ${quantity} × ${item.name}.` : r.error.message);
    }
  }

  // ---- A new request ------------------------------------------------------
  const parts = text.split(/\s*(?:,|&|\+|\band\b|\bplus\b|\baur\b|\bwith\b)\s*/i).map(readRequest).filter((p) => p.dishWords.length);
  if (parts.length > 1) return addSeveral(ctx, parts, cart);
  return newRequest(ctx, readRequest(text), cart);
}

async function showOrder({ call, say }, tool) {
  const r = await call(tool);
  if (!r.ok) return say(r.error.message);
  const o = r.data;
  const status = { PLACED: 'placed and waiting for the restaurant', ACCEPTED: 'accepted by the restaurant', PREPARING: 'being cooked', OUT_FOR_DELIVERY: 'on the way to you', DELIVERED: 'delivered', CANCELLED: 'cancelled' }[o.status];
  return say(`Your order from ${o.restaurant.name} is ${status}.`);
}

async function newRequest(ctx, req, cart) {
  const { call, say, state, message, limits } = ctx;
  const inCart = cart.items.length > 0;
  if (!req.hasHint && !req.unknown.length) return say('I can find that for you. What are you in the mood for: a dish, a cuisine, or something spicy or mild?');

  // A word we do not know, such as "pizza", is searched as it is.
  if (!req.dishWords.length && !req.cuisine && !req.restaurant && req.unknown.length && !req.minSpice && !req.maxSpice) req = { ...req, dishWords: req.unknown.slice(0, 2) };

  const alsoAdd = inCart && /\b(also|add|too|aur)\b/i.test(message);
  const filters = { ...toFilters(req), ...(alsoAdd && !req.restaurant && { restaurant_id: cart.restaurant.id }) };
  let result = (await call('search_restaurants', filters)).data;
  let note = '';
  if (!result.restaurants.length && result.excluded.spice && req.minSpice) {
    result = (await call('search_restaurants', { ...filters, min_spice: 3 })).data;
    note = 'Nothing very hot fits, so this one is medium spicy. ';
  }
  if (!result.restaurants.length) return explainAndSuggest(ctx, req, result, filters);

  if (/\b(show|suggest|options?|list|what (do|are|is)|which|recommend me|kya hai)\b/i.test(message)) return listOptions(ctx, result, 'Here are some that fit: ');
  const top = result.restaurants[0];
  const dish = top.matching_dishes[0];
  if (limits.hard_max && dish.price * (req.quantity ?? 1) > limits.hard_max) {
    return listOptions(ctx, result, `${req.quantity} of these would go over ₹${limits.hard_max}. Single plates that fit: `);
  }
  state.options = null;
  return add(ctx, { ...dish, restaurant: top.name }, req.quantity ?? 1, inCart, note);
}

async function add({ call, say, state }, dish, quantity, inCart, lead = '') {
  const args = { dish_id: dish.id, quantity };
  const r = await call('add_to_cart', args);
  if (r.ok) {
    state.last_dish_id = dish.id;
    return say(`${lead}I added ${quantity} × ${dish.name} from ${dish.restaurant}, rated ${dish.rating}.`);
  }
  if (r.error.code === 'DIFFERENT_RESTAURANT') {
    state.replace = args;
    return say(`I found ${dish.name} at ${dish.restaurant}, but your cart has food from another restaurant. Should I empty the cart and start with this one?`);
  }
  return say(r.error.message);
}

async function addSeveral(ctx, parts, cart) {
  const { call, say, state } = ctx;
  // Every dish must come from one restaurant, so look for one that has them all.
  const results = [];
  for (const p of parts) results.push((await call('search_restaurants', { ...toFilters(p), limit: 20 })).data);
  const home = results[0].restaurants.find((r) => results.every((x) => x.restaurants.some((y) => y.id === r.id)));
  if (!home) {
    const blocked = results.flatMap((r) => r.blocked_examples)[0];
    return say(`I could not find one restaurant with all of these${blocked ? ` (${blocked.reason})` : ''}. Which dish matters most?`);
  }
  if (cart.items.length && cart.restaurant.id !== home.id) return say(`${home.name} has all of these, but your cart has food from ${cart.restaurant.name}. Say "clear my cart" first if you want to switch.`);
  const added = [];
  for (const [i, p] of parts.entries()) {
    const dish = results[i].restaurants.find((r) => r.id === home.id).matching_dishes[0];
    const r = await call('add_to_cart', { dish_id: dish.id, quantity: p.quantity ?? 1 });
    if (r.ok) { added.push(`${p.quantity ?? 1} × ${dish.name}`); state.last_dish_id = dish.id; }
  }
  return say(`I added ${added.join(' and ')} from ${home.name}.`);
}

function listOptions({ state, say }, result, lead) {
  const seen = new Set();
  const options = result.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ ...d, restaurant: r.name })))
    .filter((d) => { const base = d.name.replace(/ \((Regular|Large|Combo|Special)\)$/, ''); return !seen.has(base) && seen.add(base); }).slice(0, 3);
  state.options = options;
  return say(`${lead}${options.map((d, i) => `${i + 1}. ${line(d, { name: d.restaurant })}`).join('; ')}. Which one should I add?`);
}

async function explainAndSuggest(ctx, req, result, filters) {
  const { call, say, user } = ctx;
  const wanted = req.restaurant ?? (req.dishWords.length ? req.dishWords.join(' ') : req.cuisine?.toLowerCase() ?? 'that');
  if (req.restaurant && result.did_you_mean.length && !result.excluded.closed) {
    return say(`There is no "${req.restaurant}" in ${user.city}. Did you mean ${result.did_you_mean.map((r) => `${r.name}${r.is_open ? '' : ' (closed)'}`).join(', ')}?`);
  }
  const ex = result.excluded;
  let why = `No restaurant in ${user.city} sells ${wanted}.`;
  if (req.restaurant && ex.closed) why = `${req.restaurant} is closed now, so it cannot take orders.`;
  else if (ex.allergen) why = `I cannot add ${wanted}. ${result.blocked_examples[0].reason} You need to avoid that.`;
  else if (ex.diet) why = `I cannot add ${wanted}. ${result.blocked_examples[0].reason}`;
  else if (ex.closed && !ex.price && !ex.eta) why = `The restaurants with ${wanted} are closed now.`;
  else if (ex.price || ex.eta) why = `Nothing matches ${wanted === 'that' ? 'all of that' : wanted} within your ${ex.price ? 'price' : 'time'} limit.`;

  // Look for something close: a shorter dish name, then the same cuisine, then anything.
  const base = { ...filters };
  delete base.query; delete base.cuisine; delete base.restaurant_name; delete base.restaurant_id;
  const tries = [];
  for (let i = 1; i < req.dishWords.length; i += 1) tries.push({ ...base, query: req.dishWords.slice(i).join(' ') });
  const cuisine = result.blocked_examples[0]?.cuisine;
  if (cuisine) tries.push({ ...base, cuisine });
  tries.push(base);
  if (Object.keys(base).length) tries.push({});
  for (const t of tries) {
    const r = (await call('search_restaurants', t)).data;
    if (r.restaurants.length) return listOptions(ctx, r, `${why} You could try: `);
  }
  return say(`${why} Try a different dish or a higher limit.`);
}

function findInCart(cart, phrase, state) {
  const wanted = words(phrase).filter((w) => DISH_WORDS.has(w));
  if (wanted.length) return cart.items.find((i) => { const n = new Set(words(i.name)); return wanted.every((w) => n.has(w)); }) ?? null;
  return cart.items.find((i) => i.dish_id === state.last_dish_id) ?? (cart.items.length === 1 ? cart.items[0] : null);
}

async function swapDish(ctx, cart, oldPhrase, wish) {
  const { call, say, state } = ctx;
  if (!cart.items.length) return say('Your cart is empty, so there is nothing to swap. What would you like to eat?');
  const old = findInCart(cart, oldPhrase, state);
  if (!old) return say(`Which dish should I swap: ${cart.items.map((i) => i.name).join(' or ')}?`);
  const req = readRequest(wish);
  const filters = { restaurant_id: cart.restaurant.id, ...toFilters({ ...req, minSpice: null, maxSpice: null, restaurant: null }) };
  if (/less|mild|not so/i.test(wish)) filters.max_spice = Math.max(0, old.spice_level - 1);
  else if (/spic|teekha/i.test(wish)) filters.min_spice = Math.min(5, old.spice_level + 1);
  if (/cheap/i.test(wish)) { filters.max_price = Math.max(1, old.unit_price - 1); }
  if (/fast/i.test(wish)) filters.sort = 'eta';
  const result = (await call('search_restaurants', filters)).data;
  const dish = result.restaurants[0]?.matching_dishes.find((d) => d.id !== old.dish_id);
  if (!dish) return say(`${cart.restaurant.name} has nothing like that which is safe for you, so I kept the ${old.name}.${result.blocked_examples[0] ? ` ${result.blocked_examples[0].reason}` : ''}`);
  const added = await call('add_to_cart', { dish_id: dish.id, quantity: old.quantity });
  if (!added.ok) return say(added.error.message);
  await call('add_to_cart', { dish_id: old.dish_id, quantity: 0, mode: 'set' });
  state.last_dish_id = dish.id;
  return say(`Swapped ${old.name} for ${dish.name}, spice level ${dish.spice_level} of 5.`);
}

function pickOption(low, options) {
  if (!options?.length) return null;
  const order = [/\b(first|1st|pehla)\b/, /\b(second|2nd|doosra|dusra)\b/, /\b(third|3rd|teesra)\b/];
  let i = order.findIndex((p) => p.test(low));
  if (i < 0) i = Number(/^(?:option |number |no\.? ?)?([1-3])\W*$/.exec(low)?.[1] ?? 0) - 1;
  if (i < 0) i = options.length === 1 && said.isYes(low) ? 0 : options.findIndex((o) => { const w = words(low).filter((x) => DISH_WORDS.has(x)); const n = new Set(words(o.name)); return w.length && w.every((x) => n.has(x)); });
  return options[i] ?? null;
}
const quantityFromPick = (low) => (/^(option |number )?\d\W*$/.test(low) ? 1 : quantityIn(low.replace(/\b(one|first|second|third)\b/g, '')) ?? 1);
export const _test = { readRequest, quantityIn };
