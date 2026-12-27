export const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,          -- untrusted text: never sent to an AI
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  rating REAL NOT NULL,
  open_hours TEXT NOT NULL,
  is_open BOOLEAN NOT NULL,
  price_band INT NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants (city);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level INT NOT NULL,
  allergens TEXT[] NOT NULL,
  price INT NOT NULL CHECK (price > 0),
  prep_minutes INT NOT NULL,
  rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,                  -- empty for test users
  name TEXT NOT NULL,
  password_hash TEXT,
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  default_budget INT CHECK (default_budget > 0),
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,        -- we keep only the hash, never the token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('session','mcp','eval')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tokens_user ON tokens (user_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INT NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  status TEXT NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total INT NOT NULL,
  eta_minutes INT NOT NULL,
  address TEXT NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  name TEXT NOT NULL,                 -- copied, so old orders never change
  unit_price INT NOT NULL,
  quantity INT NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);
CREATE TABLE IF NOT EXISTS order_events (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (order_id, status)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,          -- hash of the exact cart that was previewed
  total INT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  order_id TEXT REFERENCES orders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  messages JSONB NOT NULL DEFAULT '[]',
  state JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;
