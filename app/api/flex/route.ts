import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  FLEX_BASE, parseSendResponse, classifyStatement, extractMeta, flexFileName, flexFileTime,
} from "@/lib/flex";

// Pulls the configured Flex Query from IBKR's Flex Web Service and stores the XML
// in the same ibkr_portfolios row the app already reads, so a refresh is exactly
// an upload without the download/upload round trip.
//
//   GET  ?probe=1  → { configured }  (the app uses it to decide whether to show the button)
//   GET            → cron path: needs "Authorization: Bearer <CRON_SECRET>", which
//                    Vercel adds on its own when CRON_SECRET is set on the project
//   POST           → the in-app button: same-origin only, with a cooldown
//
// Env (server-side only — never NEXT_PUBLIC_): IBKR_FLEX_TOKEN, IBKR_FLEX_QUERY_ID,
// CRON_SECRET; optional IBKR_FLEX_PORTFOLIO_NAME, SUPABASE_SERVICE_ROLE_KEY.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Statement generation for a multi-year query can take well over the 10s default.
export const maxDuration = 60;

const UA = "IBKR-Analysis/1.0 (Flex Web Service client)";
const COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_NAME = "IBKR · auto";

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

async function ibkrGet(url: string): Promise<string> {
  const r = await fetch(url, { headers: { "User-Agent": UA }, cache: "no-store" });
  if (!r.ok) throw new Error(`IBKR responded HTTP ${r.status}`);
  return r.text();
}

async function fetchStatement(token: string, queryId: string): Promise<string> {
  const t = encodeURIComponent(token);
  const ack = parseSendResponse(await ibkrGet(`${FLEX_BASE}/SendRequest?t=${t}&q=${encodeURIComponent(queryId)}&v=3`));
  if (ack.status !== "ok") throw new Error(`IBKR ${ack.code}: ${ack.message}`);

  // IBKR allows ten requests per minute per token (error 1018 beyond that), so
  // poll slowly: with the SendRequest above this is at most 7 calls in ~45s,
  // which also keeps the whole thing inside the function's 60s budget.
  const url = `${ack.url}?q=${encodeURIComponent(ack.referenceCode)}&t=${t}&v=3`;
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(attempt === 0 ? 5000 : 7000);
    const xml = await ibkrGet(url);
    const res = classifyStatement(xml);
    if (res.status === "ok") return xml;
    if (res.status === "error") throw new Error(`IBKR ${res.code}: ${res.message}`);
    // pending: still generating, or rate-limited — wait and ask again
  }
  throw new Error("IBKR had not finished generating the statement after ~45s — try again in a minute");
}

function supabaseServer() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && key ? createClient(url, key) : null;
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
    const xml = await fetchStatement(process.env.IBKR_FLEX_TOKEN!, process.env.IBKR_FLEX_QUERY_ID!);
    const meta = extractMeta(xml);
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
      accounts: meta.accountIds, fromDate: meta.fromDate, toDate: meta.toDate, navEnding: meta.navEnding,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
