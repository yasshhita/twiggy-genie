// One chat turn. The "brain" (AI model or rules) picks dishes and words.
// This file holds the controls the brain cannot get around:
//   1. It adds the user's spoken limits to every tool call.
//   2. It always makes the preview after the cart changes.
//   3. Only this file can place an order, and only after a real "yes".
import { config, llmEnabled } from '../config.js';
import { llmBrain } from './llm.js';
import { rulesBrain } from './rules.js';
import { connectTools } from './tools.js';
import * as said from './understand.js';

const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;

export async function runTurn({ user, state, history, message, emit, brain = llmEnabled() ? 'llm' : 'rules' }) {
  const started = Date.now();
  const mcp = await connectTools(user);
  const metrics = { brain, tool_calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };
  let reply = '';
  const say = (text) => { reply += text; emit('text', { delta: text }); };

  // --- 1. Limits said out loud, read by code -------------------------------
  const allergens = said.saidAllergens(message);
  state.exclude_allergens = [...new Set([...(state.exclude_allergens ?? []), ...allergens])];
  const diet = said.saidDiet(message);
  if (diet && said.dietIsAboutPerson(message)) state.diet = diet;
  const dishDiet = said.mentionsNonVeg(message) ? undefined : diet;
  const edit = said.isEdit(message);
  const maxPrice = said.saidMaxPrice(message);
  if (maxPrice) state.max_total = maxPrice;
  else if (!edit && !said.isYes(message)) state.max_total = null; // a new request starts with no limit
  const limits = {
    exclude_allergens: state.exclude_allergens,
    diet: state.diet ?? dishDiet ?? undefined,
    // "Under 300" then "make it two" is the user's own choice to go over. We warn instead of refusing.
    hard_max: edit && !maxPrice ? null : state.max_total,
  };

  let cartChanged = false;
  let preview = null;

  async function call(name, args = {}) {
    const full = { ...args };
    if (name === 'search_restaurants' || name === 'add_to_cart') {
      full.exclude_allergens = [...new Set([...(args.exclude_allergens ?? []), ...limits.exclude_allergens])];
      if (limits.diet) full.diet = limits.diet;
    }
    if (name === 'search_restaurants' && limits.hard_max) full.max_price = Math.min(args.max_price ?? Infinity, limits.hard_max);
    if (name === 'preview_order' && limits.hard_max) full.max_total = limits.hard_max;

    metrics.tool_calls += 1;
    const id = metrics.tool_calls;
    const t0 = Date.now();
    emit('tool_call', { id, name, args: full });
    const result = await mcp.call(name, full);
    emit('tool_result', { id, name, ok: result.ok, ms: Date.now() - t0, summary: summarise(name, result) });
    if (result.ok && name === 'add_to_cart') { cartChanged = true; preview = null; }
    if (result.ok && (name === 'add_to_cart' || name === 'view_cart')) emit('cart', result.data);
    if (result.ok && name === 'preview_order') preview = result.data;
    if (result.ok && (name === 'track_order' || name === 'cancel_order' || name === 'place_order')) emit('order', result.data);
    return result;
  }

  // What the brain may use. place_order is not on the list, so it cannot order.
  async function brainCall(name, args) {
    if (name === 'place_order') return { ok: false, error: { code: 'NOT_ALLOWED', message: 'Only the user can place the order, by replying yes to the preview.' } };
    if (name === 'cancel_order' && !said.wantsCancelOrder(message)) return { ok: false, error: { code: 'NOT_ALLOWED', message: 'The user did not ask to cancel an order.' } };
    return call(name, args);
  }

  // --- 2. The preview, always the same format ------------------------------
  async function showPreview() {
    if (!preview) {
      const result = await call('preview_order');
      if (!result.ok) {
        if (result.error.code === 'OVER_MAX_TOTAL') say(`\n\nThis comes to more than your ${rupees(limits.hard_max)} limit, so I have not set up the order. Tell me to remove something, or give me a new limit.`);
        else if (result.error.code !== 'CART_EMPTY') say(`\n\n${result.error.message}`);
        return;
      }
    }
    emit('preview', preview);
    const notes = [];
    if (state.max_total && preview.total > state.max_total) notes.push(`This is above the ${rupees(state.max_total)} you mentioned.`);
    if (user.default_budget && preview.total > user.default_budget) notes.push(`This is above your usual budget of ${rupees(user.default_budget)}.`);
    notes.push(...preview.warnings.filter((w) => w.startsWith('Dishes are not labelled')));
    const items = preview.items.map((i) => `${i.quantity} × ${i.name}`).join(', ');
    say(`\n\nYour order: ${items} from ${preview.restaurant.name}. Total ${rupees(preview.total)}, about ${preview.eta_minutes} minutes, to ${preview.address}.${notes.length ? ` ${notes.join(' ')}` : ''} Reply "yes" to place it.`);
    state.pending = { confirmation_id: preview.confirmation_id, total: preview.total, second: preview.requires_second_confirmation, asked_again: false };
  }

  // --- 3. Yes and no --------------------------------------------------------
  async function handleYes() {
    const pending = state.pending;
    if (pending.second && !pending.asked_again) {
      pending.asked_again = true;
      say(`Just checking, because this is a big order: the total is ${rupees(pending.total)}, which is above ${rupees(config.highValueLimit)}. Reply "yes" once more to place it.`);
      return;
    }
    state.pending = null;
    const result = await call('place_order', { confirmation_id: pending.confirmation_id, high_value_confirmed: pending.asked_again });
    if (result.ok) {
      state.last_dish_id = null;
      state.max_total = null;
      emit('cart', { restaurant: null, items: [], total: 0, eta_minutes: null });
      say(`Order placed with ${result.data.restaurant.name}. Total ${rupees(result.data.total)}, about ${result.data.eta_minutes} minutes. I will show each step here.`);
    } else if (['CONFIRMATION_EXPIRED', 'CART_CHANGED'].includes(result.error.code)) {
      say('That preview is out of date, so I did not order. Here is a fresh one.');
      limits.hard_max = null;
      await showPreview();
    } else say(`I could not place the order. ${result.error.message}`);
  }

  try {
    if (state.pending && said.isYes(message)) await handleYes();
    else if (state.pending && said.isNo(message)) {
      state.pending = null;
      say('Okay, I have not placed the order. Your cart is still here if you want to change something.');
    } else if (said.isCheckout(message)) {
      state.pending = null;
      limits.hard_max = null;
      await showPreview();
      if (!preview && !reply) say('Your cart is empty. What would you like to eat?');
    } else {
      state.pending = null; // a later "yes" must never confirm an old preview
      const context = { user, state, history, message, limits, metrics, tools: mcp.list, call: brainCall, say, wantsPreview: false };
      if (metrics.brain === 'llm') {
        try {
          await llmBrain(context);
        } catch (err) {
          console.error('AI model failed:', err.message);
          emit('notice', { message: 'The AI model is not answering, so the backup rules are helping you now.' });
          metrics.brain = 'rules (backup)';
          // If the model already changed the cart, running the rules too could add food twice.
          if (!cartChanged) { if (reply) say('\n\n'); await rulesBrain(context); }
        }
      } else await rulesBrain(context);
      if (cartChanged || context.wantsPreview || preview) await showPreview();
    }
  } finally {
    await mcp.close();
  }
  metrics.latency_ms = Date.now() - started;
  metrics.cost_usd = (metrics.input_tokens * config.llm.priceIn + metrics.output_tokens * config.llm.priceOut) / 1e6;
  return { reply: reply.trim(), metrics };
}

// One readable line for the tool trace on screen.
function summarise(name, { ok, data, error }) {
  if (!ok) return error.message;
  switch (name) {
    case 'search_restaurants': {
      const removed = Object.entries(data.excluded).filter(([, n]) => n).map(([why, n]) => `${n} for ${why}`).join(', ');
      return `${data.total_restaurants} ${data.total_restaurants === 1 ? 'restaurant matches' : 'restaurants match'}${removed ? `. Dishes removed: ${removed}` : ''}`;
    }
    case 'get_menu': return `${data.dishes.length} dishes at ${data.restaurant.name}`;
    case 'add_to_cart': case 'view_cart': return data.items.length ? `${data.items.length} ${data.items.length === 1 ? 'dish' : 'dishes'} in cart, ${rupees(data.total)}` : 'Cart is empty';
    case 'preview_order': return `Total ${rupees(data.total)}, waiting for a yes`;
    default: return `Order is ${data.status}`;
  }
}
