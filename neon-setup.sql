-- ============================================================
-- IBKR Monitor — Neon (Postgres) table
-- Optional: the app creates this itself on first use (lib/db.ts, ensureSchema).
-- Run it by hand in the Neon SQL editor only if you prefer to see it happen.
-- ============================================================

CREATE TABLE IF NOT EXISTS ibkr_portfolios (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text        NOT NULL,
  file_name        text        NOT NULL,
  xml_gz           bytea       NOT NULL,      -- full Flex XML, gzipped (several MB raw)
  account_id       text,
  account_alias    text,
  account_currency text,
  from_date        text,
  to_date          text,
  nav_ending       numeric,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ibkr_portfolios_name_idx ON ibkr_portfolios (name);

-- Archive of closed yearly windows fetched from the Flex Web Service. IBKR only
-- serves the four previous calendar years; a window kept here outlives that.
CREATE TABLE IF NOT EXISTS ibkr_flex_windows (
  query_id   text        NOT NULL,
  fd         text        NOT NULL,                -- window start, yyyymmdd
  td         text        NOT NULL,                -- window end, yyyymmdd
  xml_gz     bytea       NOT NULL,                -- IBKR's response, gzipped
  sections   text        NOT NULL DEFAULT '',     -- top-level sections, comma-separated
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (query_id, fd, td)
);

-- The user's corrections to the automatic exposure classification (Overview → Allocation → Edit).
CREATE TABLE IF NOT EXISTS ibkr_exposure_overrides (
  key        text        PRIMARY KEY,                  -- ISIN, or symbol when there is none
  exposure   text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- exposure may carry a subcategory, stored as "Category › Subcategory".

-- Names given to accounts in the app (header account menu ✎); they win over IBKR's alias.
CREATE TABLE IF NOT EXISTS ibkr_account_names (
  account_id text        PRIMARY KEY,
  name       text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Small app settings as JSON by key (the margin simulator's rates and the
-- margin figures read from IBKR).
CREATE TABLE IF NOT EXISTS ibkr_settings (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
