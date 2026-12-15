// IBKR Analysis · upcoming dividends — a Home Screen widget for Scriptable (iOS).
//
// 1. Install "Scriptable" from the App Store.
// 2. In Scriptable: + (new script), paste all of this, name it "Dividends".
// 3. Home Screen: hold → Edit → + → Scriptable → pick a size → Add Widget.
// 4. Hold the widget → Edit Widget → Script: "Dividends".
//    Optional Parameter: "gross" to show gross amounts instead of net.
//
// Same figures as the app's Dividends forecast tab. iOS decides how often a
// widget refreshes (roughly every 15–60 min); the app's data is the previous
// business day's close.

const APP = "https://ibkr-analysis-five.vercel.app";
const API = `${APP}/api/widget`;

const C = {
  bg: Color.dynamic(new Color("#ffffff"), new Color("#1c1c1e")),
  text: Color.dynamic(new Color("#111827"), new Color("#ffffff")),
  sub: Color.dynamic(new Color("#6b7280"), new Color("#98989f")),
  line: Color.dynamic(new Color("#e5e7eb"), new Color("#2c2c2e")),
  amount: Color.dynamic(new Color("#d97706"), new Color("#f5b74f")),
  declared: new Color("#16a34a"),
  due: new Color("#dc2626"),
  estimated: Color.dynamic(new Color("#9ca3af"), new Color("#636366")),
};

const family = config.widgetFamily || "large";
const gross = String(args.widgetParameter || "").toLowerCase().includes("gross");

// ---- data: from the app, or the last copy saved on the phone when offline ----
const fm = FileManager.local();
const cachePath = fm.joinPath(fm.documentsDirectory(), "ibkr-dividends.json");

async function load() {
  try {
    const req = new Request(API);
    req.timeoutInterval = 25;
    const json = await req.loadJSON();
    if (!json || !Array.isArray(json.items)) throw new Error(json && json.error ? json.error : "bad answer");
    fm.writeString(cachePath, JSON.stringify(json));
    return { json, offline: false };
  } catch (e) {
    if (fm.fileExists(cachePath)) return { json: JSON.parse(fm.readString(cachePath)), offline: true };
    return { error: String(e && e.message ? e.message : e) };
  }
}

// ---- formatting ----
function money(v, ccy) {
  try {
    return new Intl.NumberFormat("it-IT", { style: "currency", currency: ccy, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v);
  } catch (_) {
    return `${v.toFixed(2)} ${ccy}`;
  }
}

function localYmd(d) {
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

function daysUntil(ymd) {
  const a = new Date(`${localYmd(new Date())}T12:00:00`);
  const b = new Date(`${ymd}T12:00:00`);
  return Math.round((b - a) / 86400000);
}

function whenText(it) {
  if (it.status === "due") return "overdue";
  const n = daysUntil(it.pay);
  if (n < 0) return "paying";
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return `in ${n} days`;
}

// ---- layout ----
const ROWS = { small: 3, medium: 4, large: 7, extraLarge: 7 };
const compact = family === "small";
const oneLine = family === "medium";

function header(w, json, offline) {
  const h = w.addStack();
  h.centerAlignContent();
  const t = h.addText("Dividends");
  t.font = Font.boldSystemFont(compact ? 13 : 15);
  t.textColor = C.text;
  h.addSpacer();
  if (!compact && json) {
    const in30 = json.items.filter((i) => daysUntil(i.pay) <= 30).reduce((s, i) => s + (gross ? i.gross : i.net), 0);
    const s = h.addText(`${offline ? "offline · " : ""}30d ${money(in30, json.currency)}${gross ? " gross" : ""}`);
    s.font = Font.mediumSystemFont(11);
    s.textColor = C.sub;
  }
}

function dotText(stack, it, size) {
  const d = stack.addText(it.status === "estimated" ? "○ " : "● ");
  d.font = Font.systemFont(size);
  d.textColor = C[it.status] || C.estimated;
}

function amountText(it) {
  return `${it.status === "estimated" ? "~" : ""}${money(gross ? it.gross : it.net, it.ccy)}`;
}

function separator(w, last) {
  if (last) return;
  w.addSpacer(oneLine ? 5 : 6);
  if (compact) return;
  const l = w.addStack();
  l.size = new Size(0, 0.5);
  l.backgroundColor = C.line;
  l.addSpacer();
  w.addSpacer(oneLine ? 5 : 6);
}

// Medium: one line per payment — symbol, name, then when and how much.
function rowOneLine(w, it, last) {
  const r = w.addStack();
  r.centerAlignContent();
  dotText(r, it, 8);
  const s = r.addText(it.symbol);
  s.font = Font.semiboldSystemFont(14);
  s.textColor = C.text;
  r.addSpacer(6);
  const n = r.addText(it.name);
  n.font = Font.systemFont(12);
  n.textColor = C.sub;
  n.lineLimit = 1;
  r.addSpacer();
  r.addSpacer(8);
  const when = r.addText(whenText(it));
  when.font = Font.systemFont(13);
  when.textColor = it.status === "due" ? C.due : C.text;
  r.addSpacer(8);
  const amt = r.addText(amountText(it));
  amt.font = Font.mediumSystemFont(13);
  amt.textColor = C.amount;
  separator(w, last);
}

// Large and small: two lines, as in a list — symbol over name, when over amount.
function rowTwoLines(w, it, last) {
  const r = w.addStack();
  r.centerAlignContent();

  const left = r.addStack();
  left.layoutVertically();
  const sym = left.addStack();
  sym.centerAlignContent();
  dotText(sym, it, compact ? 8 : 9);
  const s = sym.addText(it.symbol);
  s.font = Font.semiboldSystemFont(compact ? 13 : 15);
  s.textColor = C.text;
  s.lineLimit = 1;
  if (!compact) {
    const n = left.addText(it.name);
    n.font = Font.systemFont(12);
    n.textColor = C.sub;
    n.lineLimit = 1;
  }

  r.addSpacer();

  const right = r.addStack();
  right.layoutVertically();
  const rt = right.addStack();
  rt.addSpacer();
  const when = rt.addText(whenText(it));
  when.font = Font.systemFont(compact ? 11 : 14);
  when.textColor = it.status === "due" ? C.due : C.text;
  const rb = right.addStack();
  rb.addSpacer();
  const amt = rb.addText(amountText(it));
  amt.font = Font.mediumSystemFont(compact ? 11 : 14);
  amt.textColor = C.amount;
  separator(w, last);
}

function footer(w, json) {
  w.addSpacer();
  const f = w.addStack();
  const legend = f.addText(compact || oneLine ? "" : "● declared   ○ ~ estimated");
  legend.font = Font.systemFont(9);
  legend.textColor = C.sub;
  f.addSpacer();
  // IBKR's figures are end-of-day: "close" is the last market day they cover.
  // The time is when this widget last redrew, which also moves the day counts.
  const day = json.statementTo ? new Date(`${json.statementTo}T12:00:00`) : null;
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const t = f.addText(`${day ? `close ${day.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ` : ""}${hm}`);
  t.font = Font.systemFont(9);
  t.textColor = C.sub;
}

async function build() {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.url = APP;
  w.setPadding(compact ? 12 : 14, compact ? 12 : 16, compact ? 10 : 12, compact ? 12 : 16);
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);

  const { json, offline, error } = await load();
  header(w, json, offline);
  w.addSpacer(compact || oneLine ? 6 : 10);

  if (error) {
    const e = w.addText(`Couldn't load: ${error}`);
    e.font = Font.systemFont(11);
    e.textColor = C.due;
    w.addSpacer();
    return w;
  }
  const items = json.items.filter((i) => i.status === "due" || daysUntil(i.pay) >= 0).slice(0, ROWS[family] || 7);
  if (!items.length) {
    const e = w.addText("No dividends in the next 90 days");
    e.font = Font.systemFont(12);
    e.textColor = C.sub;
  }
  items.forEach((it, i) => (oneLine ? rowOneLine : rowTwoLines)(w, { ...it, ccy: json.currency }, i === items.length - 1));
  footer(w, json);
  return w;
}

const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentLarge();
Script.complete();
