"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmtCcy, fmtNum } from "@/lib/formatters";
import {
  defaultRate, excess, maxDrop, crash, borrowToBuy, deposit, maxOpen, maxBorrowForDrop, depositForRatio, marginStatus,
  type MarginRate, type MarginState, type MarginStatus,
} from "@/lib/margin";
import type { ParsedData } from "@/lib/types";

// What-if tool for the margin account: where it stands, how much more it can
// borrow, and what a crash, a new position or a deposit would do.
//
// The Flex statement has no margin requirements, so they are estimated from
// each holding's value and its margin rates (editable, saved), unless the
// actual figures from IBKR's app are entered.

interface Saved {
  /** per symbol: [initial %, maintenance %] */
  rates?: Record<string, [number, number]>;
  /** figures read in IBKR's app, overriding the estimate */
  ibkr?: { maint: number; init?: number; at: string } | null;
}

const STATUS: Record<MarginStatus, { label: string; color: string; bg: string; border: string; text: string }> = {
  call:     { label: "Margin call", color: "#b91c1c", bg: "#fef2f2", border: "#fecaca", text: "Excess liquidity is gone: IBKR would start selling." },
  critical: { label: "Critical",    color: "#c2410c", bg: "#fff7ed", border: "#fed7aa", text: "Very little room: a small fall would trigger a margin call." },
  warning:  { label: "Watch",       color: "#b45309", bg: "#fffbeb", border: "#fde68a", text: "Some room, but a normal correction would use most of it." },
  safe:     { label: "Safe",        color: "#15803d", bg: "#f0fdf4", border: "#bbf7d0", text: "Plenty of room above the maintenance requirement." },
};

const pct = (x: number, d = 1) => `${fmtNum(x * 100, d)}%`;
const dropColor = (d: number) => (d < 0.2 ? "#dc2626" : d < 0.35 ? "#d97706" : "#16a34a");

function Pill({ st }: { st: MarginStatus }) {
  const s = STATUS[st];
  return (
    <span className="pill" style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}>● {s.label}</span>
  );
}

function Slider({ label, value, min, max, step = 1, onChange, show, marks }: {
  label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; show: string; marks?: string[];
}) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: 12.5, color: "#4b5563" }}>{label}</span>
        <strong style={{ fontSize: 20, color: "#111827" }}>{show}</strong>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)}
        style={{ width: "100%", accentColor: "#2563eb", cursor: "pointer" }} />
      {marks && (
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#9ca3af" }}>
          {marks.map((m) => <span key={m}>{m}</span>)}
        </div>
      )}
    </div>
  );
}

function Num({ label, value, onChange, suffix, step = 1, width }: {
  label: string; value: number; onChange: (v: number) => void; suffix?: string; step?: number; width?: number;
}) {
  return (
    <label style={{ display: "block", minWidth: 0, width }}>
      <span style={{ display: "block", fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 3 }}>{label}</span>
      <span style={{ display: "flex", alignItems: "center", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", overflow: "hidden" }}>
        <input type="number" inputMode="decimal" value={Number.isFinite(value) ? value : 0} step={step}
          onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
          style={{ flex: 1, minWidth: 0, border: "none", padding: "7px 9px", fontSize: 14, fontWeight: 600, outline: "none", fontFamily: "inherit", background: "transparent" }} />
        {suffix && <span style={{ padding: "0 9px", fontSize: 12, color: "#6b7280", background: "#f9fafb", alignSelf: "stretch", display: "flex", alignItems: "center", borderLeft: "1px solid #e5e7eb" }}>{suffix}</span>}
      </span>
    </label>
  );
}

/** Now → after, for the handful of figures that matter. */
function Compare({ now, after, base }: { now: MarginState; after: MarginState; base: string }) {
  const lev = (s: MarginState) => (s.nlv > 0 ? s.mkt / s.nlv : Infinity);
  const rows: { label: string; a: number; b: number; fmt: (v: number) => string; good: "up" | "down" | null }[] = [
    { label: "Market value", a: now.mkt, b: after.mkt, fmt: (v) => fmtCcy(v, base), good: null },
    { label: "NLV (net liquidation)", a: now.nlv, b: after.nlv, fmt: (v) => fmtCcy(v, base), good: "up" },
    { label: "Maintenance margin", a: now.maint, b: after.maint, fmt: (v) => fmtCcy(v, base), good: "down" },
    { label: "Excess liquidity", a: excess(now), b: excess(after), fmt: (v) => fmtCcy(v, base), good: "up" },
    { label: "Leverage", a: lev(now), b: lev(after), fmt: (v) => (isFinite(v) ? `${fmtNum(v, 2)}x` : "∞"), good: "down" },
    { label: "Fall it can take", a: maxDrop(now), b: maxDrop(after), fmt: (v) => `−${pct(v)}`, good: "up" },
  ];
  return (
    <div className="tbl-x"><table className="tbl-compact">
      <thead><tr><th></th><th style={{ textAlign: "right" }}>Now</th><th style={{ textAlign: "right" }}>After</th></tr></thead>
      <tbody>
        {rows.map((r) => {
          const ch = r.b - r.a;
          const better = r.good == null || Math.abs(ch) < 1e-9 ? null : (r.good === "up") === ch > 0;
          return (
            <tr key={r.label}>
              <td style={{ color: "#4b5563", whiteSpace: "normal" }}>{r.label}</td>
              <td style={{ textAlign: "right", color: "#6b7280" }}>{r.fmt(r.a)}</td>
              <td style={{ textAlign: "right", fontWeight: 700, color: better == null ? "#111827" : better ? "#15803d" : "#dc2626" }}>{r.fmt(r.b)}</td>
            </tr>
          );
        })}
      </tbody>
    </table></div>
  );
}

function Verdict({ st, children }: { st: MarginStatus; children: React.ReactNode }) {
  const s = STATUS[st];
  return (
    <div style={{ marginTop: 10, padding: "10px 12px", borderRadius: 8, background: s.bg, border: `1px solid ${s.border}`, color: s.color, fontSize: 12.5 }}>
      {children}
    </div>
  );
}

export default function MarginSimulator({ data }: { data: ParsedData }) {
  const base = data.account.currency;

  // ── saved rates and IBKR figures ──
  const [saved, setSaved] = useState<Saved>({});
  const [canSave, setCanSave] = useState(false);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "error">("");
  useEffect(() => {
    fetch("/api/settings?key=margin", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { value: Saved | null }) => { setSaved(j.value || {}); setCanSave(true); })
      .catch(() => setCanSave(false));
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const update = (next: Saved) => {
    setSaved(next);
    if (!canSave) return;
    setSaveState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "margin", value: next }) })
        .then((r) => setSaveState(r.ok ? "saved" : "error"))
        .catch(() => setSaveState("error"));
    }, 700);
  };

  // ── holdings, one line per ticker ──
  const holdings = useMemo(() => {
    const m = new Map<string, { symbol: string; kind: string; value: number }>();
    data.positions.forEach((p) => {
      const v = p.positionValue * p.fxRate;
      if (!(v > 0)) return;
      const h = m.get(p.symbol) ?? { symbol: p.symbol, kind: `${p.subCategory} ${p.assetClass} ${p.description}`, value: 0 };
      h.value += v;
      m.set(p.symbol, h);
    });
    return [...m.values()].sort((a, b) => b.value - a.value);
  }, [data.positions]);
  const rateOf = (sym: string, kind: string): MarginRate => {
    const r = saved.rates?.[sym];
    return r ? { init: r[0] / 100, maint: r[1] / 100 } : defaultRate(sym, kind);
  };
  const est = holdings.reduce((a, h) => {
    const r = rateOf(h.symbol, h.kind);
    return { maint: a.maint + h.value * r.maint, init: a.init + h.value * r.init };
  }, { maint: 0, init: 0 });
  const mkt = holdings.reduce((s, h) => s + h.value, 0);
  const ibkr = saved.ibkr && saved.ibkr.maint > 0 ? saved.ibkr : null;
  const now: MarginState = {
    nlv: data.nav.endingValue,
    mkt,
    maint: ibkr ? ibkr.maint : est.maint,
    init: ibkr?.init ? ibkr.init : ibkr ? ibkr.maint * (est.init / (est.maint || 1)) : est.init,
  };
  // IBKR's own cash figure; the NLV also holds accruals, so it is not NLV − market value
  const cash = data.cashBaseTotal ?? Object.values(data.cashByCcy || {}).reduce((s2, b) => s2 + b.endingCash * b.fxRate, 0);
  const st = marginStatus(now);
  const md = maxDrop(now);

  // ── what-if inputs ──
  const [surviveX, setSurviveX] = useState(30);
  const typical: MarginRate = { init: 0.25, maint: 0.22 };
  const [newRate, setNewRate] = useState<MarginRate>(typical);
  const [mode, setMode] = useState<"crash" | "position" | "deposit">("crash");
  const [drop, setDrop] = useState(20);
  const [posValue, setPosValue] = useState(2000);
  const [dep, setDep] = useState(1000);
  const [showRates, setShowRates] = useState(false);

  const safeBorrow = maxBorrowForDrop(now, surviveX / 100, newRate);
  const ibkrMax = maxOpen(now, newRate);
  const borrowNow = Math.min(safeBorrow, ibkrMax);
  const afterSafe = borrowToBuy(now, borrowNow, newRate);
  const afterMax = borrowToBuy(now, ibkrMax, newRate);

  const crashed = crash(now, drop / 100);
  const opened = borrowToBuy(now, posValue, newRate);
  const deposited = deposit(now, dep);

  const presetSelect = (
    <select
      onChange={(e) => { const h = holdings.find((x) => x.symbol === e.target.value); if (h) setNewRate(rateOf(h.symbol, h.kind)); else if (e.target.value === "_typ") setNewRate(typical); }}
      defaultValue="_typ"
      style={{ width: "100%", padding: "7px 9px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, background: "#fff", fontFamily: "inherit" }}>
      <option value="_typ">Typical ETF · 25% / 22%</option>
      {holdings.map((h) => { const r = rateOf(h.symbol, h.kind); return <option key={h.symbol} value={h.symbol}>Like {h.symbol} · {pct(r.init, 2)} / {pct(r.maint, 2)}</option>; })}
    </select>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>

      {/* ── 1. Where you stand ── */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <div className="st" style={{ marginBottom: 0 }}>Margin room now</div>
          <Pill st={st} />
        </div>
        <div className="g3" style={{ marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em" }}>Excess liquidity</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: excess(now) > 0 ? "#15803d" : "#dc2626" }}>{fmtCcy(excess(now), base)}</div>
            <div style={{ fontSize: 11, color: "#9ca3af" }}>{pct(excess(now) / (now.maint || 1), 0)} of the maintenance margin</div>
          </div>
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em" }}>Fall before a margin call</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: dropColor(md) }}>−{pct(md)}</div>
            <div style={{ fontSize: 11, color: "#9ca3af" }}>NLV would be {fmtCcy(crash(now, md).nlv, base)}</div>
          </div>
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em" }}>Leverage</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: now.mkt / now.nlv > 1.6 ? "#dc2626" : now.mkt / now.nlv > 1.2 ? "#d97706" : "#111827" }}>{fmtNum(now.mkt / now.nlv, 2)}x</div>
            <div style={{ fontSize: 11, color: "#9ca3af" }}>market value ÷ NLV</div>
          </div>
        </div>

        {/* distance to a margin call, on a 0–70% scale */}
        <div style={{ position: "relative", height: 8, borderRadius: 4, background: "linear-gradient(90deg,#fecaca 0%,#fde68a 28%,#bbf7d0 50%,#bbf7d0 100%)" }}>
          <div style={{ position: "absolute", top: -3, bottom: -3, left: `calc(${Math.min(100, (md / 0.7) * 100)}% - 2px)`, width: 4, borderRadius: 2, background: "#111827" }} />
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#9ca3af", marginTop: 3 }}>
          <span>0%</span><span>−20%</span><span>−35%</span><span>−50%</span><span>−70%</span>
        </div>
        <div style={{ fontSize: 12, color: STATUS[st].color, marginTop: 8 }}>{STATUS[st].text}</div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", fontSize: 12, color: "#6b7280", marginTop: 10, paddingTop: 10, borderTop: "1px solid #f3f4f6" }}>
          <span>NLV <strong style={{ color: "#111827" }}>{fmtCcy(now.nlv, base)}</strong></span>
          <span>Market value <strong style={{ color: "#111827" }}>{fmtCcy(now.mkt, base)}</strong></span>
          <span>Cash <strong className={cash < 0 ? "neg" : "pos"}>{fmtCcy(cash, base)}</strong></span>
          <span>Maintenance <strong style={{ color: "#b45309" }}>{fmtCcy(now.maint, base)}</strong></span>
          <span>Initial <strong style={{ color: "#2563eb" }}>{fmtCcy(now.init, base)}</strong></span>
        </div>
        <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 6 }}>
          {ibkr
            ? <>Margin requirements as read in IBKR on {new Date(ibkr.at).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} · NLV and values from the statement of {data.account.toDate.replace(/^(\d{4})(\d{2})(\d{2})$/, "$3/$2/$1")}.</>
            : <>Margin requirements estimated from each holding&apos;s margin rate — for the exact figures, enter IBKR&apos;s in <button className="btn-s" style={{ padding: "1px 7px", fontSize: 11 }} onClick={() => setShowRates(true)}>Margin rates</button> below.</>}
        </div>
      </div>

      {/* ── 2. How much more can I borrow? ── */}
      <div className="card">
        <div className="st">How much more can I borrow?</div>
        <div className="g2" style={{ gap: 16 }}>
          <div>
            <Slider label="I want to survive a fall of" value={surviveX} min={5} max={60} onChange={setSurviveX} show={`−${surviveX}%`}
              marks={["−5%", "−20%", "−35%", "−60%"]} />
            <div style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 3 }}>Buying something with margin rates</div>
            {presetSelect}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ padding: "10px 12px", borderRadius: 8, background: borrowNow > 0 ? "#f0fdf4" : "#fef2f2", border: `1px solid ${borrowNow > 0 ? "#bbf7d0" : "#fecaca"}` }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: borrowNow > 0 ? "#15803d" : "#b91c1c", textTransform: "uppercase", letterSpacing: ".05em" }}>You can still borrow</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: borrowNow > 0 ? "#15803d" : "#b91c1c" }}>{fmtCcy(borrowNow, base)}</div>
              <div style={{ fontSize: 12, color: "#4b5563" }}>
                {borrowNow > 0
                  ? <>and still take a −{surviveX}% fall without a margin call · leverage {fmtNum(afterSafe.mkt / afterSafe.nlv, 2)}x, debt {fmtCcy(Math.max(0, afterSafe.mkt - afterSafe.nlv), base)}</>
                  : <>Already past that: today a fall of −{pct(md)} would bring a margin call. Lower the target or see Deposit below.</>}
              </div>
            </div>
            <div style={{ padding: "8px 12px", borderRadius: 8, background: "#f9fafb", border: "1px solid #e5e7eb", fontSize: 12, color: "#4b5563" }}>
              IBKR would let you open up to <strong>{fmtCcy(ibkrMax, base)}</strong> (initial margin {pct(newRate.init, 2)})
              {ibkrMax > 0 && <> — at that level a fall of just <strong style={{ color: dropColor(maxDrop(afterMax)) }}>−{pct(maxDrop(afterMax))}</strong> would trigger a margin call.</>}
            </div>
          </div>
        </div>
      </div>

      {/* ── 3. What if… ── */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <div className="st" style={{ marginBottom: 0 }}>What if…</div>
          <div style={{ display: "flex", gap: 4 }}>
            {([["crash", "The market falls"], ["position", "I buy more"], ["deposit", "I deposit"]] as const).map(([k, l]) => (
              <button key={k} className={`btn-s${mode === k ? " act" : ""}`} onClick={() => setMode(k)}>{l}</button>
            ))}
          </div>
        </div>

        {mode === "crash" && (
          <div className="g2" style={{ gap: 16 }}>
            <div>
              <Slider label="Everything falls by" value={drop} min={1} max={70} onChange={setDrop} show={`−${drop}%`} marks={["−1%", "−20%", "−35%", "−70%"]} />
              {(() => {
                const s = marginStatus(crashed);
                const e = excess(crashed);
                const buffer = Math.max(0, crashed.maint * 0.5 - e);
                return s === "call"
                  ? <Verdict st={s}><strong>Margin call at −{drop}%.</strong> You would need to deposit at least {fmtCcy(-e, base)} (or sell) to stop IBKR liquidating.</Verdict>
                  : buffer > 0
                    ? <Verdict st={s}><strong>No call yet, but thin.</strong> To keep a 50% buffer you would deposit {fmtCcy(buffer, base)}.</Verdict>
                    : <Verdict st="safe"><strong>Safe at −{drop}%.</strong> {fmtCcy(e, base)} of excess liquidity left.</Verdict>;
              })()}
            </div>
            <Compare now={now} after={crashed} base={base} />
          </div>
        )}

        {mode === "position" && (
          <div className="g2" style={{ gap: 16 }}>
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 8 }}>
                <Num label={`Amount to buy, borrowed (${base})`} value={posValue} onChange={setPosValue} step={500} />
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 3 }}>Margin rates like</div>
                  {presetSelect}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <Num label="Initial" value={+(newRate.init * 100).toFixed(2)} onChange={(v) => setNewRate((r) => ({ ...r, init: v / 100 }))} suffix="%" step={0.5} />
                  <Num label="Maintenance" value={+(newRate.maint * 100).toFixed(2)} onChange={(v) => setNewRate((r) => ({ ...r, maint: v / 100 }))} suffix="%" step={0.5} />
                </div>
              </div>
              {posValue * newRate.init > now.nlv - now.init
                ? <Verdict st="call"><strong>IBKR would refuse it:</strong> it needs {fmtCcy(posValue * newRate.init, base)} of initial margin, you have {fmtCcy(Math.max(0, now.nlv - now.init), base)} available.</Verdict>
                : <Verdict st={marginStatus(opened)}><strong>It can be opened.</strong> Afterwards a fall of −{pct(maxDrop(opened))} would bring a margin call (now −{pct(md)}).</Verdict>}
            </div>
            <Compare now={now} after={opened} base={base} />
          </div>
        )}

        {mode === "deposit" && (
          <div className="g2" style={{ gap: 16 }}>
            <div>
              <Num label={`Deposit (${base})`} value={dep} onChange={setDep} step={500} />
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
                {[500, 1000, 2000, 5000, 10000].map((v) => (
                  <button key={v} className={`btn-s${dep === v ? " act" : ""}`} onClick={() => setDep(v)}>+{fmtNum(v, 0)}</button>
                ))}
              </div>
              <Verdict st={marginStatus(deposited)}>
                After depositing {fmtCcy(dep, base)} the portfolio could take a fall of <strong>−{pct(maxDrop(deposited))}</strong> (now −{pct(md)}).
              </Verdict>
              <div style={{ fontSize: 12, color: "#4b5563", marginTop: 10 }}>
                To survive a fall of −{surviveX}% (the target above) you would need to deposit{" "}
                <strong>{fmtCcy(Math.max(0, (surviveX / 100) * (now.mkt - now.maint) - excess(now)), base)}</strong>.
                For excess liquidity at 100% of maintenance: <strong>{fmtCcy(depositForRatio(now, 1), base)}</strong>.
              </div>
            </div>
            <Compare now={now} after={deposited} base={base} />
          </div>
        )}
      </div>

      {/* ── 4. Margin rates ── */}
      <div className="card">
        <button onClick={() => setShowRates((v) => !v)} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
          <span className="st" style={{ marginBottom: 0 }}>Margin rates &amp; IBKR figures</span>
          <span style={{ fontSize: 12, color: "#6b7280" }}>
            {saveState === "saving" ? "saving…" : saveState === "saved" ? "✓ saved" : saveState === "error" ? "not saved" : ""} {showRates ? "▲" : "▼"}
          </span>
        </button>
        {showRates && (
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, color: "#4b5563", marginBottom: 8 }}>
              <strong>Actual figures from IBKR</strong> (optional): in the IBKR app, Account → Margin, copy the maintenance and initial margin. They replace the estimate until you clear them; refresh them after big moves.
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
              <Num label={`Maint. margin (${base})`} width={160} value={saved.ibkr?.maint ?? 0}
                onChange={(v) => update({ ...saved, ibkr: { maint: v, init: saved.ibkr?.init, at: new Date().toISOString() } })} step={10} />
              <Num label={`Initial margin (${base})`} width={160} value={saved.ibkr?.init ?? 0}
                onChange={(v) => update({ ...saved, ibkr: { maint: saved.ibkr?.maint ?? 0, init: v || undefined, at: new Date().toISOString() } })} step={10} />
              {saved.ibkr && <button className="btn-s" onClick={() => update({ ...saved, ibkr: null })}>Use the estimate</button>}
            </div>

            <div style={{ fontSize: 12, color: "#4b5563", marginBottom: 6 }}>
              <strong>Per holding</strong> — IBKR shows them per position (Margin requirements). Estimated maintenance: <strong style={{ color: "#b45309" }}>{fmtCcy(est.maint, base)}</strong>, initial: <strong style={{ color: "#2563eb" }}>{fmtCcy(est.init, base)}</strong>.
            </div>
            <div className="tbl-x"><table className="tbl-compact stack-sm">
              <thead><tr>
                <th>Holding</th>
                <th style={{ textAlign: "right" }}>Value</th>
                <th style={{ textAlign: "right" }}>Initial %</th>
                <th style={{ textAlign: "right" }}>Maint. %</th>
                <th style={{ textAlign: "right" }}>Maint. {base}</th>
              </tr></thead>
              <tbody>
                {holdings.map((h) => {
                  const r = rateOf(h.symbol, h.kind);
                  const set = (init: number, maint: number) => update({ ...saved, rates: { ...(saved.rates || {}), [h.symbol]: [init, maint] } });
                  const inp = (v: number, on: (x: number) => void) => (
                    <input type="number" inputMode="decimal" step={0.5} value={+(v * 100).toFixed(2)} onChange={(e) => on(parseFloat(e.target.value) || 0)}
                      style={{ width: 70, textAlign: "right", padding: "3px 6px", border: "1px solid #d1d5db", borderRadius: 5, fontSize: 12.5, fontFamily: "inherit" }} />
                  );
                  return (
                    <tr key={h.symbol}>
                      <td><strong>{h.symbol}</strong>{saved.rates?.[h.symbol] && <span style={{ fontSize: 10, color: "#2563eb", marginLeft: 5 }}>edited</span>}</td>
                      <td style={{ textAlign: "right" }}>{fmtCcy(h.value, base)}</td>
                      <td style={{ textAlign: "right" }}>{inp(r.init, (x) => set(x, r.maint * 100))}</td>
                      <td style={{ textAlign: "right" }}>{inp(r.maint, (x) => set(r.init * 100, x))}</td>
                      <td style={{ textAlign: "right", color: "#b45309", fontWeight: 600 }}>{fmtCcy(h.value * r.maint, base)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td>TOTAL</td>
                <td style={{ textAlign: "right" }}>{fmtCcy(mkt, base)}</td>
                <td></td>
                <td></td>
                <td style={{ textAlign: "right", color: "#b45309" }}>{fmtCcy(est.maint, base)}</td>
              </tr></tfoot>
            </table></div>
            {!canSave && <div style={{ fontSize: 11, color: "#d97706", marginTop: 6 }}>Changes apply now but are not saved (database not reachable).</div>}
          </div>
        )}
      </div>
    </div>
  );
}
