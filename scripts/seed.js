// Creates the tables and loads the dataset. Safe to run again: it only adds what is missing.
import { closeDb, query } from '../src/db.js';
import { signUp } from '../src/services/auth.js';

const [{ restaurants, dishes }] = await query('SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes');
console.log(`Ready: ${restaurants} restaurants and ${dishes} dishes.`);

// A shared login for anyone who wants to try the live site.
const demo = { name: 'Demo', email: 'demo@twiggy.example', password: 'twiggy-demo', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', area: 'Indiranagar', address: '12, 100 Feet Road', default_budget: 500 };
await signUp(demo).then(() => console.log('Made the demo account.'), (err) => { if (err.code !== 'EMAIL_TAKEN') throw err; });
await closeDb();
