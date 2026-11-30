// Helpers for IBKR's Flex Web Service — the same Flex Query the user downloads by
// hand, fetched by URL with a token. Kept free of Next and Supabase so the API
// route stays thin and these can be exercised with plain node.
//
// Protocol (v3):
//   1. GET {FLEX_BASE}/SendRequest?t=TOKEN&q=QUERY_ID&v=3  → a ReferenceCode
//   2. GET {Url}/GetStatement?t=TOKEN&q=REFERENCE&v=3        → the statement XML,
//      or ErrorCode 1019 while IBKR is still generating it.

export const FLEX_BASE = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService";

export type FlexAck =
  | { status: "ok"; referenceCode: string; url: string }
  | { status: "error"; code: string; message: string };

export type FlexStatementStatus =
  | { status: "ok" }
  | { status: "pending"; code: string; message: string }
  | { status: "error"; code: string; message: string };

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`));
  return m ? m[1].trim() : null;
}

function attr(fragment: string, name: string): string | null {
  const m = fragment.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
}

/** Response to SendRequest: a reference code to poll, or an error. */
export function parseSendResponse(xml: string): FlexAck {
  const ref = tag(xml, "ReferenceCode");
  if (tag(xml, "Status") === "Success" && ref) {
    return { status: "ok", referenceCode: ref, url: tag(xml, "Url") || `${FLEX_BASE}/GetStatement` };
  }
  return {
    status: "error",
    code: tag(xml, "ErrorCode") || "?",
    message: tag(xml, "ErrorMessage") || "Unexpected response from IBKR",
  };
}

// Codes IBKR documents as "please try again shortly": generation in progress
// (1019), data not ready yet (1001, 1004–1009, 1021) and the per-token rate
// limit (1018: one request per second, ten per minute).
const RETRY_CODES = new Set(["1001", "1004", "1005", "1006", "1007", "1008", "1009", "1018", "1019", "1021"]);

export const isRetryCode = (code: string) => RETRY_CODES.has(code);

/** Response to GetStatement: the statement, "not ready yet", or an error. */
export function classifyStatement(xml: string): FlexStatementStatus {
  if (/<FlexQueryResponse[\s>]/.test(xml)) return { status: "ok" };
  const code = tag(xml, "ErrorCode") || "?";
  const message = tag(xml, "ErrorMessage") || "Unexpected response from IBKR";
  return { status: RETRY_CODES.has(code) ? "pending" : "error", code, message };
}

export interface FlexMeta {
  accountIds: string[];
  alias: string | null;
  currency: string | null;
  fromDate: string | null;
  toDate: string | null;
  /** Sum over accounts of the ending NAV of each account's latest statement. */
  navEnding: number | null;
}

/**
 * The handful of fields the portfolio list shows, pulled with regexes so the
 * server route can fill them without a DOM. The full parse still happens in the
 * browser with parseFlexXML.
 */
export function extractMeta(xml: string): FlexMeta {
  const latest = new Map<string, { toDate: string; ending: number | null }>();
  let fromDate: string | null = null;
  let toDate: string | null = null;

  for (const m of xml.matchAll(/<FlexStatement\b([^>]*)>([\s\S]*?)<\/FlexStatement>/g)) {
    const head = m[1];
    const body = m[2];
    const acct = attr(head, "accountId") || "?";
    const f = attr(head, "fromDate");
    const t = attr(head, "toDate");
    // yyyymmdd, so string order is date order
    if (f && (!fromDate || f < fromDate)) fromDate = f;
    if (t && (!toDate || t > toDate)) toDate = t;
    const nav = body.match(/<ChangeInNAV\b[^>]*>/);
    const ending = nav ? parseFloat(attr(nav[0], "endingValue") || "NaN") : NaN;
    const prev = latest.get(acct);
    if (t && (!prev || t > prev.toDate)) latest.set(acct, { toDate: t, ending: isFinite(ending) ? ending : null });
  }

  const endings = [...latest.values()].map((v) => v.ending);
  const navEnding = endings.length && endings.every((e) => e != null)
    ? endings.reduce((s, e) => s + (e as number), 0)
    : null;
  const info = xml.match(/<AccountInformation\b[^>]*>/)?.[0] || "";

  return {
    accountIds: [...latest.keys()],
    alias: attr(info, "acctAlias"),
    currency: attr(info, "currency"),
    fromDate,
    toDate,
    navEnding,
  };
}

/**
 * IBKR caps both a saved query's period and the fd/td override at 365 days, and
 * a rolling "last N days" window would eventually drop the account's opening
 * from view. So the history is requested as consecutive windows from a fixed
 * start date to today. Dates are yyyymmdd, inclusive on both ends.
 */
export function planWindows(fromYmd: string, toYmd: string, maxDays = 365): { fd: string; td: string }[] {
  const DAY = 86400000;
  const parse = (y: string) => new Date(Date.UTC(+y.slice(0, 4), +y.slice(4, 6) - 1, +y.slice(6, 8)));
  const fmt = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const end = parse(toYmd);
  const out: { fd: string; td: string }[] = [];
  for (let start = parse(fromYmd); start <= end; ) {
    const stop = new Date(Math.min(+start + (maxDays - 1) * DAY, +end));
    out.push({ fd: fmt(start), td: fmt(stop) });
    start = new Date(+stop + DAY);
  }
  return out;
}

/**
 * Merge several window responses into one document. The parser only looks at
 * FlexStatement elements, grouped by account and sorted by fromDate, so laying
 * the windows' statements side by side is exactly a longer export.
 */
export function stitchStatements(responses: string[]): string {
  const blocks: string[] = [];
  let root: string | null = null;
  for (const xml of responses) {
    root ??= xml.match(/<FlexQueryResponse\b[^>]*>/)?.[0] ?? null;
    for (const m of xml.matchAll(/<FlexStatement\b[^>]*>[\s\S]*?<\/FlexStatement>/g)) blocks.push(m[0]);
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    root ?? '<FlexQueryResponse type="AF">',
    `<FlexStatements count="${blocks.length}">`,
    ...blocks,
    "</FlexStatements>",
    "</FlexQueryResponse>",
    "",
  ].join("\n");
}

export const todayYmd = (d: Date = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, "");

const ymdToUtc = (y: string) => Date.UTC(+y.slice(0, 4), +y.slice(4, 6) - 1, +y.slice(6, 8));

/**
 * A window is safe to archive once its last day is at least `days` behind today:
 * IBKR posts late adjustments (dividend accruals, corrections) for a few days
 * after the fact, and an archived window is never fetched again.
 */
export function isSettled(td: string, today: string, days = 7): boolean {
  return (ymdToUtc(today) - ymdToUtc(td)) / 86400000 >= days;
}

/**
 * The top-level sections of a statement (direct children of each FlexStatement:
 * ChangeInNAV, OpenPositions, Trades, …). IBKR emits a configured section even
 * when it is empty, so comparing these tells whether an archived window predates
 * a section later added to the query.
 */
export function sectionNames(xml: string): string[] {
  const names = new Set<string>();
  for (const m of xml.matchAll(/<FlexStatement\b[^>]*>([\s\S]*?)<\/FlexStatement>/g)) {
    let depth = 0;
    for (const t of m[1].matchAll(/<(\/?)([A-Za-z][\w]*)\b[^>]*?(\/?)>/g)) {
      const [, closing, name, selfClosing] = t;
      if (closing) { depth--; continue; }
      if (depth === 0) names.add(name);
      if (!selfClosing) depth++;
    }
  }
  return [...names].sort();
}

/** Sections the live query produces that an archived window lacks. */
export const missingSections = (current: string[], archived: string[]): string[] =>
  current.filter((s) => !archived.includes(s));

// The auto-refreshed row's file name carries the fetch time, which the UI shows
// where an uploaded file's name would go — a "last refreshed" label for free.
export function flexFileName(d: Date = new Date()): string {
  return `flex_${d.toISOString().slice(0, 19).replace(/:/g, "-")}Z.xml`;
}
