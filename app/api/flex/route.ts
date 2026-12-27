import { NextRequest, NextResponse } from "next/server";
import { gzipSync, gunzipSync } from "zlib";
import {
  FLEX_BASE, parseSendResponse, classifyStatement, isRetryCode, flexFileName, planWindows, stitchStatements, todayYmd,
  isSettled, sectionNames, missingSections,
} from "@/lib/flex";
import {
  dbConfigured, findPortfolioByName, listPortfolios, insertPortfolio, updatePortfolio,
  getArchivedWindows, archiveWindow, windowKey,
} from "@/lib/db";
import { metaFromXml } from "@/lib/upload";

// Pulls the configured Flex Query from IBKR's Flex Web Service and stores the XML
// in the same ibkr_portfolios row the app already reads, so a refresh is exactly
// an upload without the download/upload round trip.
//
// IBKR caps any single request at 365 days and offers no "since inception"
// period, so the history is fetched as consecutive yearly windows from a fixed
// start date (see resolveFrom) to today and stitched into one document. The
// saved query's own Period setting is overridden and therefore irrelevant.
//
// Closed windows are archived in ibkr_flex_windows once settled and read from
// there afterwards, never from IBKR again. IBKR only serves the four previous
// calendar years, so without the archive the oldest year would silently fall off
// the history. An archived window that lacks a section the live query now has
// (one added to the query later) is fetched again while IBKR still has it.
//
//   GET  ?probe=1  → { configured, tokenExpires }  (the app uses it to decide whether to show the button)
//   GET            → cron path: needs "Authorization: Bearer <CRON_SECRET>", which
//                    Vercel adds on its own when CRON_SECRET is set on the project
//   GET ?ifStale=1 → back-up cron runs: skip when a run succeeded in the last 8h
//   POST           → the in-app button: same-origin only, with a cooldown
//   ?rebuild=1     → ignore the archive and fetch every window from IBKR again
//
// Env (server-side only — never NEXT_PUBLIC_): IBKR_FLEX_TOKEN, IBKR_FLEX_QUERY_ID,
// CRON_SECRET, DATABASE_URL; optional IBKR_FLEX_FROM (yyyymmdd), IBKR_FLEX_PORTFOLIO_NAME,
// IBKR_FLEX_TOKEN_EXPIRES (yyyy-mm-dd, for the in-app renewal reminder).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hobby allows up to 300s with fluid compute; several yearly windows fit in that.
export const maxDuration = 300;

const UA = "IBKR-Analysis/1.0 (Flex Web Service client)";
const COOLDOWN_MS = 10 * 60 * 1000;
const STALE_MS = 8 * 60 * 60 * 1000;
const DEFAULT_NAME = "IBKR · auto";
// Live fetches per run, at ~15–25s each, kept well inside maxDuration. Archived
// windows cost nothing, so only a first run over many years can come near this.
const MAX_FETCHES = 8;
// Days after a window's last day before it is archived (see isSettled).
const SETTLE_DAYS = 7;
// IBKR allows one request per second and ten per minute per token (error 1018).
const MIN_GAP_MS = 6500;

const configured = () => !!(process.env.IBKR_FLEX_TOKEN && process.env.IBKR_FLEX_QUERY_ID);

// Cron carries the secret. The browser button can't hold one, so it gets a weaker
// same-origin check plus the cooldown: enough to keep strangers from burning the
// IBKR rate limit with the token.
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

const prevYmd = (ymd: string) =>
  new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) - 86400000).toISOString().slice(0, 10).replace(/-/g, "");

const ymdDate = (y: string) => new Date(Date.UTC(+y.slice(0, 4), +y.slice(4, 6) - 1, +y.slice(6, 8)));
const daysIn = (fd: string, td: string) => Math.round((+ymdDate(td) - +ymdDate(fd)) / 86400000) + 1;
function prevTradingDay(ymd: string): string {
  let d = ymdDate(ymd);
  do { d = new Date(+d - 86400000); } while (!hasTradingDay(fmtYmd(d), fmtYmd(d)));
  return fmtYmd(d);
}
const fmtYmd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
// A weekday that isn't 25 December or 1 January (closed nearly everywhere).
function hasTradingDay(fd: string, td: string): boolean {
  for (let d = ymdDate(fd); d <= ymdDate(td); d = new Date(+d + 86400000)) {
    const md = d.toISOString().slice(5, 10);
    if (d.getUTCDay() % 6 !== 0 && md !== "12-25" && md !== "01-01") return true;
  }
  return false;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FlexError extends Error {
  constructor(public code: string, public detail: string) { super(`IBKR ${code}: ${detail}`); }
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

// IBKR's "try again shortly" (1001 and kin, see RETRY_CODES) can come back from
// SendRequest itself or last through every poll of one reference: start over
// with a fresh request, waiting longer each time, while the run has time left.
const RETRY_WAITS_MS = [15000, 30000, 45000, 60000];
const RUN_BUDGET_MS = 270 * 1000; // inside maxDuration (300 s), with room to stitch and save
const ATTEMPT_MS = 65 * 1000;
let runStarted = 0;

async function fetchWindow(token: string, queryId: string, w: { fd: string; td: string }, newest = false): Promise<string> {
  // The newest window: IBKR can refuse the last day or two for a while (1001)
  // when its statements for them aren't ready, around holidays especially.
  // Before waiting it out, try ending one, two, three trading days earlier:
  // data up to a few days ago beats none, and the next run fills the rest.
  if (newest) {
    let td = w.td;
    for (let step = 0; step < 4 && td >= w.fd; step++) {
      try {
        return await fetchWindowOnce(token, queryId, { fd: w.fd, td });
      } catch (e) {
        const transient = e instanceof FlexError ? isRetryCode(e.code) : e instanceof PendingTooLong;
        if (!transient) throw e;
      }
      td = prevTradingDay(td);
      await sleep(5000);
    }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchWindowOnce(token, queryId, w);
    } catch (e) {
      const transient = e instanceof FlexError ? isRetryCode(e.code) : e instanceof PendingTooLong;
      const wait = RETRY_WAITS_MS[attempt];
      // one more attempt can itself take ~60s (request + 8 paced polls)
      if (!transient || wait == null || Date.now() - runStarted + wait + ATTEMPT_MS > RUN_BUDGET_MS) {
        if (transient && e instanceof FlexError) {
          throw new FlexError(e.code, `${e.detail} (period ${w.fd}–${w.td}, still failing after ${attempt + 1} tries over ${Math.round((Date.now() - runStarted) / 1000)}s — IBKR's side; the next scheduled run will try again)`);
        }
        throw e;
      }
      await sleep(wait);
    }
  }
}

class PendingTooLong extends Error {}

async function fetchWindowOnce(token: string, queryId: string, w: { fd: string; td: string }): Promise<string> {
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
  throw new PendingTooLong(`IBKR had not finished generating ${w.fd}–${w.td} after ~50s — try again in a minute`);
}

// Where the history starts. Explicit setting first; otherwise the earliest start
// of any portfolio already saved (the user's own full export, or this row from an
// earlier run); otherwise as far back as IBKR keeps data — the four previous
// calendar years. Windows before the account existed come back as "statement
// not available" and are skipped.
async function resolveFrom(): Promise<{ from: string; source: string }> {
  const env = process.env.IBKR_FLEX_FROM;
  if (env && /^\d{8}$/.test(env)) return { from: env, source: "IBKR_FLEX_FROM" };
  const dates = (await listPortfolios()).map((r) => r.from_date || "").filter((d) => /^\d{8}$/.test(d)).sort();
  if (dates[0]) return { from: dates[0], source: "earliest saved portfolio" };
  return { from: `${new Date().getUTCFullYear() - 4}0101`, source: "IBKR retention (4 years)" };
}

export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("probe")) {
    // The token's expiry is not something IBKR reports: IBKR_FLEX_TOKEN_EXPIRES
    // (yyyy-mm-dd), set by hand with the token, drives the in-app reminder.
    const exp = (process.env.IBKR_FLEX_TOKEN_EXPIRES || "").trim();
    return NextResponse.json({
      configured: configured() && dbConfigured(),
      tokenExpires: /^\d{4}-\d{2}-\d{2}$/.test(exp) ? exp : null,
    });
  }
  return refresh(req);
}

export async function POST(req: NextRequest) {
  return refresh(req);
}

async function refresh(req: NextRequest) {
  runStarted = Date.now();
  const who = authorized(req);
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!configured()) {
    return NextResponse.json({ error: "IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID are not set on the server" }, { status: 500 });
  }
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set on the server" }, { status: 500 });

  const name = process.env.IBKR_FLEX_PORTFOLIO_NAME || DEFAULT_NAME;
  const force = req.nextUrl.searchParams.get("force") === "1";

  try {
    const existing = await findPortfolioByName(name);

    // The later daily runs are back-ups for a failed first one: nothing to do
    // when a run already succeeded in the last hours.
    if (existing && req.nextUrl.searchParams.get("ifStale") === "1") {
      const age = Date.now() - Date.parse(existing.updated_at);
      if (isFinite(age) && age < STALE_MS) {
        return NextResponse.json({ ok: true, skipped: `refreshed ${Math.round(age / 60000)} min ago`, portfolioId: existing.id });
      }
    }
    if (existing && who === "app" && !force) {
      const age = Date.now() - Date.parse(existing.updated_at);
      if (isFinite(age) && age < COOLDOWN_MS) {
        return NextResponse.json(
          { error: `Already refreshed ${Math.max(1, Math.round(age / 60000))} min ago — IBKR limits how often a query can run`, portfolioId: existing.id },
          { status: 429 },
        );
      }
    }

    const { from, source } = await resolveFrom();
    const today = todayYmd();
    // Up to yesterday: a Flex statement is end-of-day data, and asking for a
    // business day that hasn't closed yet makes IBKR answer 1001 "could not be
    // generated" (weekends worked, Monday didn't). Nothing is lost: the latest
    // data IBKR has is always the previous business day.
    // A trailing window with no trading day in it (a weekend, Christmas) has
    // nothing to report, and IBKR answers it with 1001 rather than an empty
    // statement: it happens on the day the 365-day windows roll over.
    const windows = planWindows(from, prevYmd(today)).filter((w, i, all) => i < all.length - 1 || hasTradingDay(w.fd, w.td));

    const token = process.env.IBKR_FLEX_TOKEN!;
    const queryId = process.env.IBKR_FLEX_QUERY_ID!;
    const rebuild = req.nextUrl.searchParams.get("rebuild") === "1";
    const archive = rebuild ? new Map() : await getArchivedWindows(queryId);

    const results: (string | null)[] = windows.map(() => null);
    const fromArchive: string[] = [];
    const archived: string[] = [];
    const skipped: string[] = [];
    // Sections of the newest live window: the reference an archived window is
    // compared against to spot a section added to the query since.
    let reference: string[] | null = null;
    let fetches = 0;

    const live = async (w: { fd: string; td: string }, newest = false) => {
      if (fetches >= MAX_FETCHES) {
        throw new Error(`More than ${MAX_FETCHES} windows to fetch in one run — run it again to continue; archived windows are kept`);
      }
      fetches++;
      return fetchWindow(token, queryId, w, newest);
    };
    const keep = async (w: { fd: string; td: string }, xml: string, sections: string[]) => {
      await archiveWindow(queryId, w.fd, w.td, gzipSync(Buffer.from(xml, "utf8")), sections);
      archived.push(w.fd);
    };

    // Newest first: the live current window sets the reference before any
    // archived window is checked against it.
    for (let i = windows.length - 1; i >= 0; i--) {
      const w = windows[i];
      const settled = isSettled(w.td, today, SETTLE_DAYS);
      const hit = settled ? archive.get(windowKey(w.fd, w.td)) : undefined;

      if (hit) {
        const missing = reference ? missingSections(reference, hit.sections) : [];
        if (!missing.length) {
          results[i] = gunzipSync(hit.xmlGz).toString("utf8");
          fromArchive.push(w.fd);
          continue;
        }
        try {
          const xml = await live(w);
          results[i] = xml;
          await keep(w, xml, sectionNames(xml));
        } catch (e) {
          // IBKR no longer has it (past its retention), or a transient failure.
          // Keep the archived copy, and record the current sections so a window
          // that can't be improved isn't retried on every run.
          if (e instanceof Error && e.message.startsWith("More than")) throw e;
          results[i] = gunzipSync(hit.xmlGz).toString("utf8");
          fromArchive.push(w.fd);
          await archiveWindow(queryId, w.fd, w.td, hit.xmlGz, reference ?? hit.sections);
        }
        continue;
      }

      try {
        const xml = await live(w, i === windows.length - 1);
        results[i] = xml;
        const sections = sectionNames(xml);
        reference ??= sections;
        // never the newest window: it may have been cut short (see fetchWindow)
        if (settled && i < windows.length - 1) await keep(w, xml, sections);
      } catch (e) {
        // 1003 "Statement is not available": nothing to report for that window —
        // before the account opened, or a window that began today.
        if (e instanceof FlexError && e.code === "1003") { skipped.push(w.fd); continue; }
        // The newest window only a few days long and IBKR still busy with it:
        // save everything up to the window before, rather than nothing; the
        // next run picks the last days up.
        if (i === windows.length - 1 && i > 0 && e instanceof FlexError && isRetryCode(e.code) && daysIn(w.fd, w.td) <= 7) {
          skipped.push(w.fd); continue;
        }
        throw e;
      }
    }

    const responses = results.filter((r): r is string => r != null);
    if (!responses.length) throw new Error("IBKR returned no statements for the requested range");
    const xml = stitchStatements(responses);
    const meta = metaFromXml(xml, name, flexFileName());
    const xmlGz = gzipSync(Buffer.from(xml, "utf8"));

    let portfolioId: string;
    if (existing) {
      await updatePortfolio(existing.id, meta, xmlGz);
      portfolioId = existing.id;
    } else {
      portfolioId = await insertPortfolio(meta, xmlGz);
    }

    return NextResponse.json({
      ok: true, portfolioId, via: who, fetchedAt: new Date().toISOString(),
      from, fromSource: source, windows: windows.length, liveFetches: fetches,
      fromArchive, newlyArchived: archived, skippedWindows: skipped,
      accounts: meta.account_id, fromDate: meta.from_date, toDate: meta.to_date, navEnding: meta.nav_ending,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // An expired or revoked Flex token stops every refresh, the daily one included,
    // until a new one is set: say how, rather than echo IBKR's one-liner.
    const token = /IBKR (1012|1015)\b/.test(msg);
    return NextResponse.json({
      error: token
        ? `${msg} — generate a new Flex Web Service token in IBKR (Performance & Reports → Flex Queries → Flex Web Service Configuration ⚙ — the ⚙ guide in the app shows each step), `
          + "put it in IBKR_FLEX_TOKEN on Vercel and redeploy. Until then the data stays at the last successful sync."
        : msg,
    }, { status: 502 });
  }
}
