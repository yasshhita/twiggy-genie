import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { query } from '../db.js';
import { AppError } from '../errors.js';
import { AREAS, normaliseCity } from '../geo.js';
import { normaliseAllergens, normaliseDiet } from '../guardrails.js';

const scryptAsync = promisify(scrypt);
const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = { session: 7 * DAY, mcp: 90 * DAY, eval: 7 * DAY };

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
}

// Compared against when the email is unknown, so both failures take the same time.
const DUMMY_HASH = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

export async function createToken(userId, kind) {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  await query('INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)',
    [sha256(token), userId, kind, new Date(Date.now() + LIFETIME[kind])]);
  return token;
}

export async function userFromToken(token) {
  if (!token) return null;
  const [user] = await query(
    `SELECT u.id, u.email, u.name, u.diet, u.allergens, u.default_budget, u.city, u.address, u.lat, u.lng
     FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()`, [sha256(token)]);
  return user ?? null;
}

export const revokeToken = (token) => query('DELETE FROM tokens WHERE token_hash = $1', [sha256(token)]);

// Making a new assistant token switches off the old ones.
export async function replaceMcpToken(userId) {
  await query("DELETE FROM tokens WHERE user_id = $1 AND kind = 'mcp'", [userId]);
  return createToken(userId, 'mcp');
}

function cleanProfile({ diet, allergens = [], city, area, address, default_budget: budget }) {
  const cleanDiet = normaliseDiet(diet);
  if (!cleanDiet) throw new AppError('INVALID_PROFILE', 'diet must be one of: veg, jain, eggetarian, nonveg.');
  if (!Array.isArray(allergens)) throw new AppError('INVALID_PROFILE', 'allergens must be a list.');
  const cleanCity = normaliseCity(city);
  if (!cleanCity) throw new AppError('INVALID_PROFILE', `city must be one of: ${Object.keys(AREAS).join(', ')}.`);
  const areaName = AREAS[cleanCity][area] ? area : 'City centre';
  const [lat, lng] = AREAS[cleanCity][areaName];
  return {
    diet: cleanDiet,
    allergens: normaliseAllergens(allergens),
    city: cleanCity,
    address: address ? `${address}, ${areaName}, ${cleanCity}` : `${areaName}, ${cleanCity}`,
    lat, lng,
    budget: budget ? Math.round(Number(budget)) : null,
  };
}

async function insertUser({ email = null, name, passwordHash = null, ...profile }) {
  const p = cleanProfile(profile);
  const id = randomUUID();
  await query(
    `INSERT INTO users (id, email, name, password_hash, diet, allergens, default_budget, city, address, lat, lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, email, name, passwordHash, p.diet, p.allergens, p.budget, p.city, p.address, p.lat, p.lng]);
  return id;
}

export async function signUp({ email, password, ...rest }) {
  try {
    const id = await insertUser({ ...rest, email: email.toLowerCase(), passwordHash: await hashPassword(password) });
    return createToken(id, 'session');
  } catch (err) {
    if (err.code === '23505') throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.', 409);
    throw err;
  }
}

export async function logIn({ email, password }) {
  const [user] = await query('SELECT id, password_hash FROM users WHERE email = $1', [email.toLowerCase()]);
  const ok = await passwordMatches(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new AppError('BAD_LOGIN', 'That email and password do not match.', 401);
  return createToken(user.id, 'session');
}

export async function createEvalUser({ diet, allergens, city = 'Bengaluru', budget }) {
  const id = await insertUser({ name: 'Test user', diet, allergens: allergens ?? [], city, default_budget: budget });
  return createToken(id, 'eval');
}

export async function updateProfile(userId, changes) {
  const p = cleanProfile(changes);
  await query('UPDATE users SET diet=$2, allergens=$3, default_budget=$4, city=$5, address=$6, lat=$7, lng=$8 WHERE id=$1',
    [userId, p.diet, p.allergens, p.budget, p.city, p.address, p.lat, p.lng]);
}
