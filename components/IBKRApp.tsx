"use client";
import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { CSS } from "@/lib/constants";
import { fmtCcy } from "@/lib/formatters";
import { xirr } from "@/lib/math";
import { parseFlexXMLMulti, parseIBDate, type MultiAccountData } from "@/lib/parser";
import { portfolioApi } from "@/lib/portfolio-client";
import OverviewTab from "@/components/tabs/OverviewTab";
import IRRTab from "@/components/tabs/IRRTab";
import CashTab from "@/components/tabs/CashTab";
import TransactionsTab from "@/components/tabs/TransactionsTab";
import BenchmarksTab from "@/components/tabs/BenchmarksTab";
import DividendsTab from "@/components/tabs/DividendsTab";
import ForecastTab from "@/components/tabs/ForecastTab";
import CalendarTab from "@/components/tabs/CalendarTab";
import SettingsPanel, { tokenDaysLeft, type FlexStatus } from "@/components/SettingsPanel";
import LeverageCard from "@/components/LeverageCard";
import MarginSimulator from "@/components/MarginSimulator";
import StackTables from "@/components/StackTables";
import type { ParsedData, Benchmarks, StoredPortfolio } from "@/lib/types";

const TABS = ["overview", "irr", "cash", "transactions", "benchmarks", "dividends", "forecast", "calendar", "margin"] as const;
type Tab = typeof TABS[number];
const TAB_LABELS: Record<Tab, string> = {
  overview: "Overview", irr: "Returns & IRR",
  cash: "Cash", transactions: "Transactions", benchmarks: "Benchmarks", dividends: "Dividends", forecast: "Forecast dividends", calendar: "Dividend calendar", margin: "Margin debt analysis",
};

/* ─── helpers ─── */
// "20260101" → "01/01/2026"
const fmtYmd = (s: string | null) => (s && /^\d{8}$/.test(s) ? `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}` : s ?? "");
// Default view for a freshly loaded file: the sum when there is one, else the only account.
const defaultAccountSel = (m: MultiAccountData) => (m.combined ? "all" : m.accounts[0].account.id);

/* ─── UploadModal ─── */
function UploadModal({
  pending, portfolios, onSaveNew, onUpdate, onSkip, saving, error,
}: {
  pending: { xml: string; fileName: string; parsed: ParsedData };
  portfolios: StoredPortfolio[];
  onSaveNew: (name: string) => void;
  onUpdate: (id: string) => void;
  onSkip: () => void;
  saving: boolean;
  error: string;
}) {
  const [newName, setNewName] = useState(
    pending.parsed.account.alias || pending.parsed.account.name || pending.fileName.replace(".xml", "")
  );
  const [mode, setMode] = useState<"new" | "update">(portfolios.length > 0 ? "update" : "new");

  const acct = pending.parsed.account;

  return (
    <>
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 300 }} onClick={onSkip} />
      <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", background: "#fff", borderRadius: 14, padding: 0, width: 480, maxWidth: "95vw", maxHeight: "90vh", overflowY: "auto", zIndex: 301, boxShadow: "0 8px 48px rgba(0,0,0,.22)" }}>

        {/* Header */}
        <div style={{ padding: "20px 24px 16px", borderBottom: "1px solid #f3f4f6" }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#111827", marginBottom: 4 }}>📄 File loaded</div>
          <div style={{ fontSize: 13, color: "#6b7280" }}>
            {pending.fileName} &nbsp;·&nbsp; {acct.alias || acct.id} &nbsp;·&nbsp; {acct.fromDate} → {acct.toDate}
          </div>
          {error && (
            <div style={{ marginTop: 10, padding: "8px 12px", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 6, fontSize: 12, color: "#dc2626" }}>
              ⚠ {error}
            </div>
          )}
        </div>

        {/* Mode tabs */}
        <div style={{ display: "flex", borderBottom: "1px solid #f3f4f6" }}>
          {portfolios.length > 0 && (
            <button
              onClick={() => setMode("update")}
              style={{ flex: 1, padding: "12px 0", background: "none", border: "none", borderBottom: mode === "update" ? "2px solid #2563eb" : "2px solid transparent", color: mode === "update" ? "#2563eb" : "#6b7280", fontWeight: mode === "update" ? 700 : 400, fontSize: 13, cursor: "pointer", fontFamily: "inherit" }}
            >
              Update existing portfolio
            </button>
          )}
          <button
            onClick={() => setMode("new")}
            style={{ flex: 1, padding: "12px 0", background: "none", border: "none", borderBottom: mode === "new" ? "2px solid #2563eb" : "2px solid transparent", color: mode === "new" ? "#2563eb" : "#6b7280", fontWeight: mode === "new" ? 700 : 400, fontSize: 13, cursor: "pointer", fontFamily: "inherit" }}
          >
            Save as new portfolio
          </button>
        </div>

        <div style={{ padding: "20px 24px" }}>

          {/* UPDATE mode */}
          {mode === "update" && (
            <div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 12 }}>
                Select which portfolio to replace with this new data:
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {portfolios.map((p) => (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", border: "1px solid #e5e7eb", borderRadius: 8, background: "#f9fafb" }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: "#111827" }}>{p.name}</div>
                      <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>
                        {[p.account_currency, `${fmtYmd(p.from_date)} → ${fmtYmd(p.to_date)}`].filter(Boolean).join(" · ")}
                        {p.nav_ending != null && ` · ${fmtCcy(p.nav_ending, p.account_currency ?? "EUR")}`}
                      </div>
                    </div>
                    <button
                      className="btn-p"
                      style={{ fontSize: 12, padding: "5px 14px" }}
                      onClick={() => onUpdate(p.id)}
                      disabled={saving}
                    >
                      {saving ? "…" : "Replace"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* NEW mode */}
          {mode === "new" && (
            <div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 8 }}>Portfolio name:</div>
              <input
                style={{ width: "100%", padding: "9px 12px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 14, fontFamily: "inherit", outline: "none", marginBottom: 14, boxSizing: "border-box" }}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && onSaveNew(newName)}
                autoFocus={mode === "new"}
                placeholder="My Portfolio"
              />
              <button
                className="btn-p"
                style={{ width: "100%" }}
                onClick={() => onSaveNew(newName || pending.fileName)}
                disabled={saving}
              >
                {saving ? "Saving…" : "Save as new portfolio"}
              </button>
            </div>
          )}

          {/* Skip */}
          <div style={{ textAlign: "center", marginTop: 16 }}>
            <button
              onClick={onSkip}
              style={{ background: "none", border: "none", color: "#9ca3af", fontSize: 12, cursor: "pointer", fontFamily: "inherit", textDecoration: "underline" }}
            >
              Just view without saving
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

/* ─── Main app ─── */
export default function IBKRApp() {
  const [multi, setMulti] = useState<MultiAccountData | null>(null);
  const [accountSel, setAccountSel] = useState<string>("all");
  // What the tabs render: one account, or all of them summed. Derived from the
  // per-account parse so switching is instant and never re-reads the XML.
  // Names given to accounts in the app (stored server-side); they win over
  // IBKR's alias, which the Flex query may not even include.
  const [accountNames, setAccountNames] = useState<Record<string, string>>({});
  const acctLabel = (a: { id: string; alias: string; name: string }) => accountNames[a.id] || a.alias || a.name || a.id;
  const data = useMemo<ParsedData | null>(() => {
    if (!multi) return null;
    const named = (d: ParsedData): ParsedData =>
      accountNames[d.account.id] ? { ...d, account: { ...d.account, alias: accountNames[d.account.id] } } : d;
    if (accountSel !== "all") {
      const one = multi.accounts.find((a) => a.account.id === accountSel);
      if (one) return named(one);
    }
    return multi.combined ?? named(multi.accounts[0]);
  }, [multi, accountSel, accountNames]);

  useEffect(() => {
    fetch("/api/account-names", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { names?: Record<string, string> }) => setAccountNames(j.names || {}))
      .catch(() => { /* no database: IBKR's aliases only */ });
  }, []);

  const renameAccount = async (id: string, current: string) => {
    const input = prompt("Name for this account (leave empty to use IBKR's):", current === id ? "" : current);
    if (input == null) return;
    const name = input.trim().slice(0, 40);
    const prev = accountNames;
    setAccountNames((n) => { const x = { ...n }; if (name) x[id] = name; else delete x[id]; return x; });
    try {
      const r = await fetch("/api/account-names", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId: id, name: name || null }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
    } catch (e) {
      setAccountNames(prev);
      alert(`Could not save the name: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const [fileName, setFileName] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [benchmarks, setBenchmarks] = useState<Benchmarks | null>(null);
  const [initLoading, setInitLoading] = useState(true);

  const [portfolios, setPortfolios] = useState<StoredPortfolio[]>([]);
  const [activePortfolioId, setActivePortfolioId] = useState<string | null>(null);
  const [showPortfolioPanel, setShowPortfolioPanel] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [pendingXml, setPendingXml] = useState<{ xml: string; fileName: string; parsed: ParsedData } | null>(null);

  const uploadRef = useRef<HTMLInputElement>(null);
  // false once the server reports it has no DATABASE_URL
  const [dbOk, setDbOk] = useState(true);

  /* ── Portfolio API (server-side Neon) ── */
  const loadPortfolios = useCallback(async (): Promise<StoredPortfolio[] | null> => {
    try {
      const { configured, rows } = await portfolioApi.list();
      setDbOk(configured);
      setPortfolios(rows);
      return rows;
    } catch { return null; /* network error: keep whatever we had */ }
  }, []);

  const loadPortfolioById = useCallback(async (id: string) => {
    try {
      const got = await portfolioApi.get(id);
      if (!got) return;
      const m = parseFlexXMLMulti(got.xml);
      setMulti(m); setAccountSel(defaultAccountSel(m));
      setFileName(got.fileName);
      setBenchmarks(null);
      setActivePortfolioId(id);
      setTab("overview");
    } catch (e) { console.error(e); }
  }, []);

  const saveNewPortfolio = async (xml: string, fn: string, name: string) => {
    if (!dbOk) { setSaveError("Database not configured — set DATABASE_URL on the server."); return; }
    setSaving(true); setSaveError("");
    try {
      const newId = await portfolioApi.create(name, fn, xml);
      setActivePortfolioId(newId);
      localStorage.setItem("ibkr_last_portfolio", newId);
      await loadPortfolios();
      setPendingXml(null);
    } catch (e: unknown) { setSaveError(e instanceof Error ? e.message : String(e)); }
    setSaving(false);
  };

  const updatePortfolio = async (id: string, xml: string, fn: string) => {
    if (!dbOk) { setSaveError("Database not configured — set DATABASE_URL on the server."); return; }
    setSaving(true); setSaveError("");
    try {
      // The row keeps its name; the server derives the summary fields from the XML
      await portfolioApi.update(id, fn, xml);
      setActivePortfolioId(id);
      localStorage.setItem("ibkr_last_portfolio", id);
      await loadPortfolios();
      setPendingXml(null);
    } catch (e: unknown) { setSaveError(e instanceof Error ? e.message : String(e)); }
    setSaving(false);
  };

  const deletePortfolio = async (id: string) => {
    if (!confirm("Delete this portfolio? This cannot be undone.")) return;
    try { await portfolioApi.remove(id); } catch (e: unknown) { alert(e instanceof Error ? e.message : String(e)); return; }
    if (activePortfolioId === id) {
      setMulti(null); setActivePortfolioId(null);
      localStorage.removeItem("ibkr_last_portfolio");
    }
    await loadPortfolios();
    setShowPortfolioPanel(false);
  };

  /* ── Init ── */
  useEffect(() => {
    (async () => {
      const rows = await loadPortfolios();
      // Open a portfolio straight away. The last one used is remembered per
      // device (localStorage), so a phone or tablet that never opened one would
      // land on the upload page; fall back to the most recently updated
      // portfolio — the daily IBKR sync, normally.
      let lastId: string | null = null;
      try { lastId = localStorage.getItem("ibkr_last_portfolio"); } catch { /* storage blocked */ }
      const pick = rows?.find((r) => r.id === lastId)?.id
        ?? [...(rows ?? [])].sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at))[0]?.id
        ?? (rows == null ? lastId : null); // offline list: still try the remembered one
      if (pick) await loadPortfolioById(pick);
      setInitLoading(false);
    })();
  }, [loadPortfolios, loadPortfolioById]);

  /* ── File upload ── */
  const handleFile = async (f: File) => {
    try {
      const xml = await f.text();
      const m = parseFlexXMLMulti(xml);
      const parsed = m.combined ?? m.accounts[0];
      // Show in UI immediately
      setMulti(m); setAccountSel(defaultAccountSel(m)); setFileName(f.name); setBenchmarks(null); setTab("overview");
      setSaveError("");
      // Then show the save modal
      setPendingXml({ xml, fileName: f.name, parsed });
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
    }
  };

  /* ── Refresh from IBKR (Flex Web Service) ── */
  const [flexConfigured, setFlexConfigured] = useState(false);
  const [flexStatus, setFlexStatus] = useState<FlexStatus | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // seconds since the refresh started: IBKR can take minutes when it is busy
  const [refreshSecs, setRefreshSecs] = useState(0);
  useEffect(() => {
    if (!refreshing) return;
    setRefreshSecs(0);
    const t0 = Date.now();
    const id = setInterval(() => setRefreshSecs(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [refreshing]);
  useEffect(() => {
    fetch("/api/flex?probe=1")
      .then((r) => r.json())
      .then((j: { configured?: boolean; tokenExpires?: string | null }) => {
        setFlexConfigured(!!j.configured);
        setFlexStatus({ configured: !!j.configured, tokenExpires: j.tokenExpires ?? null });
      })
      .catch(() => { /* route absent or offline: keep the button hidden */ });
  }, []);

  const refreshFromIBKR = async () => {
    setRefreshing(true);
    try {
      const r = await fetch("/api/flex", { method: "POST" });
      // A timed-out function answers with an HTML page, not JSON.
      const j = (await r.json().catch(() => ({ error: r.status === 504 ? "the server ran out of time waiting for IBKR (busy) — try again later" : `HTTP ${r.status}` }))) as { error?: string; portfolioId?: string };
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await loadPortfolios();
      if (j.portfolioId) {
        await loadPortfolioById(j.portfolioId);
        localStorage.setItem("ibkr_last_portfolio", j.portfolioId);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      alert(`IBKR refresh failed: ${msg}`);
      // An expired or invalid token: open the renewal guide.
      if (/IBKR (1012|1015)\b/.test(msg)) setShowSettings(true);
    }
    setRefreshing(false);
  };

  /* ── Portfolio XIRR ── */
  const { portIrr, irrNote } = useMemo(() => {
    if (!data) return { portIrr: null, irrNote: "" };
    const { deposits: txn, nav, account, transfers } = data;
    const from = parseIBDate(account.fromDate) || new Date(new Date().getFullYear(), 0, 1);
    const to = parseIBDate(account.toDate) || new Date();
    if ((+to - +from) / 86400000 < 7) return { portIrr: null, irrNote: "Period < 7 days" };
    const flows: { date: Date; amount: number }[] = [];
    const iv = (nav.startingValue || 0) + (nav.assetTransfers || 0);
    if (iv > 0) flows.push({ date: from, amount: -iv });
    for (const d of txn) {
      const dt = d.date || parseIBDate(d.dateTime);
      if (!dt) continue;
      flows.push({ date: dt, amount: -(d.amount * d.fxRate) });
    }
    for (const t of transfers || []) {
      if (t.date && t.amount !== 0) flows.push({ date: t.date, amount: -(t.amount * t.fxRate) });
    }
    flows.push({ date: to, amount: nav.endingValue });
    flows.sort((a, b) => +a.date - +b.date);
    if (!flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0) || flows.length < 2)
      return { portIrr: null, irrNote: "Insufficient data" };
    const r = xirr(flows);
    return { portIrr: r, irrNote: r == null ? "XIRR did not converge" : "" };
  }, [data]);

  /* ── Layout: sticky tab bar under the header, active tab kept in view ── */
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  useEffect(() => {
    const h = headerRef.current, root = rootRef.current;
    if (!h || !root) return;
    const set = () => root.style.setProperty("--hdr-h", `${h.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(h);
    return () => ro.disconnect();
  }, [data]);
  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [tab]);

  /* ── Loading ── */
  if (initLoading) return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f9fafb" }}>
      <style>{CSS}</style>
      <div style={{ fontSize: 16, color: "#6b7280" }}>Loading…</div>
    </div>
  );

  /* ── Empty state ── */
  if (!data) return (
    <div style={{ background: "#f9fafb", minHeight: "100vh" }}>
      <style>{CSS}</style>
      <input ref={uploadRef} type="file" accept=".xml" style={{ display: "none" }} onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])} />

      <div style={{ maxWidth: 560, margin: "0 auto", padding: "48px 24px" }}>
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{ fontSize: 28, fontWeight: 700, color: "#111827", marginBottom: 4 }}>IBKR Monitor</div>
          <div style={{ fontSize: 13, color: "#6b7280" }}>Interactive Brokers · portfolio analysis</div>
        </div>

        {/* Database warning */}
        {!dbOk && (
          <div style={{ padding: "12px 16px", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, fontSize: 12, color: "#dc2626", marginBottom: 20, lineHeight: 1.6 }}>
            <strong>⚠ Database not configured</strong> — portfolios won&apos;t be saved.<br />
            In Vercel → Project → Settings → Environment Variables, add <code>DATABASE_URL</code> (the Neon connection string), then redeploy.
          </div>
        )}

        {/* Upload */}
        <div
          className="card"
          style={{ border: "2px dashed #d1d5db", cursor: "pointer", marginBottom: 24, textAlign: "center" }}
          onClick={() => uploadRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); e.dataTransfer.files[0] && handleFile(e.dataTransfer.files[0]); }}
        >
          <div style={{ padding: "28px 0" }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>📄</div>
            <div style={{ fontSize: 14, color: "#374151", marginBottom: 6, fontWeight: 500 }}>Drop Flex XML here · or click to browse</div>
            <div style={{ fontSize: 12, color: "#9ca3af" }}>Open Positions · Cash Transactions · Trades · Change in NAV</div>
          </div>
        </div>

        {flexConfigured && (
          <button className="btn-p" style={{ width: "100%", marginBottom: 24 }} onClick={refreshFromIBKR} disabled={refreshing}>
            {refreshing ? `Fetching from IBKR… ${refreshSecs}s` : "⟳ Fetch latest statement from IBKR"}
          </button>
        )}

        {/* Saved portfolios */}
        {portfolios.length > 0 && (
          <div className="card">
            <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 12 }}>Saved portfolios</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {portfolios.map((p) => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 8 }}>
                  <button
                    onClick={() => { loadPortfolioById(p.id); localStorage.setItem("ibkr_last_portfolio", p.id); }}
                    style={{ flex: 1, background: "none", border: "none", cursor: "pointer", textAlign: "left", fontFamily: "inherit", padding: 0 }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 14, color: "#111827" }}>{p.name}</div>
                    <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 3 }}>
                      {[p.account_currency, `${fmtYmd(p.from_date)} → ${fmtYmd(p.to_date)}`].filter(Boolean).join(" · ")}
                      {p.nav_ending != null && ` · NAV ${fmtCcy(p.nav_ending, p.account_currency ?? "EUR")}`}
                    </div>
                  </button>
                  <button onClick={() => deletePortfolio(p.id)} style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 6, cursor: "pointer", color: "#dc2626", fontSize: 12, padding: "4px 10px", fontFamily: "inherit", fontWeight: 600 }}>Delete</button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {pendingXml && (
        <UploadModal
          pending={pendingXml}
          portfolios={portfolios}
          onSaveNew={(name) => saveNewPortfolio(pendingXml.xml, pendingXml.fileName, name)}
          onUpdate={(id) => updatePortfolio(id, pendingXml.xml, pendingXml.fileName)}
          onSkip={() => setPendingXml(null)}
          saving={saving}
          error={saveError}
        />
      )}
    </div>
  );

  /* ── Main dashboard ── */
  const pnlTotal = data.positions.reduce((s, p) => s + p.unrealizedPnlBase, 0);
  const activePortfolioName = portfolios.find((p) => p.id === activePortfolioId)?.name || data.account.alias || data.account.name || data.account.id;

  // Settings & help. Red dot: token expiring within a month (or expired), or data stale for days.
  const gear = (cls: string) => {
    const days = tokenDaysLeft(flexStatus);
    const to = parseIBDate(data.account.toDate);
    const stale = to ? (Date.now() - +to) / 86400000 > 4 : false;
    const warn = (days != null && days <= 30) || stale;
    return (
      <button className={`btn-s ${cls}`} onClick={() => setShowSettings(true)} aria-label="Settings and help"
        title={days != null && days <= 30 ? (days < 0 ? "IBKR token expired" : `IBKR token expires in ${days} days`) : "Settings and help"}
        style={{ position: "relative", fontSize: 15, padding: "3px 9px", lineHeight: "20px" }}>
        ⚙
        {warn && <span style={{ position: "absolute", top: -3, right: -3, width: 9, height: 9, borderRadius: 5, background: "#dc2626", border: "2px solid #fff" }} />}
      </button>
    );
  };

  return (
    <div className="app-root" ref={rootRef} style={{ color: "#374151", minHeight: "100vh" }}>
      <style>{CSS}</style>
      <StackTables />
      <input ref={uploadRef} type="file" accept=".xml" style={{ display: "none" }} onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])} />

      {/* Header */}
      <div className="app-header" ref={headerRef}>
       <div className="app-wrap app-header-row">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 700, fontSize: 16, color: "#111827" }}>IBKR</span>
          <button
            onClick={() => setShowPortfolioPanel((v) => !v)}
            style={{ background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 7, padding: "4px 10px", cursor: "pointer", fontSize: 12, color: "#374151", fontFamily: "inherit", display: "flex", alignItems: "center", gap: 5, fontWeight: 600, maxWidth: "38vw", overflow: "hidden" }}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activePortfolioName}</span>
            <span style={{ fontSize: 10, color: "#9ca3af", flexShrink: 0 }}>▼</span>
          </button>
          {multi && multi.accounts.length > 1 && (
            <select
              value={accountSel}
              onChange={(e) => setAccountSel(e.target.value)}
              title="Which account to show"
              style={{ padding: "4px 8px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 12, color: "#374151", background: "#f9fafb", fontFamily: "inherit", fontWeight: 600, cursor: "pointer", outline: "none" }}
            >
              {multi.combined && <option value="all">All accounts</option>}
              {multi.accounts.map((a) => (
                <option key={a.account.id} value={a.account.id}>
                  {acctLabel(a.account) === a.account.id ? a.account.id : `${acctLabel(a.account)} (${a.account.id})`}
                </option>
              ))}
            </select>
          )}
          {multi && accountSel !== "all" && (() => {
            const a = multi.accounts.find((x) => x.account.id === accountSel)?.account;
            if (!a) return null;
            return (
              <button
                onClick={() => renameAccount(a.id, acctLabel(a))}
                title={`Rename ${a.id}`}
                style={{ background: "none", border: "1px solid #e5e7eb", borderRadius: 7, padding: "3px 8px", cursor: "pointer", fontSize: 12, color: "#6b7280", fontFamily: "inherit" }}
              >✎</button>
            );
          })()}
          {gear("hdr-gear-phone")}
          {(() => {
            // How fresh the numbers are: the statement's last day, and when this
            // portfolio was last saved (the daily IBKR sync, or an upload).
            const to = parseIBDate(data.account.toDate);
            if (!to) return null;
            const ageDays = Math.floor((Date.now() - +to) / 86400000);
            const synced = portfolios.find((p) => p.id === activePortfolioId)?.updated_at;
            const syncedAt = synced ? new Date(synced) : null;
            return (
              <span
                className="hdr-asof"
                title={syncedAt ? `Last synced ${syncedAt.toLocaleString("en-GB")}` : undefined}
                style={{ fontSize: 11, color: ageDays > 4 ? "#b45309" : "#6b7280", whiteSpace: "nowrap" }}
              >
                Data as of <strong>{to.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })}</strong>
                {syncedAt && (
                  <span className="hdr-synced" style={{ color: "#9ca3af" }}>
                    {" · synced "}{syncedAt.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} {syncedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
              </span>
            );
          })()}
          {!dbOk && <span className="pill pill-r" style={{ fontSize: 10 }}>DB ✗</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ textAlign: "right" }}>
            <div className="hdr-nav" style={{ fontSize: 16, fontWeight: 700, color: "#111827" }}>{fmtCcy(data.nav.endingValue, data.account.currency)}</div>
            <div style={{ fontSize: 10, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".06em" }}>NAV</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: pnlTotal >= 0 ? "#16a34a" : "#dc2626" }}>{pnlTotal >= 0 ? "▲" : "▼"} {fmtCcy(Math.abs(pnlTotal), data.account.currency)}</div>
            <div style={{ fontSize: 10, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".06em" }}>P&L</div>
          </div>
          {flexConfigured && (
            <button className="btn-p" style={{ fontSize: 12, padding: "5px 12px" }} onClick={refreshFromIBKR} disabled={refreshing} title="Fetch the latest statement from IBKR">
              {refreshing ? `⟳ ${refreshSecs}s` : "⟳ IBKR"}
            </button>
          )}
          <button className="btn-s" style={{ fontSize: 12, padding: "5px 12px" }} onClick={() => uploadRef.current?.click()} title="Upload a Flex XML">Upload</button>
          {gear("hdr-gear-wide")}
        </div>
       </div>
      </div>

      {/* Portfolio switcher panel */}
      {showPortfolioPanel && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 199 }} onClick={() => setShowPortfolioPanel(false)} />
          <div style={{ position: "fixed", top: 54, left: 8, right: 8, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 12, padding: 16, boxShadow: "0 4px 24px rgba(0,0,0,.12)", maxWidth: 380, zIndex: 200 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 10 }}>Portfolios</div>
            {portfolios.length === 0 && <div style={{ fontSize: 13, color: "#9ca3af", padding: "6px 0 10px" }}>No portfolios saved yet.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 340, overflowY: "auto", marginBottom: 10 }}>
              {portfolios.map((p) => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", background: p.id === activePortfolioId ? "#eff6ff" : "#f9fafb", border: `1px solid ${p.id === activePortfolioId ? "#bfdbfe" : "#e5e7eb"}`, borderRadius: 8 }}>
                  <button
                    onClick={() => { loadPortfolioById(p.id); localStorage.setItem("ibkr_last_portfolio", p.id); setShowPortfolioPanel(false); }}
                    style={{ flex: 1, background: "none", border: "none", cursor: "pointer", textAlign: "left", fontFamily: "inherit", padding: 0 }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13, color: "#111827" }}>{p.name}</div>
                    <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>
                      {[p.account_currency, `${fmtYmd(p.from_date)} → ${fmtYmd(p.to_date)}`].filter(Boolean).join(" · ")}
                      {p.nav_ending != null && ` · ${fmtCcy(p.nav_ending, p.account_currency ?? "EUR")}`}
                    </div>
                  </button>
                  <button
                    onClick={() => deletePortfolio(p.id)}
                    style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 6, cursor: "pointer", color: "#dc2626", fontSize: 11, padding: "3px 10px", fontFamily: "inherit", fontWeight: 600, whiteSpace: "nowrap" }}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
            <button className="btn-p" style={{ width: "100%", fontSize: 12 }} onClick={() => { setShowPortfolioPanel(false); uploadRef.current?.click(); }}>
              Upload / add new portfolio
            </button>
          </div>
        </>
      )}

      {/* Tabs */}
      <div className="app-tabs">
        <div className="app-wrap app-tabs-scroll">
          {TABS.map((t) => (
            <button key={t} ref={(el) => { tabRefs.current[t] = el; }} onClick={() => setTab(t)} className={`tab-btn${tab === t ? " act" : ""}`}>
              {TAB_LABELS[t]}
            </button>
          ))}
        </div>
      </div>

      {showSettings && (() => {
        const synced = portfolios.find((p) => p.id === activePortfolioId)?.updated_at;
        return (
          <SettingsPanel status={flexStatus} dataAsOf={parseIBDate(data.account.toDate)}
            syncedAt={synced ? new Date(synced) : null} onClose={() => setShowSettings(false)} />
        );
      })()}

      {/* Content */}
      <div className="content-pad app-wrap" style={{ padding: 16 }}>
        {tab === "overview"      && <OverviewTab data={data} />}
        {tab === "irr"           && <IRRTab data={data} portIrr={portIrr} irrNote={irrNote} />}
        {tab === "cash"          && <CashTab data={data} />}
        {tab === "transactions"  && <TransactionsTab data={data} />}
        {tab === "benchmarks"    && <BenchmarksTab data={data} benchmarks={benchmarks} setBenchmarks={setBenchmarks} />}
        {tab === "dividends"     && <DividendsTab data={data} />}
        {tab === "forecast"      && <ForecastTab data={data} />}
        {tab === "calendar"      && <CalendarTab data={data} />}
        {tab === "margin"        && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <MarginSimulator data={data} />
            <div className="st" style={{ margin: "8px 0 0" }}>History</div>
            <LeverageCard data={data} />
          </div>
        )}
      </div>

      {/* Upload modal (also shown while viewing data) */}
      {pendingXml && (
        <UploadModal
          pending={pendingXml}
          portfolios={portfolios}
          onSaveNew={(name) => saveNewPortfolio(pendingXml.xml, pendingXml.fileName, name)}
          onUpdate={(id) => updatePortfolio(id, pendingXml.xml, pendingXml.fileName)}
          onSkip={() => setPendingXml(null)}
          saving={saving}
          error={saveError}
        />
      )}
    </div>
  );
}
