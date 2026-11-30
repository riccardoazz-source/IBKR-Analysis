"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { fmtCcy, fmtNum } from "@/lib/formatters";
import { COLORS } from "@/lib/constants";
import {
  EXPOSURES, classify, exposureColor, exposureKey, splitExposure, joinExposure, type ExposureSource,
} from "@/lib/exposure";
import type { Position } from "@/lib/types";

// Allocation by underlying exposure (default) or by IBKR's wrapper type. Each
// holding's exposure is guessed from its name (lib/exposure) and can be
// corrected here, with an optional subcategory ("Crypto › Bitcoin"). Corrections
// are stored server-side (Neon) and apply on every device from then on.

type Row = {
  p: Position;
  key: string;
  parent: string;
  sub: string | null;
  source: ExposureSource;
  /** the automatic guess, ignoring any override */
  auto: string;
  value: number;
};

type Group = { name: string; value: number; items: Row[] };
type SaveState = "pending" | "saving" | "saved" | "error";

// Typing pause after which a subcategory is saved. Saving on blur alone loses
// edits on iOS, where tapping outside a field (or a button) doesn't blur it.
const SAVE_AFTER_MS = 700;

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim().slice(0, 60) : null);

export default function AllocationCard({ positions, currency, cash = 0, other = 0 }: {
  positions: Position[];
  currency: string;
  /** cash in the base currency, all currencies netted; negative when borrowing on margin */
  cash?: number;
  /** what IBKR's NAV holds beyond positions and cash: dividend and interest accruals, mainly */
  other?: number;
}) {
  // category: what each holding is exposed to · subcategory: the user's own
  // second label (often a strategy like "Options" that spans categories) ·
  // type: IBKR's wrapper (ETF, REIT, …)
  const [view, setView] = useState<"category" | "subcategory" | "type">("category");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<Record<string, SaveState>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [focused, setFocused] = useState<string | null>(null);

  // Mirrors for async saves and the flush-on-close path, which must not read a
  // stale render's state.
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    fetch("/api/exposures", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { overrides: Record<string, string> }) => { setOverrides(j.overrides || {}); setCanEdit(true); })
      .catch(() => setCanEdit(false));
  }, []);

  const rows: Row[] = useMemo(() => positions.map((p) => {
    const { exposure, source } = classify(p, overrides);
    const { parent, sub } = splitExposure(exposure);
    return { p, key: exposureKey(p), parent, sub, source, auto: classify(p).exposure, value: p.positionValue * p.fxRate };
  }), [positions, overrides]);

  // One row per security in the editor: the same ISIN held in two accounts is
  // one decision, and duplicate rows fought over the same stored value.
  const editRows: Row[] = useMemo(() => {
    const m = new Map<string, Row>();
    rows.forEach((r) => {
      const prev = m.get(r.key);
      if (prev) prev.value += r.value; else m.set(r.key, { ...r });
    });
    return [...m.values()].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  }, [rows]);
  const rowByKey = useMemo(() => new Map(editRows.map((r) => [r.key, r])), [editRows]);
  const rowByKeyRef = useRef(rowByKey);
  rowByKeyRef.current = rowByKey;

  // Shares of the whole portfolio — positions plus cash, i.e. the NAV — so the
  // rows add up to 100%. Borrowing shows as negative cash, with the positions
  // above 100% between them; a short shows as a negative row the same way.
  // without distorting everyone else's percentage.
  const posTotal = rows.reduce((s, r) => s + r.value, 0);
  const hasCash = Math.abs(cash) > 0.005;
  const hasOther = Math.abs(other) > 0.5;
  const navBase = posTotal + (hasCash ? cash : 0) + (hasOther ? other : 0);
  const gross = navBase > 0 ? navBase : rows.reduce((s, r) => s + Math.abs(r.value), 0) || 1;

  const NO_SUB = "No subcategory";
  const groups: Group[] = useMemo(() => {
    const keyOf = (r: Row) =>
      view === "category" ? r.parent : view === "subcategory" ? (r.sub ?? NO_SUB) : (r.p.subCategory || r.p.assetClass || "Other");
    const m = new Map<string, Map<string, Row>>();
    rows.forEach((r) => {
      const g = keyOf(r);
      if (!m.has(g)) m.set(g, new Map());
      // the same security held in two accounts is one line
      const items = m.get(g)!;
      // keyed by listing too: one fund traded on two exchanges (same ISIN,
      // two tickers) shows both tickers instead of hiding one inside the other
      const k = `${r.key}|${r.p.symbol}`;
      const prev = items.get(k);
      if (prev) prev.value += r.value; else items.set(k, { ...r });
    });
    const byAbs = <T extends { value: number }>(a: T, b: T) => Math.abs(b.value) - Math.abs(a.value);
    return [...m.entries()].map(([name, items]) => {
      const list = [...items.values()].sort(byAbs);
      return { name, value: list.reduce((s, r) => s + r.value, 0), items: list };
    }).sort((a, b) => (a.name === NO_SUB ? 1 : b.name === NO_SUB ? -1 : byAbs(a, b)));
  }, [rows, view]);

  const colorOf = (name: string, i: number) =>
    view === "category" ? exposureColor(name) : name === NO_SUB ? "#d1d5db" : COLORS[i % 12];
  const CASH_COLOR = "#9ca3af";
  const pieData = [
    ...groups.filter((g) => g.value > 0).map((g) => ({ name: g.name, value: +g.value.toFixed(2), fill: colorOf(g.name, groups.indexOf(g)) })),
    // a slice can't be negative: margin debt is in the list only
    ...(cash > 0.005 ? [{ name: "Cash", value: +cash.toFixed(2), fill: CASH_COLOR }] : []),
  ];

  const save = useCallback(async (key: string, exposure: string | null) => {
    const before = overridesRef.current[key];
    if ((before ?? null) === exposure) { setStatus((s) => ({ ...s, [key]: "saved" })); return; }
    setStatus((s) => ({ ...s, [key]: "saving" }));
    setOverrides((o) => {
      const n = { ...o };
      if (exposure == null) delete n[key]; else n[key] = exposure;
      return n;
    });
    try {
      const res = await fetch("/api/exposures", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, exposure }),
        keepalive: true, // lets a save fired while closing the editor finish
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`);
      setStatus((s) => ({ ...s, [key]: "saved" }));
    } catch {
      // Undo just this key — other rows may have saved meanwhile.
      setOverrides((o) => {
        const n = { ...o };
        if (before == null) delete n[key]; else n[key] = before;
        return n;
      });
      setStatus((s) => ({ ...s, [key]: "error" }));
    }
  }, []);

  // The stored value for a category + subcategory choice. With the automatic
  // category and no subcategory there is nothing to store: the override goes.
  const valueFor = (r: Row, manualParent: string | null, sub: string | null) => {
    const s = clean(sub);
    if (manualParent == null && !s) return null;
    return joinExposure(manualParent ?? splitExposure(r.auto).parent, s);
  };

  const manualParentOf = (r: Row): string | null => {
    const o = overridesRef.current[r.key];
    if (o == null) return null;
    const p = splitExposure(o).parent;
    return p !== splitExposure(r.auto).parent ? p : null;
  };

  const commitSub = useCallback((key: string) => {
    clearTimeout(timers.current[key]);
    delete timers.current[key];
    const r = rowByKeyRef.current.get(key);
    const draft = draftsRef.current[key];
    if (!r || draft === undefined) return;
    if (clean(draft) === r.sub) { setStatus((s) => ({ ...s, [key]: "saved" })); return; }
    save(key, valueFor(r, manualParentOf(r), draft));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save]);

  const flushAll = useCallback(() => {
    Object.keys(timers.current).forEach((k) => commitSub(k));
  }, [commitSub]);

  // Closing the editor by any route (Done, switching view or tab) saves what's pending.
  useEffect(() => () => flushAll(), [flushAll]);

  const openEditor = () => {
    setDrafts(Object.fromEntries(editRows.map((r) => [r.key, r.sub ?? ""])));
    setStatus({});
    setEditing(true);
  };
  const closeEditor = () => { flushAll(); setEditing(false); setFocused(null); };

  const onSubChange = (key: string, v: string) => {
    setDrafts((d) => ({ ...d, [key]: v }));
    setStatus((s) => ({ ...s, [key]: "pending" }));
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(() => commitSub(key), SAVE_AFTER_MS);
  };

  const pickSub = (key: string, v: string) => {
    setDrafts((d) => ({ ...d, [key]: v }));
    draftsRef.current = { ...draftsRef.current, [key]: v };
    commitSub(key);
  };

  const onPickParent = (r: Row, v: string) => {
    const sub = draftsRef.current[r.key] ?? r.sub;
    clearTimeout(timers.current[r.key]);
    delete timers.current[r.key];
    if (v === "__auto") return save(r.key, valueFor(r, null, sub));
    if (v === "__custom") {
      const name = clean(prompt(`Category for ${r.p.symbol}:`, r.parent));
      if (name) save(r.key, valueFor(r, name, sub));
      return;
    }
    return save(r.key, valueFor(r, v, sub));
  };

  const customParents = [...new Set((Object.values(overrides) as string[]).map((o) => splitExposure(o).parent))]
    .filter((n) => !(EXPOSURES as readonly string[]).includes(n));
  const allSubs = [...new Set(rows.filter((r) => r.sub).map((r) => r.sub!))].sort();

  const badge = (k: string) => {
    const st = status[k];
    if (st === "pending" || st === "saving") return <span style={{ color: "#9ca3af" }}>saving…</span>;
    if (st === "saved") return <span style={{ color: "#16a34a" }}>✓ saved</span>;
    if (st === "error") return <span style={{ color: "#dc2626" }}>not saved</span>;
    return null;
  };

  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 6, flexWrap: "wrap" }}>
        <div className="st" style={{ marginBottom: 0 }}>Allocation</div>
        <div style={{ display: "flex", gap: 4 }}>
          {(["category", "subcategory", "type"] as const).map((v) => (
            <button key={v} className={`btn-s${view === v ? " act" : ""}`} style={{ padding: "5px 9px" }}
              onClick={() => { if (editing && v === "type") closeEditor(); setView(v); }}>
              {v === "category" ? "Category" : v === "subcategory" ? "Subcategory" : "Type"}
            </button>
          ))}
        </div>
      </div>

      <ResponsiveContainer width="100%" height={150}>
        <PieChart>
          <Pie data={pieData} cx="50%" cy="50%" innerRadius={36} outerRadius={66} dataKey="value" paddingAngle={2}>
            {pieData.map((d) => <Cell key={d.name} fill={d.fill} />)}
          </Pie>
          <Tooltip formatter={(v: number) => fmtCcy(v, currency)} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>

      {!editing && groups.map((g, i) => (
        <div key={g.name} style={{ padding: "6px 0", borderBottom: "1px solid #f3f4f6" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 8 }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ color: colorOf(g.name, i), marginRight: 5 }}>●</span>
              <span style={{ color: g.name === NO_SUB ? "#9ca3af" : "#374151", fontWeight: 600 }}>{g.name}</span>
            </span>
            <span style={{ fontWeight: 700, flexShrink: 0 }} className={g.value < 0 ? "neg" : undefined}>{fmtNum(g.value / gross * 100, 1)}%</span>
          </div>
          {view !== "type" && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px", fontSize: 11, color: "#6b7280", marginTop: 3, paddingLeft: 14 }}>
              {g.items.map((r) => {
                // the other dimension, as a tag: subcategory in the category
                // view, category in the subcategory view
                const tag = view === "category" ? r.sub : r.parent;
                return (
                  <span key={`${r.key}|${r.p.symbol}`} style={{ whiteSpace: "nowrap" }}>
                    <strong style={{ color: "#374151", fontWeight: 600 }}>{r.p.symbol}</strong>
                    {r.p.position < 0 ? " (short)" : ""} {fmtNum(Math.abs(r.value) / gross * 100, 1)}%
                    {tag && <span style={{ color: "#9ca3af" }}> · {tag}</span>}
                    {r.source === "fallback" && <span title="Not recognised — set it with Edit" style={{ color: "#d97706" }}> ?</span>}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      ))}
      {!editing && hasCash && (
        <div style={{ padding: "6px 0", borderBottom: "1px solid #f3f4f6" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 8 }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ color: cash < 0 ? "#dc2626" : CASH_COLOR, marginRight: 5 }}>●</span>
              <span style={{ color: cash < 0 ? "#dc2626" : "#374151", fontWeight: 600 }}>Cash{cash < 0 ? " · margin debt" : ""}</span>
            </span>
            <span style={{ fontWeight: 700, flexShrink: 0 }} className={cash < 0 ? "neg" : undefined}>{fmtNum(cash / gross * 100, 1)}%</span>
          </div>
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3, paddingLeft: 14 }}>
            {fmtCcy(cash, currency)}
            <span style={{ color: "#9ca3af" }}>
              {cash < 0 ? ` · positions are ${fmtNum(posTotal / gross * 100, 1)}% of NAV` : " · all currencies, net"}
            </span>
          </div>
        </div>
      )}

      {!editing && hasOther && (
        <div style={{ padding: "6px 0", borderBottom: "1px solid #f3f4f6" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 8 }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ color: "#ea580c", marginRight: 5 }}>●</span>
              <span style={{ color: "#374151", fontWeight: 600 }}>Accruals &amp; other</span>
            </span>
            <span style={{ fontWeight: 700, flexShrink: 0 }}>{fmtNum(other / gross * 100, 1)}%</span>
          </div>
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3, paddingLeft: 14 }}>
            {fmtCcy(other, currency)}<span style={{ color: "#9ca3af" }}> · dividends declared and not paid yet, interest accrued</span>
          </div>
        </div>
      )}

      {editing && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 6, fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".05em" }}>
            <span style={{ minWidth: 58 }}>Holding</span>
            <span style={{ flex: "1 1 140px" }}>Category — what it tracks</span>
            <span style={{ flex: "1 1 120px" }}>Subcategory — your own label</span>
          </div>
          {editRows.map((r) => {
            const mp = manualParentOf(r);
            const draft = drafts[r.key] ?? r.sub ?? "";
            const q = draft.trim().toLowerCase();
            const suggestions = allSubs.filter((s) => s.toLowerCase() !== q && (!q || s.toLowerCase().includes(q))).slice(0, 6);
            return (
              <div key={r.key}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, flexWrap: "wrap" }}>
                  <div style={{ flex: "0 0 auto", minWidth: 58 }}>
                    <div style={{ fontWeight: 700 }}>{[...new Set(rows.filter((x) => x.key === r.key).map((x) => x.p.symbol))].join(" / ")}</div>
                    <div style={{ fontSize: 9.5 }}>
                      {badge(r.key) ?? (
                        <span style={{ color: r.source === "override" ? "#2563eb" : "#9ca3af" }}>
                          {r.source === "override" ? "manual" : r.source === "rule" ? "auto" : "unknown"}
                        </span>
                      )}
                    </div>
                  </div>
                  <select
                    value={mp ?? "__auto"}
                    onChange={(e) => onPickParent(r, e.target.value)}
                    title={r.p.description}
                    style={{ flex: "1 1 140px", minWidth: 0, padding: "6px", border: "1px solid #e5e7eb", borderRadius: 6, fontSize: 13, fontFamily: "inherit", background: "#fff" }}
                  >
                    <option value="__auto">Auto: {splitExposure(r.auto).parent}</option>
                    {EXPOSURES.map((x) => <option key={x} value={x}>{x}</option>)}
                    {customParents.map((x) => <option key={x} value={x}>{x}</option>)}
                    <option value="__custom">New category…</option>
                  </select>
                  <input
                    type="text"
                    value={draft}
                    placeholder="Subcategory (optional)"
                    maxLength={60}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    onFocus={() => setFocused(r.key)}
                    onChange={(e) => onSubChange(r.key, e.target.value)}
                    onBlur={() => commitSub(r.key)}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    style={{ flex: "1 1 120px", minWidth: 0, padding: "6px", border: "1px solid #e5e7eb", borderRadius: 6, fontSize: 13, fontFamily: "inherit" }}
                  />
                </div>
                {focused === r.key && suggestions.length > 0 && (
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 5, paddingLeft: 64 }}>
                    {suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        // mousedown keeps the field from blurring (and saving the half-typed text) first
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickSub(r.key, s)}
                        className="pill pill-b"
                        style={{ cursor: "pointer", fontSize: 11, fontFamily: "inherit" }}
                      >{s}</button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {view !== "type" && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, gap: 8 }}>
          <span style={{ fontSize: 10, color: "#9ca3af" }}>
            {editing ? "Saved automatically as you type" : "Category guessed from the name, editable · ? = not recognised"}
          </span>
          {canEdit
            ? <button className="btn-s" onClick={() => (editing ? closeEditor() : openEditor())}>{editing ? "Done" : "Edit"}</button>
            : <span style={{ fontSize: 10, color: "#9ca3af" }}>editing needs the database</span>}
        </div>
      )}
    </div>
  );
}
