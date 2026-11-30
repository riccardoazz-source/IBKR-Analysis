import "server-only";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

// Neon (Postgres) access. Server-only: the connection string is the only
// credential, so every read and write goes through an API route — unlike the
// Supabase setup this replaces, nothing database-shaped reaches the browser.
//
// Statements are stored gzipped (xml_gz): a multi-year Flex XML runs to several
// MB, and the same bytes travel to and from the browser without re-encoding.

export interface PortfolioRow {
  id: string;
  name: string;
  file_name: string;
  account_id: string | null;
  account_alias: string | null;
  account_currency: string | null;
  from_date: string | null;
  to_date: string | null;
  nav_ending: number | null;
  created_at: string;
  updated_at: string;
}

export type PortfolioMeta = Omit<PortfolioRow, "id" | "created_at" | "updated_at">;

export const dbConfigured = () => !!process.env.DATABASE_URL;

let client: NeonQueryFunction<false, false> | null = null;
let ready: Promise<void> | null = null;

function sql(): NeonQueryFunction<false, false> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  client ??= neon(process.env.DATABASE_URL);
  return client;
}

// Creates the table on first use, so a fresh Neon project needs nothing beyond
// DATABASE_URL. Idempotent; neon-setup.sql carries the same statement for anyone
// who prefers to run it by hand.
export function ensureSchema(): Promise<void> {
  ready ??= (async () => {
    const q = sql();
    await q`
      CREATE TABLE IF NOT EXISTS ibkr_portfolios (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        name             text        NOT NULL,
        file_name        text        NOT NULL,
        xml_gz           bytea       NOT NULL,
        account_id       text,
        account_alias    text,
        account_currency text,
        from_date        text,
        to_date          text,
        nav_ending       numeric,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now()
      )`;
    await q`CREATE INDEX IF NOT EXISTS ibkr_portfolios_name_idx ON ibkr_portfolios (name)`;
    // Archive of closed yearly windows from the Flex Web Service. IBKR only serves
    // the four previous calendar years, so a window kept here outlives IBKR's copy.
    await q`
      CREATE TABLE IF NOT EXISTS ibkr_flex_windows (
        query_id   text        NOT NULL,
        fd         text        NOT NULL,
        td         text        NOT NULL,
        xml_gz     bytea       NOT NULL,
        sections   text        NOT NULL DEFAULT '',
        fetched_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (query_id, fd, td)
      )`;
    // Names the user gives to accounts in the app; they win over IBKR's alias.
    await q`
      CREATE TABLE IF NOT EXISTS ibkr_account_names (
        account_id text        PRIMARY KEY,
        name       text        NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
    // The user's corrections to the automatic exposure classification (lib/exposure).
    await q`
      CREATE TABLE IF NOT EXISTS ibkr_exposure_overrides (
        key        text        PRIMARY KEY,
        exposure   text        NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
    // Small app settings as JSON by key (the margin simulator's rates, …).
    await q`
      CREATE TABLE IF NOT EXISTS ibkr_settings (
        key        text        PRIMARY KEY,
        value      jsonb       NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

export interface ArchivedWindow {
  xmlGz: Buffer;
  /** Top-level sections the window had when archived (see sectionNames in lib/flex). */
  sections: string[];
}

const windowKey = (fd: string, td: string) => `${fd}-${td}`;

export async function getArchivedWindows(queryId: string): Promise<Map<string, ArchivedWindow>> {
  await ensureSchema();
  const rows = (await sql().query(
    `SELECT fd, td, xml_gz, sections FROM ibkr_flex_windows WHERE query_id = $1`,
    [queryId],
  )) as { fd: string; td: string; xml_gz: unknown; sections: string }[];
  return new Map(rows.map((r) => [
    windowKey(r.fd, r.td),
    { xmlGz: toBuffer(r.xml_gz), sections: r.sections ? r.sections.split(",") : [] },
  ]));
}

export async function archiveWindow(queryId: string, fd: string, td: string, xmlGz: Buffer, sections: string[]): Promise<void> {
  await ensureSchema();
  await sql().query(
    `INSERT INTO ibkr_flex_windows (query_id, fd, td, xml_gz, sections)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (query_id, fd, td)
     DO UPDATE SET xml_gz = EXCLUDED.xml_gz, sections = EXCLUDED.sections, fetched_at = now()`,
    [queryId, fd, td, xmlGz, sections.join(",")],
  );
}

export { windowKey };

export async function getExposureOverrides(): Promise<Record<string, string>> {
  await ensureSchema();
  const rows = (await sql().query(`SELECT key, exposure FROM ibkr_exposure_overrides`)) as { key: string; exposure: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.exposure]));
}

export async function getSetting<T = unknown>(key: string): Promise<T | null> {
  await ensureSchema();
  const rows = (await sql().query(`SELECT value FROM ibkr_settings WHERE key = $1`, [key])) as { value: T }[];
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await ensureSchema();
  await sql().query(
    `INSERT INTO ibkr_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}

/** exposure null removes the override, returning the holding to automatic classification. */
export async function setExposureOverride(key: string, exposure: string | null): Promise<void> {
  await ensureSchema();
  if (exposure == null) {
    await sql().query(`DELETE FROM ibkr_exposure_overrides WHERE key = $1`, [key]);
    return;
  }
  await sql().query(
    `INSERT INTO ibkr_exposure_overrides (key, exposure) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET exposure = EXCLUDED.exposure, updated_at = now()`,
    [key, exposure],
  );
}

// numeric comes back as text from Postgres; cast once here rather than in every caller.
const COLS = `id, name, file_name, account_id, account_alias, account_currency,
  from_date, to_date, nav_ending::float8 AS nav_ending,
  created_at::text AS created_at, updated_at::text AS updated_at`;

export async function listPortfolios(): Promise<PortfolioRow[]> {
  await ensureSchema();
  return (await sql().query(`SELECT ${COLS} FROM ibkr_portfolios ORDER BY created_at DESC`)) as PortfolioRow[];
}

export async function findPortfolioByName(name: string): Promise<Pick<PortfolioRow, "id" | "updated_at"> | null> {
  await ensureSchema();
  const rows = (await sql().query(
    `SELECT id, updated_at::text AS updated_at FROM ibkr_portfolios WHERE name = $1 ORDER BY created_at DESC LIMIT 1`,
    [name],
  )) as Pick<PortfolioRow, "id" | "updated_at">[];
  return rows[0] ?? null;
}

export async function getPortfolioXml(id: string): Promise<{ file_name: string; xml_gz: Buffer } | null> {
  await ensureSchema();
  const rows = (await sql().query(`SELECT file_name, xml_gz FROM ibkr_portfolios WHERE id = $1`, [id])) as
    { file_name: string; xml_gz: unknown }[];
  if (!rows[0]) return null;
  return { file_name: rows[0].file_name, xml_gz: toBuffer(rows[0].xml_gz) };
}

export async function insertPortfolio(meta: PortfolioMeta, xmlGz: Buffer): Promise<string> {
  await ensureSchema();
  const rows = (await sql().query(
    `INSERT INTO ibkr_portfolios
       (name, file_name, xml_gz, account_id, account_alias, account_currency, from_date, to_date, nav_ending)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [meta.name, meta.file_name, xmlGz, meta.account_id, meta.account_alias, meta.account_currency, meta.from_date, meta.to_date, meta.nav_ending],
  )) as { id: string }[];
  return rows[0].id;
}

export async function updatePortfolio(id: string, meta: Omit<PortfolioMeta, "name">, xmlGz: Buffer): Promise<boolean> {
  await ensureSchema();
  const rows = (await sql().query(
    `UPDATE ibkr_portfolios
       SET file_name = $2, xml_gz = $3, account_id = $4, account_alias = $5, account_currency = $6,
           from_date = $7, to_date = $8, nav_ending = $9, updated_at = now()
     WHERE id = $1
     RETURNING id`,
    [id, meta.file_name, xmlGz, meta.account_id, meta.account_alias, meta.account_currency, meta.from_date, meta.to_date, meta.nav_ending],
  )) as { id: string }[];
  return rows.length > 0;
}

export async function deletePortfolio(id: string): Promise<void> {
  await ensureSchema();
  await sql().query(`DELETE FROM ibkr_portfolios WHERE id = $1`, [id]);
}

// bytea arrives as a Buffer with the node-postgres type parsers, or as "\x…" hex
// text when it doesn't; accept both so a driver upgrade can't break reads.
function toBuffer(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (typeof v === "string" && v.startsWith("\\x")) return Buffer.from(v.slice(2), "hex");
  throw new Error("Unexpected bytea encoding from database");
}

export async function getAccountNames(): Promise<Record<string, string>> {
  await ensureSchema();
  const rows = (await sql().query(`SELECT account_id, name FROM ibkr_account_names`)) as { account_id: string; name: string }[];
  return Object.fromEntries(rows.map((r) => [r.account_id, r.name]));
}

/** name null removes the custom name, falling back to IBKR's alias. */
export async function setAccountName(accountId: string, name: string | null): Promise<void> {
  await ensureSchema();
  if (name == null) {
    await sql().query(`DELETE FROM ibkr_account_names WHERE account_id = $1`, [accountId]);
    return;
  }
  await sql().query(
    `INSERT INTO ibkr_account_names (account_id, name) VALUES ($1, $2)
     ON CONFLICT (account_id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()`,
    [accountId, name],
  );
}
