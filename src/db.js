// One small wrapper over two Postgres engines:
//  - a real Postgres (Neon) when DATABASE_URL is set
//  - PGlite, a Postgres that runs inside Node, for local use and tests
import restaurants from '../data/restaurants.json' with { type: 'json' };
import dishes from '../data/dishes.json' with { type: 'json' };
import { config } from './config.js';
import { SCHEMA } from './schema.js';

let ready; // a promise, so the setup runs only once

async function connectPostgres() {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  pool.on('error', (err) => console.error('Idle database connection failed:', err.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    exec: (sql) => pool.query(sql),
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: async (sql, params) => (await client.query(sql, params)).rows });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function connectPglite() {
  if (process.env.VERCEL) throw new Error('DATABASE_URL is missing. Add your Neon connection string in Vercel.');
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(process.env.PGLITE_DIR || undefined); // no folder = in memory
  return {
    query: async (sql, params) => (await lite.query(sql, params)).rows,
    exec: (sql) => lite.exec(sql),
    tx: (fn) => lite.transaction((t) => fn({ query: async (sql, params) => (await t.query(sql, params)).rows })),
    close: () => lite.close(),
  };
}

async function setUp() {
  const db = config.databaseUrl ? await connectPostgres() : await connectPglite();
  const [{ found }] = await db.query("SELECT to_regclass('public.conversations') IS NOT NULL AS found");
  if (!found) await db.exec(SCHEMA);
  const [{ count }] = await db.query('SELECT count(*)::int AS count FROM dishes');
  if (count < dishes.length) await seed(db);
  return db;
}

export async function seed(db) {
  await db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(4242)'); // two servers starting together must not both seed
    await t.query(
      `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(id TEXT, name TEXT, city TEXT, cuisine TEXT,
         description TEXT, lat FLOAT8, lng FLOAT8, rating REAL, open_hours TEXT, is_open BOOLEAN, price_band INT)
       ON CONFLICT (id) DO NOTHING`, [JSON.stringify(restaurants)]);
    await t.query(
      `INSERT INTO dishes SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
         ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
       FROM jsonb_to_recordset($1::jsonb) AS d(id TEXT, restaurant_id TEXT, name TEXT, veg_type TEXT, jain_friendly BOOLEAN,
         spice_level INT, allergens JSONB, price INT, prep_minutes INT, rating REAL)
       ON CONFLICT (id) DO NOTHING`, [JSON.stringify(dishes)]);
  });
}

export function getDb() {
  ready ??= setUp().catch((err) => {
    ready = undefined; // let the next request try again
    throw err;
  });
  return ready;
}

export const query = async (sql, params) => (await getDb()).query(sql, params);
export const tx = async (fn) => (await getDb()).tx(fn);
export const closeDb = async () => { if (ready) await (await ready).close(); ready = undefined; };
