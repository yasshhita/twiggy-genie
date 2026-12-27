// Plain-code reading of a chat message. We never leave these to the AI model,
// because safety and "did they say yes?" must work the same way every time.
import { normaliseAllergens } from '../guardrails.js';

const tokens = (text) => text.toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9₹]+/).filter(Boolean);

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'y', 'ok', 'okay', 'sure', 'confirm', 'confirmed', 'haan', 'han', 'haa', 'ha', 'ji', 'proceed', 'go', 'theek', 'thik', 'kardo', 'karo', 'place']);
const YES_FILLER = new Set(['do', 'please', 'ahead', 'it', 'the', 'my', 'order', 'this', 'that', 'hai', 'kar', 'thanks', 'thank', 'you', 'now', 'bhai', 'looks', 'good', 'great', 'perfect', 'and', 'i', 'am']);
const NO = new Set(['no', 'nope', 'nah', 'nahi', 'nahin', 'mat', 'cancel', 'stop', 'dont', 'wait', 'not']);
const NO_FILLER = new Set(['do', 'place', 'order', 'it', 'the', 'this', 'thanks', 'thank', 'you', 'please', 'now', 'yet', 'karo', 'kar', 'want', 'i', 'to', 'sorry', 'later']);

// Every word must be a "yes" word or a filler. "yes but make it two" is NOT a yes.
export function isYes(text) {
  const t = tokens(text);
  if (t.join(' ').replace(/^please | please$/g, '') === 'do it') return true;
  return t.length > 0 && t.length <= 8 && t.some((w) => YES.has(w)) && t.every((w) => YES.has(w) || YES_FILLER.has(w));
}
export function isNo(text) {
  const t = tokens(text);
  return t.length > 0 && t.length <= 8 && t.some((w) => NO.has(w)) && t.every((w) => NO.has(w) || NO_FILLER.has(w));
}

export const isCheckout = (text) => /^(check ?out|place (the |my )?order|order (it|now|this)|buy (it|now))\W*$/i.test(text.trim());
export const wantsCancelOrder = (text) => /\bcancel\b/i.test(text);
export const isEdit = (text) => /\b(make (it|that|them)|instead|swap|replace|change|remove|double|one more|another one|add|also|aur|badal|hata)\b/i.test(text);

const NEGATORS = new Set(['no', 'without', 'avoid', 'allergic', 'allergy', 'bina', 'minus', 'skip', 'exclude', 'cant', 'cannot', 'intolerant']);
const LINKS = new Set(['and', 'or', 'to', 'any', 'with', 'eat', 'have', 'aur', 'ya', 'is', 'are', 'contains', 'containing', 'all', 'the', 'nor']);
const AFTER = new Set(['free', 'allergy', 'allergies', 'allergic', 'nahi', 'mat', 'intolerant', 'intolerance']);
const ALLERGEN_WORD = /^(pea|ground)?nuts?$|^(cashew|almond|walnut|pistachio|kaju|badam)s?$|^(dairy|milk|doodh|lactose|cheese|gluten|wheat|soy|soya|eggs?|anda|shellfish|prawns?|shrimps?|crabs?|fish|sesame|mustard|mushrooms?)$/;

// "no peanuts, dairy or soy" -> ['peanut', 'dairy', 'soy']
export function saidAllergens(text) {
  const t = tokens(text.replace(/tree[ -]nuts?/gi, 'cashew'));
  const found = [];
  let negated = false;
  for (let i = 0; i < t.length; i += 1) {
    if (NEGATORS.has(t[i])) negated = t[i - 1] !== 'not';
    else if (ALLERGEN_WORD.test(t[i])) {
      if (negated || AFTER.has(t[i + 1])) found.push(t[i]);
    } else if (!LINKS.has(t[i])) negated = false;
  }
  return normaliseAllergens(found);
}

export function saidDiet(text) {
  const t = text.toLowerCase();
  if (/\bnon[ -]?veg/.test(t)) return null;
  if (/\bjain\b/.test(t)) return 'jain';
  if (/\beggetarian\b/.test(t)) return 'eggetarian';
  if (/\b(vegetarian|vegan|shakahari|veg)\b/.test(t)) return 'veg';
  return null;
}
// "One veg biryani and one chicken biryani" names both, so "veg" is not a rule there.
export const mentionsNonVeg = (text) => /\b(chicken|mutton|fish|prawns?|crab|eggs?|anda|murgh|gosht|rogan)\b/i.test(text);
// "I am vegetarian" is about the person, so it lasts for the whole chat.
export const dietIsAboutPerson = (text) => /\b(i am|i'?m|im|we are|we'?re|main|mai|hum)\b[^.!?]{0,20}\b(veg|vegetarian|jain|vegan|eggetarian|shakahari)/i.test(text);

// "under 300", "below ₹300", "300 ke andar", but not "under 30 minutes"
export function saidMaxPrice(text) {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, '');
  const m = /\b(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of| is)?|not more than)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,5})\b(?!\s*(?:min|mins|minutes|m\b|km))/.exec(t)
    ?? /(?:₹|rs\.?\s*)?\b(\d{2,5})\s*(?:rs|rupees|rupaye|₹)?\s*(?:ke andar|se kam|tak|or less|max)\b/.exec(t);
  return m ? Number(m[1]) : null;
}
export function saidMaxMinutes(text) {
  const m = /\b(\d{1,3})\s*(?:min|mins|minutes?|minat)\b/i.exec(text);
  if (m) return Number(m[1]);
  return /\b(half an hour|aadhe ghante)\b/i.test(text) ? 30 : null;
}
