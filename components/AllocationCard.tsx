"use client";
import { useEffect, useMemo, useState } from "react";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { fmtCcy, fmtNum } from "@/lib/formatters";
import { COLORS } from "@/lib/constants";
import { EXPOSURES, classify, exposureColor, exposureKey, type ExposureSource } from "@/lib/exposure";
import type { Position } from "@/lib/types";

// Allocation by underlying exposure (default) or by IBKR's wrapper type. The
// exposure of each holding is guessed from its name (lib/exposure) and can be
// corrected here; corrections are stored server-side and apply from then on.

type Row = { p: Position; key: string; exposure: string; source: ExposureSource; value: number };

export default function AllocationCard({ positions, currency }: { positions: Position[]; currency: string }) {
  const [view, setView] = useState<"exposure" | "type">("exposure");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/exposures", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { overrides: Record<string, string> }) => { setOverrides(j.overrides || {}); setCanEdit(true); })
      .catch(() => setCanEdit(false));
  }, []);

  const rows: Row[] = useMemo(() => positions.map((p) => {
    const { exposure, source } = classify(p, overrides);
    return { p, key: exposureKey(p), exposure, source, value: p.positionValue * p.fxRate };
  }), [positions, overrides]);

  // Shares of gross exposure, so a short shows as a negative slice in the list
  // without distorting everyone else's percentage.
  const gross = rows.reduce((s, r) => s + Math.abs(r.value), 0) || 1;

  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    rows.forEach((r) => {
      const k = view === "exposure" ? r.exposure : (r.p.subCategory || r.p.assetClass || "Other");
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    });
    return [...m.entries()]
      .map(([name, items]) => ({
        name,
        items: items.sort((a, b) => Math.abs(b.value) - Math.abs(a.value)),
        value: items.reduce((s, r) => s + r.value, 0),
      }))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  }, [rows, view]);

  const colorOf = (name: string, i: number) => (view === "exposure" ? exposureColor(name) : COLORS[i % 12]);
  const pieData = groups.filter((g) => g.value > 0).map((g) => ({ name: g.name, value: +g.value.toFixed(2) }));

  const save = async (r: Row, exposure: string | null) => {
    setSaving(r.key);
    const prev = overrides;
    const next = { ...overrides };
    if (exposure == null) delete next[r.key]; else next[r.key] = exposure;
    setOverrides(next);
    try {
      const res = await fetch("/api/exposures", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: r.key, exposure }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`);
    } catch (e) {
      setOverrides(prev);
      alert(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
    }
    setSaving(null);
  };

  const onPick = (r: Row, v: string) => {
    if (v === "__auto") return save(r, null);
    if (v === "__custom") {
      const name = prompt(`Exposure for ${r.p.symbol}:`, r.exposure)?.trim();
      if (name) save(r, name.slice(0, 60));
      return;
    }
    save(r, v);
  };

  const customNames = [...new Set(Object.values(overrides) as string[])].filter((n) => !(EXPOSURES as readonly string[]).includes(n));

  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 6, flexWrap: "wrap" }}>
        <div className="st" style={{ marginBottom: 0 }}>Allocation</div>
        <div style={{ display: "flex", gap: 4 }}>
          <button className={`btn-s${view === "exposure" ? " act" : ""}`} onClick={() => setView("exposure")}>Exposure</button>
          <button className={`btn-s${view === "type" ? " act" : ""}`} onClick={() => { setView("type"); setEditing(false); }}>Type</button>
        </div>
      </div>

      <ResponsiveContainer width="100%" height={140}>
        <PieChart>
          <Pie data={pieData} cx="50%" cy="50%" innerRadius={34} outerRadius={62} dataKey="value" paddingAngle={2}>
            {pieData.map((d) => <Cell key={d.name} fill={colorOf(d.name, groups.findIndex((g) => g.name === d.name))} />)}
          </Pie>
          <Tooltip formatter={(v: number) => fmtCcy(v, currency)} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>

      {!editing && groups.map((g, i) => (
        <div key={g.name} style={{ padding: "5px 0", borderBottom: "1px solid #f3f4f6" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 8 }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ color: colorOf(g.name, i), marginRight: 5 }}>●</span>
              <span style={{ color: "#374151", fontWeight: 600 }}>{g.name}</span>
            </span>
            <span style={{ fontWeight: 700, flexShrink: 0 }} className={g.value < 0 ? "neg" : undefined}>{fmtNum(g.value / gross * 100, 1)}%</span>
          </div>
          {view === "exposure" && (
            <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 2, paddingLeft: 14, lineHeight: 1.5 }}>
              {g.items.map((r, j) => (
                <span key={r.key + j}>
                  {j > 0 && " · "}
                  {r.p.symbol}{r.p.position < 0 ? " (short)" : ""} {fmtNum(Math.abs(r.value) / gross * 100, 1)}%
                  {r.source === "fallback" && <span title="Not recognised — set it with Edit"> ?</span>}
                </span>
              ))}
            </div>
          )}
        </div>
      ))}

      {editing && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {[...rows].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).map((r) => (
            <div key={r.key} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <div style={{ flex: "0 0 auto", minWidth: 54 }}>
                <div style={{ fontWeight: 700 }}>{r.p.symbol}</div>
                <div style={{ fontSize: 9.5, color: r.source === "override" ? "#2563eb" : "#9ca3af" }}>
                  {r.source === "override" ? "manual" : r.source === "rule" ? "auto" : "unknown"}
                </div>
              </div>
              <select
                value={r.source === "override" ? r.exposure : "__auto"}
                onChange={(e) => onPick(r, e.target.value)}
                disabled={saving === r.key}
                title={r.p.description}
                style={{ flex: 1, minWidth: 0, padding: "5px 6px", border: "1px solid #e5e7eb", borderRadius: 6, fontSize: 12, fontFamily: "inherit", background: "#fff" }}
              >
                <option value="__auto">Auto: {classify(r.p).exposure}</option>
                {EXPOSURES.map((x) => <option key={x} value={x}>{x}</option>)}
                {customNames.map((x) => <option key={x} value={x}>{x}</option>)}
                <option value="__custom">Custom…</option>
              </select>
            </div>
          ))}
        </div>
      )}

      {view === "exposure" && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, gap: 8 }}>
          <span style={{ fontSize: 10, color: "#9ca3af" }}>
            {editing ? "Changes save immediately" : "Guessed from each holding's name · ? = not recognised"}
          </span>
          {canEdit
            ? <button className="btn-s" onClick={() => setEditing((v) => !v)}>{editing ? "Done" : "Edit"}</button>
            : <span style={{ fontSize: 10, color: "#9ca3af" }}>editing needs the database</span>}
        </div>
      )}
    </div>
  );
}
