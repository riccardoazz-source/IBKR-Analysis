"use client";
import { useEffect, type ReactNode } from "react";

// Settings & help, behind the gear in the header: how fresh the data is, when
// the IBKR Flex token expires (if IBKR_FLEX_TOKEN_EXPIRES is set on Vercel) and
// the step-by-step guide for replacing the token once a year. The "screens"
// are drawings of the IBKR and Vercel pages, not screenshots: they show where
// to click, and the real pages may differ in detail.

export interface FlexStatus {
  configured: boolean;
  /** yyyy-mm-dd, from IBKR_FLEX_TOKEN_EXPIRES */
  tokenExpires: string | null;
}

/** Days until the token expires (negative once expired), or null when unknown. */
export function tokenDaysLeft(s: FlexStatus | null): number | null {
  if (!s?.tokenExpires) return null;
  const t = Date.parse(`${s.tokenExpires}T23:59:59Z`);
  return isNaN(t) ? null : Math.floor((t - Date.now()) / 86400000);
}

const RED = "#dc2626";
const fmtDay = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" });

export default function SettingsPanel({ status, dataAsOf, syncedAt, onClose }: {
  status: FlexStatus | null;
  dataAsOf: Date | null;
  syncedAt: Date | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const days = tokenDaysLeft(status);
  const staleDays = dataAsOf ? Math.floor((Date.now() - +dataAsOf) / 86400000) : null;

  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <div style={{ fontSize: 20, fontWeight: 800 }}>Impostazioni e aiuto</div>
          <button className="btn-s" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="st" style={{ marginBottom: 8 }}>Stato</div>
        <div style={{ marginBottom: 18 }}><table className="tbl-compact set-status"><tbody>
          <tr><td style={{ color: "#6b7280" }}>Dati aggiornati al</td>
            <td style={{ textAlign: "right", fontWeight: 600, color: staleDays != null && staleDays > 4 ? "#b45309" : undefined }}>
              {dataAsOf ? dataAsOf.toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "—"}
            </td></tr>
          <tr><td style={{ color: "#6b7280" }}>Ultima sincronizzazione</td>
            <td style={{ textAlign: "right" }}>{syncedAt ? syncedAt.toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</td></tr>
          <tr><td style={{ color: "#6b7280" }}>Aggiornamento automatico IBKR</td>
            <td style={{ textAlign: "right" }}>{status?.configured ? "attivo · ogni giorno verso le 13:00" : "non configurato"}</td></tr>
          <tr><td style={{ color: "#6b7280" }}>Scadenza token IBKR</td>
            <td style={{ textAlign: "right", fontWeight: 600, color: days != null && days <= 30 ? RED : undefined }}>
              {status?.tokenExpires
                ? <>{fmtDay(status.tokenExpires)} · {days! < 0 ? "scaduto" : days === 0 ? "scade oggi" : `tra ${days} giorni`}</>
                : <span style={{ fontWeight: 400, color: "#9ca3af" }}>non impostata (vedi passo 4)</span>}
            </td></tr>
        </tbody></table></div>

        {staleDays != null && staleDays > 4 && (
          <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: "8px 12px", fontSize: 12.5, color: "#92400e", marginBottom: 16 }}>
            I dati sono fermi da {staleDays} giorni. Premi <strong>⟳ IBKR</strong>: se l&apos;errore dice <strong>1012</strong> o <strong>1015</strong> il token
            è scaduto, segui la guida qui sotto.
          </div>
        )}

        <div className="st" style={{ marginBottom: 4 }}>Quando il token IBKR scade (una volta l&apos;anno)</div>
        <p style={{ fontSize: 12.5, color: "#6b7280", marginBottom: 12, lineHeight: 1.5 }}>
          Il token non si può prolungare: se ne genera uno nuovo in IBKR e lo si mette su Vercel. Le query e il Query ID
          restano gli stessi. Ci vogliono circa 5 minuti.
        </p>

        <Step n={1} title="Apri le Flex Queries in IBKR">
          Entra nel sito IBKR (Client Portal) dal computer e vai su <strong>Performance &amp; Reports → Flex Queries</strong>.
          <Frame url="interactivebrokers.ie/AccountManagement/…">
            <div style={{ display: "flex", gap: 14, fontSize: 11, padding: "8px 10px", borderBottom: "1px solid #e5e7eb", color: "#374151" }}>
              <span>Portfolio</span><span>Trade</span><span>…</span>
              <span style={{ color: "#2563eb", fontWeight: 700, position: "relative" }}>
                Performance &amp; Reports
                <span style={{ position: "absolute", top: 18, left: 0, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 6, boxShadow: "0 4px 12px rgba(0,0,0,.1)", padding: 4, width: 130, fontWeight: 400, color: "#374151", zIndex: 1 }}>
                  <span style={{ display: "block", padding: "3px 6px" }}>Statements</span>
                  <Hit block>Flex Queries</Hit>
                  <span style={{ display: "block", padding: "3px 6px" }}>Tax Documents</span>
                </span>
              </span>
            </div>
            <div style={{ height: 70 }} />
          </Frame>
        </Step>

        <Step n={2} title="Apri la configurazione del Flex Web Service">
          A destra, nel riquadro <strong>Flex Web Service Configuration</strong>, clicca l&apos;<strong>ingranaggio blu</strong>.
          <Frame url="interactivebrokers.ie/AccountManagement/…?action=FlexQueries">
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 8, padding: 10 }}>
              <Box title="Activity Flex Query">
                <Line>APP PROFIT</Line><Line>Claude</Line>
              </Box>
              <Box title="Flex Web Service Configuration" action={<Hit round>⚙</Hit>}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#374151" }}><span>Status</span><span>Enabled</span></div>
              </Box>
            </div>
          </Frame>
        </Step>

        <Step n={3} title="Genera un nuovo token e copialo">
          Scegli la <strong>scadenza più lunga</strong> (di solito 1 anno), premi <strong>Generate New Token</strong> e copia il codice.
          Annota la data di scadenza: serve al passo 4. Non incollare il token in chat o in messaggi.
          <Frame url="interactivebrokers.ie/AccountManagement/…">
            <div style={{ padding: 12 }}>
              <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 10, maxWidth: 300, margin: "0 auto", background: "#fff" }}>
                <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 8 }}>Flex Web Service Configuration</div>
                <Field label="Token expiration"><Hit>1 Year ▾</Hit></Field>
                <Field label="Current token"><span style={{ fontFamily: "monospace", color: "#9ca3af" }}>••••••••••••</span></Field>
                <div style={{ textAlign: "right", marginTop: 8 }}><Hit button>Generate New Token</Hit></div>
              </div>
            </div>
          </Frame>
        </Step>

        <Step n={4} title="Metti il token nuovo su Vercel">
          Su <strong>vercel.com</strong> apri il progetto dell&apos;app → <strong>Settings → Environment Variables</strong>.
          Su <code>IBKR_FLEX_TOKEN</code> premi <strong>⋯ → Edit</strong>, incolla il token nuovo e salva.
          Per avere il promemoria qui nell&apos;app, crea o aggiorna anche <code>IBKR_FLEX_TOKEN_EXPIRES</code> con la data di
          scadenza nel formato <code>2027-12-27</code>: un mese prima la rotellina diventa rossa.
          <Frame url="vercel.com/…/settings/environment-variables">
            <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", minHeight: 110 }}>
              <div style={{ borderRight: "1px solid #e5e7eb", padding: 8, fontSize: 10, color: "#6b7280", lineHeight: 2 }}>
                <div>General</div><div>Domains</div><div style={{ color: "#111827", fontWeight: 700 }}>Environment Variables</div><div>Git</div>
              </div>
              <div style={{ padding: 8 }}>
                <EnvRow name="DATABASE_URL" />
                <EnvRow name="IBKR_FLEX_QUERY_ID" />
                <EnvRow name="IBKR_FLEX_TOKEN" hit />
                <EnvRow name="IBKR_FLEX_TOKEN_EXPIRES" note="2027-12-27" />
              </div>
            </div>
          </Frame>
        </Step>

        <Step n={5} title="Rifai il deploy">
          Sempre su Vercel, apri <strong>Deployments</strong>, sull&apos;ultimo deploy premi <strong>⋯ → Redeploy</strong> e conferma.
          Serve perché le variabili nuove vengono lette solo da un deploy nuovo. Ci mette un paio di minuti.
          <Frame url="vercel.com/…/deployments">
            <div style={{ padding: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 10, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 6 }}>
                <span style={{ width: 7, height: 7, borderRadius: 4, background: "#16a34a" }} />
                <span style={{ fontWeight: 700 }}>Production</span><span style={{ color: "#6b7280" }}>Ready · Current</span>
                <span style={{ flex: 1 }} />
                <span style={{ position: "relative" }}>
                  <Hit round>⋯</Hit>
                  <span style={{ position: "absolute", right: 0, top: 22, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 6, boxShadow: "0 4px 12px rgba(0,0,0,.1)", padding: 4, width: 100, zIndex: 1 }}>
                    <span style={{ display: "block", padding: "3px 6px", color: "#6b7280" }}>Inspect</span>
                    <Hit block>Redeploy</Hit>
                  </span>
                </span>
              </div>
              <div style={{ height: 50 }} />
            </div>
          </Frame>
        </Step>

        <Step n={6} title="Aggiorna l'app">
          Torna qui e premi <strong>⟳ IBKR</strong>. Recupera da solo tutti i giorni mancanti. Se risponde <strong>1001</strong>,
          IBKR è occupato (capita col token appena creato e nei festivi): riprova dopo un&apos;ora, oppure aspetta
          l&apos;aggiornamento automatico del giorno dopo. Tieni la pagina aperta mentre aspetti.
          <Frame url="ibkr-analysis-five.vercel.app">
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px" }}>
              <span style={{ fontWeight: 800, fontSize: 12 }}>IBKR</span>
              <span style={{ fontSize: 10, color: "#6b7280" }}>Data as of …</span>
              <span style={{ flex: 1 }} />
              <Hit button blue>⟳ IBKR</Hit>
            </div>
          </Frame>
        </Step>

        <div className="st" style={{ margin: "18px 0 8px" }}>Errori che puoi vedere</div>
        <div><table className="tbl-compact set-status"><tbody>
          <tr><td style={{ fontWeight: 700 }}>1012 · 1015</td><td style={{ whiteSpace: "normal" }}>Token scaduto o non valido: segui i passi 1–6.</td></tr>
          <tr><td style={{ fontWeight: 700 }}>1001</td><td style={{ whiteSpace: "normal" }}>IBKR non riesce a generare l&apos;estratto in quel momento: riprova più tardi, non è un problema dell&apos;app.</td></tr>
          <tr><td style={{ fontWeight: 700 }}>Load failed</td><td style={{ whiteSpace: "normal" }}>La connessione del telefono si è interrotta (schermo bloccato, cambio rete): ricarica la pagina, l&apos;aggiornamento può essere andato a buon fine lo stesso.</td></tr>
          <tr><td style={{ fontWeight: 700 }}>Already refreshed</td><td style={{ whiteSpace: "normal" }}>Hai appena aggiornato: IBKR limita le richieste ravvicinate, aspetta qualche minuto.</td></tr>
        </tbody></table></div>
        <div className="note">Le schermate sono disegni indicativi delle pagine IBKR e Vercel: i nomi possono cambiare leggermente nel tempo.</div>
      </div>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 16 }}>
      <div style={{ width: 26, height: 26, borderRadius: 13, background: "#111827", color: "#fff", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>{n}</div>
      <div style={{ minWidth: 0, flex: 1, fontSize: 13, color: "#374151", lineHeight: 1.5 }}>
        <div style={{ fontWeight: 700, color: "#111827", marginBottom: 2 }}>{title}</div>
        {children}
      </div>
    </div>
  );
}

// A small browser window around a drawn page.
function Frame({ url, children }: { url: string; children: ReactNode }) {
  return (
    <div style={{ border: "1px solid #d1d5db", borderRadius: 8, overflow: "hidden", marginTop: 8, background: "#fff" }} aria-hidden>
      <div style={{ display: "flex", alignItems: "center", gap: 5, background: "#f3f4f6", padding: "5px 8px", borderBottom: "1px solid #e5e7eb" }}>
        {["#f87171", "#fbbf24", "#4ade80"].map((c) => <span key={c} style={{ width: 7, height: 7, borderRadius: 4, background: c }} />)}
        <span style={{ marginLeft: 6, flex: 1, minWidth: 0, background: "#fff", borderRadius: 4, fontSize: 9.5, color: "#6b7280", padding: "2px 6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{url}</span>
      </div>
      <div style={{ position: "relative" }}>{children}</div>
    </div>
  );
}

// Where to click: ringed in red.
function Hit({ children, block, round, button, blue }: { children: ReactNode; block?: boolean; round?: boolean; button?: boolean; blue?: boolean }) {
  return (
    <span style={{
      display: block ? "block" : "inline-block", padding: round ? "0 5px" : "2px 6px", borderRadius: round ? 10 : 5,
      outline: `2px solid ${RED}`, outlineOffset: 1, fontWeight: 700, fontSize: 10.5,
      background: button ? (blue ? "#2563eb" : "#111827") : "#fef2f2", color: button ? "#fff" : round ? "#2563eb" : "#111827",
    }}>{children}</span>
  );
}

function Box({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div style={{ border: "1px solid #e5e7eb", borderRadius: 6, padding: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, fontSize: 10.5, fontWeight: 700, marginBottom: 6 }}>
        <span>{title}</span>{action}
      </div>
      {children}
    </div>
  );
}
const Line = ({ children }: { children: ReactNode }) => (
  <div style={{ fontSize: 10, color: "#374151", padding: "3px 0", borderTop: "1px solid #f3f4f6" }}>{children}</div>
);
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10, color: "#6b7280", margin: "5px 0" }}>
    <span>{label}</span>{children}
  </div>
);
function EnvRow({ name, hit, note }: { name: string; hit?: boolean; note?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, padding: "4px 0", borderBottom: "1px solid #f3f4f6" }}>
      <span style={{ fontFamily: "monospace", fontWeight: hit ? 700 : 400, color: "#111827" }}>{name}</span>
      <span style={{ flex: 1, color: "#9ca3af", fontFamily: "monospace" }}>{note ?? "••••••"}</span>
      {hit ? <Hit round>⋯</Hit> : <span style={{ color: "#9ca3af", padding: "0 5px" }}>⋯</span>}
    </div>
  );
}
