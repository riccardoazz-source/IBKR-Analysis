// What a holding is actually exposed to, as opposed to its wrapper type: an
// option-income ETF on JEPQ is Nasdaq exposure, one on BITO or MSTR is crypto, a
// "silver yield" ETP is silver. IBKR's subCategory only says ETF/REIT/COMMON.
//
// Rules read the symbol and IBKR description; anything they can't place falls
// back by asset class. The user can override any holding, keyed by ISIN (symbol
// when there is none), so a new purchase is classified on arrival and corrected
// once if the guess is wrong.

export const EXPOSURES = [
  "US tech / Nasdaq-100",
  "US large cap / S&P 500",
  "US equities",
  "Global equities",
  "European equities",
  "Emerging markets",
  "Crypto",
  "Gold",
  "Silver",
  "Commodities & energy",
  "Government bonds",
  "Corporate & other bonds",
  "Cash & money market",
  "Real estate (REITs)",
  "Mortgage REITs",
  "Single stocks",
  "Other",
] as const;

const PALETTE: Record<string, string> = {
  "US tech / Nasdaq-100": "#7c3aed",
  "US large cap / S&P 500": "#2563eb",
  "US equities": "#0284c7",
  "Global equities": "#0891b2",
  "European equities": "#0d9488",
  "Emerging markets": "#65a30d",
  "Crypto": "#ea580c",
  "Gold": "#ca8a04",
  "Silver": "#94a3b8",
  "Commodities & energy": "#78350f",
  "Government bonds": "#15803d",
  "Corporate & other bonds": "#4d7c0f",
  "Cash & money market": "#6b7280",
  "Real estate (REITs)": "#db2777",
  "Mortgage REITs": "#be185d",
  "Single stocks": "#1e40af",
  "Other": "#9ca3af",
};
const EXTRA = ["#c026d3", "#dc2626", "#16a34a", "#d97706", "#0f766e", "#9333ea"];

/** Stable colour per exposure; custom labels get one derived from their name. */
export function exposureColor(name: string): string {
  if (PALETTE[name]) return PALETTE[name];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return EXTRA[h % EXTRA.length];
}

// Order matters: the first match wins, so the narrow underlyings come before the
// broad indices (a Nasdaq-listed bitcoin fund is crypto, not Nasdaq).
const RULES: [string, RegExp][] = [
  ["Crypto", /BITCOIN|\bBTC\b|CRYPTO|ETHER(EUM)?\b|\bETH\b|\bMSTR\b|MICROSTRATEGY|STRATEGY INC|\bCOIN(BASE)?\b|BLOCKCHAIN|\bBITO\b|SOLANA|\bXRP\b/],
  ["Silver", /SILVER|\bSLV\b/],
  ["Gold", /\bGOLD\b|\bGLD\b|BULLION/],
  ["Commodities & energy", /CRUDE|\bOIL\b|\bWTI\b|BRENT|NATURAL GAS|COMMODIT|COPPER|URANIUM/],
  ["Cash & money market", /MONEY MARKET|\bT-?BILLS?\b|TREASURY BILL|ULTRA ?SHORT|OVERNIGHT|\bSOFR\b|\bESTR\b|\b0-[13] ?M/],
  ["Government bonds", /TREAS|\bTRES\b|\bTRSRY\b|\bGILTS?\b|\bGOVT\b|GOVERNMENT|SOVEREIGN|\bBUNDS?\b|\bBTP\b|\bTIPS\b|\bOAT\b/],
  ["Corporate & other bonds", /BOND|\bBD\b|CPBD|AGGREGATE|HIGH YIELD|\bHY\b|FIXED INCOME|\bAGG\b/],
  ["Mortgage REITs", /MORTGAGE|\bAGNC\b|ANNALY|\bNLY\b|ARMOUR RES|TWO HARBORS|DYNEX|ORCHID ISLAND/],
  ["Real estate (REITs)", /\bREIT\b|REAL ESTATE|PROPERT/],
  ["US tech / Nasdaq-100", /NASDAQ|\bNDX\b|\bQQQM?\b|\bTECH|SEMICONDUCT|MAGNIFICENT|\bMAG ?7\b|\bFANG/],
  ["US large cap / S&P 500", /S\s*&\s*P|S&AMP;P|\bSPX\b|\bSPY\b|\b500\b/],
  ["Emerging markets", /EMERGING|\bEM\b|\bEMIM\b|CHINA|INDIA/],
  ["European equities", /EUROPE|EURO ?STOXX|\bSTOXX|\bDAX\b|FTSE 100|\bMIB\b|\bCAC\b/],
  ["Global equities", /WORLD|GLOBAL|\bACWI\b|ALL[- ]?WORLD|\bMSCI\b/],
  ["US equities", /\bUS\b|U\.S\.|AMERICA|RUSSELL|DOW JONES|\bDJIA\b|TOTAL MARKET/],
];

export interface Classifiable {
  symbol: string;
  isin?: string;
  description?: string;
  assetClass?: string;
  subCategory?: string;
}

export type ExposureSource = "override" | "rule" | "fallback";

// A stored exposure may carry a subcategory: "Crypto › Bitcoin".
export const SUB_SEP = " › ";

export function splitExposure(exposure: string): { parent: string; sub: string | null } {
  const i = exposure.indexOf(SUB_SEP);
  return i < 0 ? { parent: exposure, sub: null } : { parent: exposure.slice(0, i), sub: exposure.slice(i + SUB_SEP.length) || null };
}

export const joinExposure = (parent: string, sub: string | null | undefined) =>
  sub && sub.trim() ? `${parent}${SUB_SEP}${sub.trim()}` : parent;

export const exposureKey = (p: Classifiable) => (p.isin || p.symbol).toUpperCase();

export function classify(p: Classifiable, overrides: Record<string, string> = {}): { exposure: string; source: ExposureSource } {
  const o = overrides[exposureKey(p)];
  if (o) return { exposure: o, source: "override" };
  const text = `${p.symbol} ${p.description ?? ""} ${p.subCategory === "REIT" ? "REIT" : ""}`.toUpperCase();
  for (const [exposure, re] of RULES) if (re.test(text)) return { exposure, source: "rule" };
  const sub = (p.subCategory || "").toUpperCase();
  const cls = (p.assetClass || "").toUpperCase();
  if (cls === "STK" && (sub === "COMMON" || sub === "ADR" || sub === "")) return { exposure: "Single stocks", source: "fallback" };
  return { exposure: "Other", source: "fallback" };
}
