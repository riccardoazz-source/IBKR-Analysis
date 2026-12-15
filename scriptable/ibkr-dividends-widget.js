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

const dyn = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const C = {
  bg: dyn("#ffffff", "#0e0e10"),
  text: dyn("#111111", "#ffffff"),
  sub: dyn("#6e6e73", "#8e8e93"),
  line: dyn("#e5e5ea", "#1f1f22"),
  amount: dyn("#c77700", "#f0a23b"),
  declared: dyn("#1f9d4d", "#30d158"),
  estimated: dyn("#007aff", "#64a8ff"),
  due: dyn("#d70015", "#ff453a"),
  up: dyn("#1f9d4d", "#30d158"),
  down: dyn("#d70015", "#ff453a"),
  same: dyn("#8e8e93", "#8e8e93"),
};

const family = config.widgetFamily || "large";
const gross = String(args.widgetParameter || "").toLowerCase().includes("gross");
const amountOf = (x) => (gross ? x.gross : x.net);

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
    return new Intl.NumberFormat("it-IT", { style: "currency", currency: ccy, maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 }).format(v);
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

const ARROW = { up: "▲", down: "▼", same: "=" };
const monthName = (key, style) => new Date(`${key}-15T12:00:00`).toLocaleDateString("en-GB", { month: style });

// ---- layout ----
const ROWS = { small: 3, medium: 4, large: 8, extraLarge: 8 };
const compact = family === "small";
const oneLine = family === "medium";
const F = compact
  ? { title: 12, sym: 12, name: 10, when: 10, amt: 11, dot: 7, arrow: 7, gap: 4 }
  : { title: 14, sym: 13, name: 10.5, when: 12, amt: 12.5, dot: 7, arrow: 8, gap: oneLine ? 4 : 5 };

// Only names shrink (with "…") when a row runs out of room.
function text(stack, s, size, color, weight, shrink) {
  const t = stack.addText(s);
  t.font = weight === "bold" ? Font.boldSystemFont(size) : weight === "semibold" ? Font.semiboldSystemFont(size)
    : weight === "medium" ? Font.mediumSystemFont(size) : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit = 1;
  if (!shrink) t.minimumScaleFactor = 1;
  return t;
}

// "Dec 412 € ▲ 8%": this month (received + still to come) against last month.
function header(w, json, offline) {
  const h = w.addStack();
  h.centerAlignContent();
  text(h, "Dividends", F.title, C.text, "bold");
  h.addSpacer();
  if (!json) return;
  if (offline) text(h, "offline · ", 9, C.sub);
  const m = json.month;
  if (!m) return;
  const cur = amountOf(m);
  const prev = gross ? m.prevGross : m.prevNet;
  text(h, `${monthName(m.key, "short")} `, compact ? 9.5 : 11, C.sub, "medium");
  text(h, money(cur, json.currency), compact ? 10 : 11.5, C.text, "semibold");
  if (prev > 0) {
    const pct = (cur / prev - 1) * 100;
    const dir = Math.abs(pct) < 0.5 ? "same" : pct > 0 ? "up" : "down";
    text(h, ` ${ARROW[dir]}`, F.arrow, C[dir]);
    if (!compact && dir !== "same") text(h, ` ${Math.abs(pct).toFixed(0)}%`, 10.5, C[dir], "medium");
  }
  // The month's total is what has come in plus what is still due in it.
  if (!compact && !oneLine && m.receivedNet != null) {
    const got = gross ? m.receivedGross ?? m.receivedNet : m.receivedNet;
    const b = w.addStack();
    b.addSpacer();
    text(b, `${money(got, json.currency)} received + ${money(cur - got, json.currency)} to come · vs ${monthName(m.prevKey, "short")} ${money(prev, json.currency)}`, 9, C.sub);
  }
}

function dot(stack, it) {
  text(stack, it.status === "estimated" ? "○" : "●", F.dot, C[it.status] || C.estimated);
  stack.addSpacer(4);
}

// "▲ 94,75 €": the arrow compares the payment per share with the holding's previous one.
function amount(stack, it, ccy) {
  if (it.change) {
    text(stack, ARROW[it.change], F.arrow, C[it.change]);
    stack.addSpacer(3);
  }
  text(stack, `${it.status === "estimated" ? "~" : ""}${money(amountOf(it), ccy)}`, F.amt, C.amount, "medium");
}

function separator(w) {
  w.addSpacer(F.gap);
  if (!compact) {
    const l = w.addStack();
    l.size = new Size(0, 0.5);
    l.backgroundColor = C.line;
    l.addSpacer();
    w.addSpacer(F.gap);
  }
}

// Where a new month starts: "JANUARY ─────────".
function monthDivider(w, key, first) {
  if (!first) w.addSpacer(F.gap + 1);
  const d = w.addStack();
  d.centerAlignContent();
  text(d, monthName(key, compact ? "short" : "long").toUpperCase(), compact ? 8 : 9, C.amount, "semibold");
  d.addSpacer(6);
  const l = d.addStack();
  l.size = new Size(0, 1);
  l.backgroundColor = C.amount;
  l.addSpacer();
  w.addSpacer(F.gap + 1);
}

// Medium: one line per payment.
function rowOneLine(w, it, ccy) {
  const r = w.addStack();
  r.centerAlignContent();
  dot(r, it);
  text(r, it.symbol, F.sym, C.text, "semibold");
  r.addSpacer(6);
  text(r, it.name, F.name, C.sub, null, true);
  r.addSpacer();
  r.addSpacer(6);
  text(r, whenText(it), F.when, it.status === "due" ? C.due : C.text);
  r.addSpacer(8);
  amount(r, it, ccy);
}

// Large and small: symbol over name, when over amount.
function rowTwoLines(w, it, ccy) {
  const r = w.addStack();
  r.centerAlignContent();

  const left = r.addStack();
  left.layoutVertically();
  const sym = left.addStack();
  sym.centerAlignContent();
  dot(sym, it);
  text(sym, it.symbol, F.sym, C.text, "semibold");
  if (!compact) text(left, it.name, F.name, C.sub, null, true);

  r.addSpacer();

  const right = r.addStack();
  right.layoutVertically();
  const rt = right.addStack();
  rt.addSpacer();
  text(rt, whenText(it), F.when, it.status === "due" ? C.due : C.text);
  const rb = right.addStack();
  rb.centerAlignContent();
  rb.addSpacer();
  amount(rb, it, ccy);
}

function footer(w, json) {
  w.addSpacer();
  const f = w.addStack();
  f.centerAlignContent();
  if (!compact && !oneLine) {
    text(f, "●", 7, C.declared);
    text(f, " declared   ", 9, C.sub);
    text(f, "○", 7, C.estimated);
    text(f, " ~ estimated   ", 9, C.sub);
    text(f, "▲▼", 7, C.sub);
    text(f, " vs previous", 9, C.sub);
  }
  f.addSpacer();
  // IBKR's figures are end-of-day: "close" is the last market day they cover.
  // The time is when this widget last redrew, which also moves the day counts.
  const day = json.statementTo ? new Date(`${json.statementTo}T12:00:00`) : null;
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  text(f, `${day && !compact ? `close ${day.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ` : ""}${hm}`, 9, C.sub);
}

async function build() {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.url = APP;
  w.setPadding(compact ? 12 : 13, compact ? 12 : 15, compact ? 10 : 11, compact ? 12 : 15);
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);

  const { json, offline, error } = await load();
  header(w, json, offline);
  w.addSpacer(compact || oneLine ? 6 : 8);

  if (error) {
    text(w, `Couldn't load: ${error}`, 11, C.due);
    w.addSpacer();
    return w;
  }
  let items = json.items.filter((i) => i.status === "due" || daysUntil(i.pay) >= 0).slice(0, ROWS[family] || 8);
  // a month divider takes about the room of a row's gap: make space for it
  const months = new Set(items.map((i) => i.pay.slice(0, 7)));
  if (months.size > 1 && items.length > 3) items = items.slice(0, items.length - 1);
  if (!items.length) text(w, "No dividends in the next 90 days", 12, C.sub);
  const cur = json.month ? json.month.key : localYmd(new Date()).slice(0, 7);
  items.forEach((it, i) => {
    const k = it.pay.slice(0, 7);
    const before = i ? items[i - 1].pay.slice(0, 7) : cur;
    if (k !== before && it.status !== "due") monthDivider(w, k, i === 0);
    else if (i) separator(w);
    (oneLine ? rowOneLine : rowTwoLines)(w, it, json.currency);
  });
  footer(w, json);
  return w;
}

const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentLarge();
Script.complete();
