const $ = (id) => document.getElementById(id);
const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;

// Builds an element. Text always goes in as text, never as HTML, so a
// restaurant name can never run code on the page.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function api(path, { method, body } = {}) {
  const res = await fetch(path, { method: method ?? (body ? 'POST' : 'GET'), body: body && JSON.stringify(body), headers: body ? { 'Content-Type': 'application/json' } : {} });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error?.message ?? 'Something went wrong.'), { status: res.status });
  return data;
}

let options;
let me;
let chatId = null;
let busy = false;

// ---- Food rules form (used at sign-up and in the profile) ------------------
const DIETS = [['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Vegetarian plus egg'], ['nonveg', 'Everything']];

function profileFields(box, profile = {}) {
  const pre = box.id;
  const pick = (name, label, values, chosen) => el('div', {}, el('label', { htmlFor: `${pre}-${name}`, textContent: label }),
    el('select', { id: `${pre}-${name}`, name }, ...values.map(([value, text]) => el('option', { value, textContent: text, selected: value === chosen }))));
  const area = pick('area', 'Area', []);
  const city = pick('city', 'City', Object.keys(options.areas).map((c) => [c, c]), profile.city);
  const fillAreas = () => area.querySelector('select').replaceChildren(...options.areas[city.querySelector('select').value].map((a) => el('option', { value: a, textContent: a, selected: profile.address?.includes(a) })));
  city.addEventListener('change', fillAreas);
  fillAreas();
  // The saved address looks like "street, area, city". Show only the street part.
  const street = profile.address?.split(', ').slice(0, -2).join(', ') ?? '';
  box.className += ' fields';
  box.replaceChildren(
    pick('diet', 'What you eat', DIETS, profile.diet),
    el('fieldset', {}, el('legend', { textContent: 'Allergies' }), el('div', { className: 'checks' },
      ...options.allergens.map((a) => el('label', {}, el('input', { type: 'checkbox', name: 'allergens', value: a, checked: profile.allergens?.includes(a) ?? false }), ` ${a.replace('_', ' ')}`)))),
    city, area,
    el('div', {}, el('label', { htmlFor: `${pre}-address`, textContent: 'House and street' }), el('input', { id: `${pre}-address`, name: 'address', maxLength: 200, value: street, autocomplete: 'street-address' })),
    el('div', {}, el('label', { htmlFor: `${pre}-budget`, textContent: 'Usual budget in rupees (optional)' }), el('input', { id: `${pre}-budget`, name: 'default_budget', type: 'number', min: 1, value: profile.default_budget ?? '' })),
  );
}
function readProfile(form) {
  const data = new FormData(form);
  return { diet: data.get('diet'), allergens: data.getAll('allergens'), city: data.get('city'), area: data.get('area'), address: data.get('address') || undefined, default_budget: Number(data.get('default_budget')) || null };
}

// ---- Log in and sign up ----------------------------------------------------
$('authSwitch').onclick = () => {
  const signingUp = $('authForm').classList.toggle('signing-up');
  $('authTitle').textContent = $('authSubmit').textContent = signingUp ? 'Create account' : 'Log in';
  $('authSwitch').textContent = signingUp ? 'Have an account? Log in' : 'New here? Create an account';
  $('password').autocomplete = signingUp ? 'new-password' : 'current-password';
  $('authError').textContent = '';
};
$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const signingUp = form.classList.contains('signing-up');
  const login = { email: form.email.value.trim(), password: form.password.value };
  $('authSubmit').disabled = true;
  $('authError').textContent = '';
  try {
    await api(signingUp ? '/api/auth/signup' : '/api/auth/login', { body: signingUp ? { ...login, name: form.elements.name.value, ...readProfile(form) } : login });
    await start();
  } catch (err) { $('authError').textContent = err.message; }
  $('authSubmit').disabled = false;
};
$('logout').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }); location.reload(); };

// ---- Dialogs ---------------------------------------------------------------
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('openProfile').onclick = () => { profileFields($('editProfile'), me); $('profileError').textContent = ''; $('profileDialog').showModal(); };
$('profileForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/me', { method: 'PUT', body: readProfile(e.target) });
    await loadMe();
    drawCart(await api('/api/cart'));
    $('profileDialog').close();
  } catch (err) { $('profileError').textContent = err.message; }
};
$('openConnect').onclick = () => { $('mcpUrl').textContent = `${location.origin}/mcp`; $('mcpToken').textContent = 'Not made yet'; $('connectDialog').showModal(); };
$('makeToken').onclick = async () => { $('mcpToken').textContent = (await api('/api/mcp-token', { method: 'POST' })).token; };

// ---- The cart ticket -------------------------------------------------------
let shown = new Set();
function drawCart(cart) {
  const box = $('ticket');
  if (!cart.items.length) {
    shown = new Set();
    return box.replaceChildren(el('h2', { textContent: 'Your cart' }), el('p', { textContent: 'Nothing here yet. Ask Genie for a dish.' }));
  }
  const setQuantity = async (item, quantity) => {
    if (busy) return;
    drawCart(await api('/api/cart/items', { body: { dish_id: item.dish_id, quantity, mode: 'set' } }));
  };
  const lines = cart.items.map((i) => {
    const line = el('li', { className: shown.has(i.dish_id) ? '' : 'fresh' },
      el('strong', { textContent: i.name }), el('span', { textContent: rupees(i.line_total) }),
      el('span', { className: 'qty' },
        el('button', { textContent: '−', ariaLabel: `One less ${i.name}`, onclick: () => setQuantity(i, i.quantity - 1) }), el('span', { textContent: i.quantity }),
        el('button', { textContent: '+', ariaLabel: `One more ${i.name}`, onclick: () => setQuantity(i, i.quantity + 1) })),
      el('span', { className: 'heat', textContent: `Spice ${i.spice_level} of 5` }));
    if (i.problems.length) line.append(el('span', { className: 'error', textContent: `Remove this: ${i.problems.join(' ')}` }));
    return line;
  });
  shown = new Set(cart.items.map((i) => i.dish_id));
  box.replaceChildren(el('h2', { textContent: cart.restaurant.name }), el('ul', {}, ...lines),
    el('p', { className: 'sum' }, el('span', { textContent: 'Total' }), el('span', { textContent: rupees(cart.total) })),
    el('p', { textContent: `Reaches you in about ${cart.eta_minutes} minutes` }),
    el('button', { className: 'primary', textContent: 'Review order', onclick: () => send('checkout', 'Review my order') }));
}

// ---- Live order tracking ---------------------------------------------------
const STEPS = [['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Cooking'], ['OUT_FOR_DELIVERY', 'On the way'], ['DELIVERED', 'Delivered']];
const tracked = new Map();
function drawOrder(order) {
  let card = tracked.get(order.order_id);
  if (!card) {
    card = el('div', { className: 'track' });
    tracked.set(order.order_id, card);
    if (!['DELIVERED', 'CANCELLED'].includes(order.status)) {
      const live = new EventSource(`/api/orders/${order.order_id}/stream`);
      live.onmessage = (e) => { const o = JSON.parse(e.data); drawOrder(o); if (['DELIVERED', 'CANCELLED'].includes(o.status)) live.close(); };
    }
  }
  const now = STEPS.findIndex(([s]) => s === order.status);
  card.replaceChildren(el('strong', { textContent: `Order from ${order.restaurant.name}, ${rupees(order.total)}` }), order.status === 'CANCELLED' ? el('p', { textContent: 'Cancelled' })
    : el('ol', {}, ...STEPS.map(([, label], i) => el('li', { textContent: label, className: i === now ? 'now' : i < now ? 'done' : '' }))));
  if (!card.isConnected) $('log').append(card);
}

// ---- Chat ------------------------------------------------------------------
const TOOL_NAMES = { search_restaurants: 'Searched restaurants', get_menu: 'Read a menu', add_to_cart: 'Changed the cart', view_cart: 'Looked at the cart', preview_order: 'Made a preview', place_order: 'Placed the order', track_order: 'Checked the order', cancel_order: 'Cancelled the order' };
const scrollDown = () => { $('log').scrollTop = $('log').scrollHeight; };

async function send(message, label = message) {
  if (busy || !message.trim()) return;
  busy = true;
  $('send').disabled = true;
  $('ideas').replaceChildren();
  document.querySelectorAll('.ask').forEach((n) => n.remove()); // old yes buttons must not linger
  const steps = el('ol');
  const count = el('summary');
  const trace = el('details', { className: 'trace', hidden: true }, count, steps);
  const answer = el('div', { className: 'genie waiting' });
  $('log').append(el('div', { className: 'me', textContent: label }), trace, answer);
  scrollDown();
  let text = '';
  let preview = null;
  const lines = {};
  const on = {
    start: (d) => { chatId = d.conversation_id; },
    text: (d) => { text += d.delta; answer.classList.remove('waiting'); answer.textContent = text.trimStart(); },
    tool_call: (d) => {
      trace.hidden = false;
      lines[d.id] = el('li', {}, el('b', { textContent: TOOL_NAMES[d.name] ?? d.name }), el('code', { textContent: `${d.name} ${JSON.stringify(d.args)}` }));
      steps.append(lines[d.id]);
      count.textContent = `Genie used ${steps.children.length} tool${steps.children.length === 1 ? '' : 's'}`;
    },
    tool_result: (d) => { lines[d.id].className = d.ok ? '' : 'bad'; lines[d.id].append(el('span', { textContent: `${d.summary} (${d.ms} ms)` })); },
    cart: drawCart,
    preview: (d) => { preview = d; },
    order: (d) => { preview = null; drawOrder(d); },
    notice: (d) => answer.before(el('p', { className: 'notice', textContent: d.message })),
    error: (d) => on.text({ delta: d.message }),
    done: () => {},
  };
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, conversation_id: chatId ?? undefined }) });
    if (res.status === 401) return location.reload();
    if (!res.ok) throw new Error((await res.json()).error.message);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        const [, event, data] = /^event: (\w+)\ndata: ([\s\S]*)$/.exec(block);
        on[event]?.(JSON.parse(data));
      }
      scrollDown();
    }
  } catch (err) {
    on.text({ delta: `${text ? '\n' : ''}${err.message === 'Failed to fetch' ? 'The connection dropped. Check your cart and orders, then try again.' : err.message}` });
  }
  if (preview) {
    $('log').append(el('div', { className: 'ask' }, el('button', { className: 'primary', textContent: `Yes, order for ${rupees(preview.total)}`, onclick: () => send('yes', 'Yes') }),
      el('button', { textContent: 'Not yet', onclick: () => send('no', 'Not yet') })));
  } else if (/Reply "yes" once more/.test(text)) $('log').append(el('div', { className: 'ask' }, el('button', { className: 'primary', textContent: 'Yes, I am sure', onclick: () => send('yes', 'Yes, I am sure') }), el('button', { textContent: 'Not yet', onclick: () => send('no', 'Not yet') })));
  answer.classList.remove('waiting');
  speak(text);
  busy = false;
  $('send').disabled = false;
  scrollDown();
}
$('chatForm').onsubmit = (e) => { e.preventDefault(); if (busy) return; const m = $('message').value; $('message').value = ''; send(m); };
$('newChat').onclick = () => { if (busy) return; chatId = null; $('log').replaceChildren(); tracked.clear(); welcome(); };

// Ideas that fit the time of day.
function welcome() {
  const hour = new Date().getHours();
  const [when, ideas] = hour < 11 && hour >= 5 ? ['Good morning', ['Idli sambar for breakfast', 'Something light and quick', 'Masala dosa under ₹300']]
    : hour < 16 && hour >= 11 ? ['Hello', ['A filling lunch under ₹350', 'Something spicy in 30 minutes', 'A healthy lunch']]
      : hour < 19 && hour >= 16 ? ['Good evening', ['A street food snack', 'Kuch meetha, 200 ke andar', 'Something quick and mild']]
        : ['Good evening', ['Something spicy under ₹300 for dinner', 'Kuch halka khana hai', 'My usual']];
  $('log').append(el('div', { className: 'genie', textContent: `${when}, ${me.name}. What do you feel like eating?` }));
  $('ideas').replaceChildren(...ideas.map((t) => el('button', { type: 'button', textContent: t, onclick: () => send(t) })));
}

// ---- Voice: the browser listens and speaks ---------------------------------
const Listener = window.SpeechRecognition ?? window.webkitSpeechRecognition;
if (Listener) {
  $('mic').hidden = false;
  const ear = new Listener();
  ear.lang = 'en-IN';
  ear.interimResults = true;
  ear.onresult = (e) => {
    const heard = [...e.results].map((r) => r[0].transcript).join('');
    $('message').value = heard;
    if (e.results[e.results.length - 1].isFinal) { $('message').value = ''; $('readAloud').checked = true; send(heard); }
  };
  ear.onend = () => { $('mic').ariaPressed = 'false'; $('mic').textContent = 'Speak'; };
  ear.onerror = (e) => { if (e.error === 'not-allowed') $('log').append(el('p', { className: 'notice', textContent: 'The browser blocked the microphone. Allow it in the address bar to speak to Genie.' })); };
  $('mic').onclick = () => {
    if ($('mic').ariaPressed === 'true') return ear.stop();
    window.speechSynthesis?.cancel();
    $('mic').ariaPressed = 'true';
    $('mic').textContent = 'Listening';
    ear.start();
  };
}
if (window.speechSynthesis) $('voiceRow').hidden = false;
$('readAloud').onchange = () => { if (!$('readAloud').checked) window.speechSynthesis.cancel(); };
function speak(text) {
  if (!window.speechSynthesis || !$('readAloud').checked) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text.replace(/₹/g, 'rupees ')), { lang: 'en-IN' }));
}

// ---- Start -----------------------------------------------------------------
async function loadMe() {
  me = await api('/api/me');
  $('who').textContent = `${me.name} in ${me.city}. ${DIETS.find(([d]) => d === me.diet)[1]}${me.allergens.length ? `, no ${me.allergens.map((a) => a.replace('_', ' ')).join(', ')}` : ''}.`;
}
async function start() {
  options ??= await api('/api/options');
  if (!$('signupProfile').children.length) profileFields($('signupProfile'));
  try { await loadMe(); } catch (err) {
    if (err.status !== 401) throw err;
    $('door').hidden = false;
    return;
  }
  $('door').hidden = true;
  $('app').hidden = false;
  drawCart(await api('/api/cart'));
  const past = await api('/api/chat');
  chatId = past.conversation_id;
  if (!past.messages.length) return welcome();
  for (const m of past.messages) $('log').append(el('div', { className: m.role === 'user' ? 'me' : 'genie', textContent: m.content }));
  const [latest] = await api('/api/orders');
  if (latest && Date.now() - new Date(latest.placed_at) < 3_600_000) drawOrder(await api(`/api/orders/${latest.order_id}`));
  scrollDown();
}
start().catch((err) => { document.body.prepend(el('p', { className: 'error', textContent: `Twiggy could not start: ${err.message} Reload to try again.` })); });
