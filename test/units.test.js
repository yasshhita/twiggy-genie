import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNo, isYes, saidAllergens, saidDiet, saidMaxMinutes, saidMaxPrice } from '../src/genie/understand.js';
import { etaMinutes, travelMinutes } from '../src/geo.js';
import { dishProblems, normaliseAllergens } from '../src/guardrails.js';
import { stagesReached } from '../src/services/orders.js';

test('only a clean yes counts as yes', () => {
  for (const t of ['yes', 'Yes please!', 'ok place it', 'haan kar do', 'go ahead', 'do it', 'confirm the order', 'theek hai']) assert.ok(isYes(t), t);
  for (const t of ['yes but make it two', 'no', 'yes and add a dosa', 'do', 'not yes', 'is it spicy?', 'yesterday', '']) assert.ok(!isYes(t), t);
  for (const t of ['no', 'nahi', "don't place it", 'cancel', 'not now']) assert.ok(isNo(t), t);
  assert.ok(!isNo('no onions'));
});

test('allergies are read from chat', () => {
  assert.deepEqual(saidAllergens('something spicy, no peanuts, dairy or soy'), ['peanut', 'dairy', 'soy']);
  assert.deepEqual(saidAllergens('jain food, gluten free'), ['gluten']);
  assert.deepEqual(saidAllergens('I have a nut allergy'), ['peanut', 'tree_nut']);
  assert.deepEqual(saidAllergens('no tree nuts please'), ['tree_nut']);
  assert.deepEqual(saidAllergens('bina doodh ke'), ['dairy']);
  assert.deepEqual(saidAllergens('egg fried rice please'), []);
  assert.deepEqual(saidAllergens('I am not allergic to soy'), []);
});

test('price and time limits do not get mixed up', () => {
  assert.equal(saidMaxPrice('something under 30 minutes'), null);
  assert.equal(saidMaxPrice('under ₹1,500 in 30 min'), 1500);
  assert.equal(saidMaxPrice('300 ke andar'), 300);
  assert.equal(saidMaxMinutes('under 300 in 30 minutes'), 30);
  assert.equal(saidDiet('non-veg please'), null);
  assert.equal(saidDiet('I am vegetarian'), 'veg');
});

test('diet and allergen rules', () => {
  const dish = (o) => ({ name: 'Test', veg_type: 'veg', jain_friendly: false, allergens: [], ...o });
  const ok = (d, diet, allergens = [], request) => dishProblems(dish(d), { diet, allergens }, request).length === 0;
  assert.ok(ok({}, 'veg'));
  assert.ok(!ok({}, 'jain'));
  assert.ok(ok({ jain_friendly: true }, 'jain'));
  assert.ok(ok({ veg_type: 'egg' }, 'eggetarian'));
  assert.ok(!ok({ veg_type: 'egg' }, 'veg'));
  assert.ok(!ok({ allergens: ['peanut'] }, 'nonveg', ['Peanuts']));
  assert.ok(!ok({ name: 'Fish Fry' }, 'nonveg', ['fish']), 'unlabelled allergens fall back to the dish name');
  assert.ok(!ok({ veg_type: 'nonveg' }, 'veg', [], { diet: 'nonveg' }), 'a request can never loosen the profile');
  assert.ok(!ok({}, 'something new'), 'an unknown diet allows nothing');
  assert.deepEqual(normaliseAllergens(['Milk', 'dairy', 'tree nuts']), ['dairy', 'tree_nut']);
});

test('ETA is cooking time plus travel time', () => {
  const a = { lat: 12.97, lng: 77.59 };
  const b = { lat: 13.0, lng: 77.62 };
  assert.equal(travelMinutes(a, a), 0);
  assert.equal(etaMinutes(20, a, b), 20 + travelMinutes(a, b));
  assert.ok(travelMinutes(a, b) >= 13 && travelMinutes(a, b) <= 16);
});

test('the simulator moves through every stage in order', () => {
  const start = new Date('2026-01-01T00:00:00Z');
  const at = (s) => stagesReached(start, new Date(start.getTime() + s * 1000), 1).map((x) => x.status);
  assert.deepEqual(at(0), ['PLACED']);
  assert.deepEqual(at(61), ['PLACED', 'ACCEPTED', 'PREPARING']);
  assert.deepEqual(at(999), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
});
