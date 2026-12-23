-- RETRA API database (Cloudflare D1 / SQLite)

-- One-time sign-in nonces, valid for 10 minutes.
CREATE TABLE IF NOT EXISTS nonces (
  nonce      TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Signed-in sessions. Only a SHA-256 hash of the bearer token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  address    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_address ON sessions (address);

-- Callouts. Each one is bound to one Uniswap v4 position that the poster owned and had open at posting time.
CREATE TABLE IF NOT EXISTS callouts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  address           TEXT    NOT NULL,
  token_id          TEXT    NOT NULL UNIQUE,  -- "123" on Robinhood Chain, "elysium:123" on Elysium
  pool_id           TEXT    NOT NULL,
  currency0         TEXT    NOT NULL,
  currency1         TEXT    NOT NULL,
  symbol0           TEXT    NOT NULL,
  symbol1           TEXT    NOT NULL,
  decimals0         INTEGER NOT NULL,
  decimals1         INTEGER NOT NULL,
  fee               INTEGER NOT NULL,
  tick_spacing      INTEGER NOT NULL,
  hooks             TEXT    NOT NULL,
  tick_lower        INTEGER NOT NULL,
  tick_upper        INTEGER NOT NULL,
  tick_at_post      INTEGER,
  liquidity_at_post TEXT    NOT NULL,
  text              TEXT    NOT NULL,
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS callouts_address_time ON callouts (address, created_at);

-- Visitor counts, cookie-free (POST /hit, GET /stats). No IP addresses are stored.
CREATE TABLE IF NOT EXISTS page_views (
  day   TEXT    NOT NULL,          -- YYYY-MM-DD (UTC)
  path  TEXT    NOT NULL,          -- one of PAGES in src/index.js, or "/other/"
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
);
CREATE TABLE IF NOT EXISTS daily_visitors (
  day      TEXT    PRIMARY KEY,
  visitors INTEGER NOT NULL DEFAULT 0
);
-- One row per visitor per day: SHA-256 of (the day's random salt, IP, browser). Deleted after two days.
CREATE TABLE IF NOT EXISTS visitor_days (
  day  TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (day, hash)
);
-- Today's random salt only; older salts are deleted, so old hashes can't be recomputed.
CREATE TABLE IF NOT EXISTS daily_salts (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
-- Errors thrown by RETRA's own pages (POST /err): what and where, never who. Deleted after 30 days.
CREATE TABLE IF NOT EXISTS page_errors (
  day     TEXT    NOT NULL,        -- YYYY-MM-DD (UTC)
  path    TEXT    NOT NULL,        -- same names as page_views
  message TEXT    NOT NULL,        -- up to 160 characters, without wallet addresses
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, message)
);
