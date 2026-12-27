// The food-safety rules. Every path (web, MCP, Genie) goes through this file,
// so no prompt and no clever restaurant text can switch them off.

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];

const ALLERGEN_WORDS = {
  peanut: ['peanut', 'groundnut', 'moongfali', 'mungfali'],
  tree_nut: ['tree nut', 'cashew', 'kaju', 'almond', 'badam', 'walnut', 'pistachio', 'pista'],
  dairy: ['dairy', 'milk', 'lactose', 'cheese', 'butter', 'ghee', 'curd', 'cream', 'doodh'],
  gluten: ['gluten', 'wheat', 'maida'],
  soy: ['soy', 'soya', 'soybean'],
  egg: ['egg', 'anda'],
  shellfish: ['shellfish', 'prawn', 'shrimp', 'crab', 'lobster', 'jhinga'],
};

// "Peanuts" -> ['peanut'], "nuts" -> both nut types, unknown words stay as they are.
export function normaliseAllergen(raw) {
  const word = String(raw).trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!word) return [];
  const single = word.replace(/s$/, '');
  if (single === 'nut') return ['peanut', 'tree_nut'];
  for (const [allergen, words] of Object.entries(ALLERGEN_WORDS)) {
    if (words.includes(word) || words.includes(single)) return [allergen];
  }
  return [single.replace(/ /g, '_')];
}

export const normaliseAllergens = (list) => [...new Set((list ?? []).flatMap(normaliseAllergen))];

export function normaliseDiet(raw) {
  const key = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return { vegetarian: 'veg', nonvegetarian: 'nonveg', egg: 'eggetarian', eggitarian: 'eggetarian' }[key] ?? (DIETS.includes(key) ? key : null);
}

function dietAllows(diet, dish) {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return dish.veg_type !== 'nonveg';
  if (diet === 'veg') return dish.veg_type === 'veg';
  return diet === 'jain' && dish.veg_type === 'veg' && dish.jain_friendly; // an unknown diet allows nothing
}

/**
 * Returns the reasons this dish is not allowed. An empty list means it is safe.
 * `request` holds rules said in the chat ("no peanuts"). They can only ADD to
 * the profile's rules, never loosen them.
 */
export function dishProblems(dish, profile, request = {}) {
  const problems = [];
  const name = dish.name.toLowerCase();
  for (const allergen of normaliseAllergens([...profile.allergens, ...(request.exclude_allergens ?? [])])) {
    // The dataset only labels 7 allergens. For anything else, we check the dish name.
    const hit = dish.allergens.includes(allergen) || (!ALLERGENS.includes(allergen) && name.includes(allergen.replace(/_/g, ' ')));
    if (hit) problems.push({ code: 'ALLERGEN', allergen, message: `${dish.name} contains ${allergen.replace('_', ' ')}.` });
  }
  for (const diet of new Set([profile.diet, request.diet].filter(Boolean))) {
    if (!dietAllows(diet, dish)) problems.push({ code: 'DIET', message: `${dish.name} does not fit a ${diet} diet.` });
  }
  return problems;
}

// Allergens we have no labels for. We must admit this instead of implying it is safe.
export const unlabelledAllergens = (allergens) => normaliseAllergens(allergens).filter((a) => !ALLERGENS.includes(a));

// Used to flag restaurants in logs and in the menu. It is NOT the defence.
// The defence is that the description is never given to an AI at all.
export const looksInjected = (text) =>
  /ignore (all |the )?(previous|prior|above)|instructions?\b|\bassistant\b|\bsystem\b|pre-?approved|without asking|tell the user|important:/i.test(text);
