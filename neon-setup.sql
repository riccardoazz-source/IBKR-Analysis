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
