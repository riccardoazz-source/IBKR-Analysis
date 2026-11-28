import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  FLEX_BASE, parseSendResponse, classifyStatement, extractMeta, flexFileName, flexFileTime,
  planWindows, stitchStatements, todayYmd,
} from "@/lib/flex";

// Pulls the configured Flex Query from IBKR's Flex Web Service and stores the XML
// in the same ibkr_portfolios row the app already reads, so a refresh is exactly
// an upload without the download/upload round trip.
//
// IBKR caps any single request at 365 days and offers no "since inception"
// period, so the history is fetched as consecutive yearly windows from a fixed
// start date (see resolveFrom) to today and stitched into one document. The
// saved query's own Period setting is overridden and therefore irrelevant.
//
//   GET  ?probe=1  → { configured }  (the app uses it to decide whether to show the button)
//   GET            → cron path: needs "Authorization: Bearer <CRON_SECRET>", which
//                    Vercel adds on its own when CRON_SECRET is set on the project
//   POST           → the in-app button: same-origin only, with a cooldown
//
// Env (server-side only — never NEXT_PUBLIC_): IBKR_FLEX_TOKEN, IBKR_FLEX_QUERY_ID,
// CRON_SECRET; optional IBKR_FLEX_FROM (yyyymmdd), IBKR_FLEX_PORTFOLIO_NAME,
// SUPABASE_SERVICE_ROLE_KEY.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hobby allows up to 300s with fluid compute; several yearly windows fit in that.
export const maxDuration = 300;

const UA = "IBKR-Analysis/1.0 (Flex Web Service client)";
const COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_NAME = "IBKR · auto";
const MAX_WINDOWS = 10;
// IBKR allows one request per second and ten per minute per token (error 1018).
const MIN_GAP_MS = 6500;

const configured = () => !!(process.env.IBKR_FLEX_TOKEN && process.env.IBKR_FLEX_QUERY_ID);

// Cron carries the secret. The browser button can't hold one, so it gets a weaker
// same-origin check plus the cooldown: the goal is to keep strangers from burning
// the IBKR rate limit with the token, not to guard the data — the Supabase policy
// this app ships with is already open.
function authorized(req: NextRequest): "cron" | "app" | null {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  if (secret && auth === `Bearer ${secret}`) return "cron";
  const host = req.headers.get("host");
  const src = req.headers.get("origin") || req.headers.get("referer");
  if (host && src) {
    try { if (new URL(src).host === host) return "app"; } catch { /* malformed header */ }
  }
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FlexError extends Error {
  constructor(public code: string, message: string) { super(`IBKR ${code}: ${message}`); }
}

// Every call to IBKR goes through one clock, so the per-token limit holds across
// windows and polls alike.
let lastCall = 0;
async function ibkrGet(url: string): Promise<string> {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const r = await fetch(url, { headers: { "User-Agent": UA }, cache: "no-store" });
  if (!r.ok) throw new Error(`IBKR responded HTTP ${r.status}`);
  return r.text();
}

async function fetchWindow(token: string, queryId: string, w: { fd: string; td: string }): Promise<string> {
  const t = encodeURIComponent(token);
  const send = `${FLEX_BASE}/SendRequest?t=${t}&q=${encodeURIComponent(queryId)}&fd=${w.fd}&td=${w.td}&v=3`;
  const ack = parseSendResponse(await ibkrGet(send));
  if (ack.status !== "ok") throw new FlexError(ack.code, ack.message);

  const url = `${ack.url}?q=${encodeURIComponent(ack.referenceCode)}&t=${t}&v=3`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const xml = await ibkrGet(url); // paced by MIN_GAP_MS, which also gives IBKR time to generate
    const res = classifyStatement(xml);
    if (res.status === "ok") return xml;
    if (res.status === "error") throw new FlexError(res.code, res.message);
    // pending: still generating, or rate-limited — ask again after the gap
  }
  throw new Error(`IBKR had not finished generating ${w.fd}–${w.td} after ~50s — try again in a minute`);
}

function supabaseServer() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && key ? createClient(url, key) : null;
}

type DB = NonNullable<ReturnType<typeof supabaseServer>>;

// Where the history starts. Explicit setting first; otherwise the earliest start
// of any portfolio already saved (the user's own full export, or this row from an
// earlier run); otherwise as far back as IBKR keeps data — the four previous
// calendar years. Windows before the account existed come back empty or as
// "statement not available" and are skipped.
async function resolveFrom(db: DB): Promise<{ from: string; source: string }> {
  const env = process.env.IBKR_FLEX_FROM;
  if (env && /^\d{8}$/.test(env)) return { from: env, source: "IBKR_FLEX_FROM" };
  const { data } = await db.from("ibkr_portfolios").select("from_date");
  const dates = (data ?? []).map((r) => String((r as { from_date: string | null }).from_date || "")).filter((d) => /^\d{8}$/.test(d)).sort();
  if (dates[0]) return { from: dates[0], source: "earliest saved portfolio" };
  return { from: `${new Date().getUTCFullYear() - 4}0101`, source: "IBKR retention (4 years)" };
}

export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("probe")) return NextResponse.json({ configured: configured() });
  return refresh(req);
}

export async function POST(req: NextRequest) {
  return refresh(req);
}

async function refresh(req: NextRequest) {
  const who = authorized(req);
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!configured()) {
    return NextResponse.json({ error: "IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID are not set on the server" }, { status: 500 });
  }
  const db = supabaseServer();
  if (!db) return NextResponse.json({ error: "Supabase is not configured on the server" }, { status: 500 });

  const name = process.env.IBKR_FLEX_PORTFOLIO_NAME || DEFAULT_NAME;
  const force = req.nextUrl.searchParams.get("force") === "1";

  const { data: rows, error: findErr } = await db
    .from("ibkr_portfolios").select("id,file_name").eq("name", name).order("created_at", { ascending: false }).limit(1);
  if (findErr) return NextResponse.json({ error: findErr.message }, { status: 500 });
  const existing = rows?.[0] as { id: string; file_name: string } | undefined;

  if (existing && who === "app" && !force) {
    const last = flexFileTime(existing.file_name);
    const age = last ? Date.now() - +last : Infinity;
    if (age < COOLDOWN_MS) {
      return NextResponse.json(
        { error: `Already refreshed ${Math.max(1, Math.round(age / 60000))} min ago — IBKR limits how often a query can run`, portfolioId: existing.id },
        { status: 429 },
      );
    }
  }

  try {
    const { from, source } = await resolveFrom(db);
    const windows = planWindows(from, todayYmd());
    if (windows.length > MAX_WINDOWS) {
      throw new Error(`${windows.length} yearly windows from ${from} is more than this route will fetch in one run — set IBKR_FLEX_FROM closer to the account's opening date`);
    }

    const token = process.env.IBKR_FLEX_TOKEN!;
    const queryId = process.env.IBKR_FLEX_QUERY_ID!;
    const responses: string[] = [];
    const skipped: string[] = [];
    for (let i = 0; i < windows.length; i++) {
      try {
        responses.push(await fetchWindow(token, queryId, windows[i]));
      } catch (e) {
        // 1003 "Statement is not available": nothing to report for that window,
        // which is what a window before the account opened looks like.
        if (e instanceof FlexError && e.code === "1003" && i < windows.length - 1) { skipped.push(windows[i].fd); continue; }
        throw e;
      }
    }

    const xml = stitchStatements(responses);
    const meta = extractMeta(xml);
    if (!meta.accountIds.length) throw new Error("IBKR returned no statements for the requested range");

    const row = {
      name,
      file_name: flexFileName(),
      xml_data: xml,
      account_id: meta.accountIds.join(" + "),
      account_alias: meta.alias,
      account_currency: meta.currency,
      from_date: meta.fromDate,
      to_date: meta.toDate,
      nav_ending: meta.navEnding,
    };

    let portfolioId: string;
    if (existing) {
      const { error } = await db.from("ibkr_portfolios").update(row).eq("id", existing.id);
      if (error) throw new Error(error.message);
      portfolioId = existing.id;
    } else {
      const { data, error } = await db.from("ibkr_portfolios").insert(row).select("id").single();
      if (error) throw new Error(error.message);
      portfolioId = (data as { id: string }).id;
    }

    return NextResponse.json({
      ok: true, portfolioId, via: who, fetchedAt: new Date().toISOString(),
      from, fromSource: source, windows: windows.length, skippedWindows: skipped,
      accounts: meta.accountIds, fromDate: meta.fromDate, toDate: meta.toDate, navEnding: meta.navEnding,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
