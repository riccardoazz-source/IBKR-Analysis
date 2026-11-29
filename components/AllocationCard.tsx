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

type Group = { name: string; value: number; items: Row[]; subs: { name: string; value: number; items: Row[] }[] };
type SaveState = "pending" | "saving" | "saved" | "error";

const OTHER_SUB = "(no subcategory)";
// Typing pause after which a subcategory is saved. Saving on blur alone loses
// edits on iOS, where tapping outside a field (or a button) doesn't blur it.
const SAVE_AFTER_MS = 700;

// Lighter tints of a parent colour for its subcategories in the outer ring.
function tint(hex: string, i: number, n: number): string {
  const f = n <= 1 ? 0 : 0.15 + 0.5 * (i / Math.max(1, n - 1));
  const c = (k: number) => Math.round(parseInt(hex.slice(k, k + 2), 16) + (255 - parseInt(hex.slice(k, k + 2), 16)) * f);
  return `rgb(${c(1)},${c(3)},${c(5)})`;
}

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim().slice(0, 60) : null);

export default function AllocationCard({ positions, currency }: { positions: Position[]; currency: string }) {
  const [view, setView] = useState<"exposure" | "type">("exposure");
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

  // Shares of gross exposure, so a short shows as a negative slice in the list
  // without distorting everyone else's percentage.
  const gross = rows.reduce((s, r) => s + Math.abs(r.value), 0) || 1;

  const groups: Group[] = useMemo(() => {
    const m = new Map<string, Row[]>();
    rows.forEach((r) => {
      const k = view === "exposure" ? r.parent : (r.p.subCategory || r.p.assetClass || "Other");
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    });
    const byAbs = <T extends { value: number }>(a: T, b: T) => Math.abs(b.value) - Math.abs(a.value);
    return [...m.entries()].map(([name, items]) => {
      const sm = new Map<string, Row[]>();
      items.forEach((r) => {
        const k = view === "exposure" ? (r.sub ?? OTHER_SUB) : OTHER_SUB;
        if (!sm.has(k)) sm.set(k, []);
        sm.get(k)!.push(r);
      });
      const subs = [...sm.entries()]
        .map(([n, its]) => ({ name: n, value: its.reduce((s, r) => s + r.value, 0), items: its.sort(byAbs) }))
        .sort(byAbs);
      return { name, value: items.reduce((s, r) => s + r.value, 0), items: items.sort(byAbs), subs };
    }).sort(byAbs);
  }, [rows, view]);

  const colorOf = (name: string, i: number) => (view === "exposure" ? exposureColor(name) : COLORS[i % 12]);
  const hasSubs = view === "exposure" && rows.some((r) => r.sub);

  const inner = groups.filter((g) => g.value > 0).map((g) => ({ name: g.name, value: +g.value.toFixed(2), fill: colorOf(g.name, groups.indexOf(g)) }));
  // Outer ring follows the inner one's order so each subcategory sits over its parent.
  const outer = groups.filter((g) => g.value > 0).flatMap((g) => {
    const pos = g.subs.filter((s) => s.value > 0);
    const color = colorOf(g.name, groups.indexOf(g));
    return pos.map((s, i) => ({
      name: s.name === OTHER_SUB ? g.name : `${g.name} › ${s.name}`,
      value: +s.value.toFixed(2),
      fill: s.name === OTHER_SUB ? color : tint(color, i, pos.length),
    }));
  });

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
          <button className={`btn-s${view === "exposure" ? " act" : ""}`} onClick={() => setView("exposure")}>Exposure</button>
          <button className={`btn-s${view === "type" ? " act" : ""}`} onClick={() => { if (editing) closeEditor(); setView("type"); }}>Type</button>
        </div>
      </div>

      <ResponsiveContainer width="100%" height={hasSubs ? 170 : 140}>
        <PieChart>
          <Pie data={inner} cx="50%" cy="50%" innerRadius={hasSubs ? 28 : 34} outerRadius={hasSubs ? 52 : 62} dataKey="value" paddingAngle={hasSubs ? 1 : 2}>
            {inner.map((d) => <Cell key={d.name} fill={d.fill} />)}
          </Pie>
          {hasSubs && (
            <Pie data={outer} cx="50%" cy="50%" innerRadius={56} outerRadius={76} dataKey="value" paddingAngle={1}>
              {outer.map((d) => <Cell key={d.name} fill={d.fill} />)}
            </Pie>
          )}
          <Tooltip formatter={(v: number) => fmtCcy(v, currency)} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>

      {!editing && groups.map((g, i) => {
        const color = colorOf(g.name, i);
        const named = g.subs.filter((s) => s.name !== OTHER_SUB);
        return (
          <div key={g.name} style={{ padding: "5px 0", borderBottom: "1px solid #f3f4f6" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 8 }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ color, marginRight: 5 }}>●</span>
                <span style={{ color: "#374151", fontWeight: 600 }}>{g.name}</span>
              </span>
              <span style={{ fontWeight: 700, flexShrink: 0 }} className={g.value < 0 ? "neg" : undefined}>{fmtNum(g.value / gross * 100, 1)}%</span>
            </div>
            {view === "exposure" && (named.length ? g.subs : [{ name: OTHER_SUB, value: g.value, items: g.items }]).map((s, j) => (
              <div key={s.name} style={{ paddingLeft: 14, marginTop: 2 }}>
                {named.length > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, gap: 8 }}>
                    <span style={{ color: "#6b7280" }}>
                      <span style={{ color: s.name === OTHER_SUB ? color : tint(color, j, g.subs.length), marginRight: 4 }}>■</span>
                      {s.name === OTHER_SUB ? "other" : s.name}
                    </span>
                    <span style={{ color: "#6b7280", fontWeight: 600 }}>{fmtNum(s.value / gross * 100, 1)}%</span>
                  </div>
                )}
                <div style={{ fontSize: 10.5, color: "#9ca3af", lineHeight: 1.5, paddingLeft: named.length ? 12 : 0 }}>
                  {s.items.map((r, k) => (
                    <span key={r.key + k}>
                      {k > 0 && " · "}
                      {r.p.symbol}{r.p.position < 0 ? " (short)" : ""} {fmtNum(Math.abs(r.value) / gross * 100, 1)}%
                      {r.source === "fallback" && <span title="Not recognised — set it with Edit"> ?</span>}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })}

      {editing && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {editRows.map((r) => {
            const mp = manualParentOf(r);
            const draft = drafts[r.key] ?? r.sub ?? "";
            const q = draft.trim().toLowerCase();
            const suggestions = allSubs.filter((s) => s.toLowerCase() !== q && (!q || s.toLowerCase().includes(q))).slice(0, 6);
            return (
              <div key={r.key}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, flexWrap: "wrap" }}>
                  <div style={{ flex: "0 0 auto", minWidth: 58 }}>
                    <div style={{ fontWeight: 700 }}>{r.p.symbol}</div>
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

      {view === "exposure" && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, gap: 8 }}>
          <span style={{ fontSize: 10, color: "#9ca3af" }}>
            {editing ? "Saved automatically as you type" : "Guessed from each holding's name · ? = not recognised"}
          </span>
          {canEdit
            ? <button className="btn-s" onClick={() => (editing ? closeEditor() : openEditor())}>{editing ? "Done" : "Edit"}</button>
            : <span style={{ fontSize: 10, color: "#9ca3af" }}>editing needs the database</span>}
        </div>
      )}
    </div>
  );
}
