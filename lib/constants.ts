export const COLORS = [
  "#2563eb", "#16a34a", "#d97706", "#9333ea",
  "#dc2626", "#0891b2", "#65a30d", "#c026d3",
  "#ea580c", "#0284c7", "#15803d", "#7c3aed",
];

export const BENCH = [
  { key: "sp500",  label: "S&P 500 (SPY)",  color: "#2563eb" },
  { key: "nasdaq", label: "Nasdaq (QQQ)",   color: "#9333ea" },
  { key: "world",  label: "Global (VT)",    color: "#d97706" },
  { key: "btc",    label: "Bitcoin",        color: "#ea580c" },
  { key: "gold",   label: "Gold (GLD)",     color: "#a16207" },
] as const;

export const CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
/* One look on every device: the platform's own UI font (SF on iPhone and Mac,
   Segoe UI on Windows, Roboto on Android), figures in tabular widths. */
:root{
  --font:-apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --ink:#111827;--text:#374151;--text-2:#6b7280;--muted:#9ca3af;
  --border:#e5e7eb;--line:#f3f4f6;--surface:#fff;--surface-2:#f9fafb;--bg:#f4f5f7;
  --accent:#2563eb;--pos:#16a34a;--neg:#dc2626;--div:#d97706;--div-bar:#f59e0b;
}
html{overflow-x:hidden;-webkit-text-size-adjust:100%;text-size-adjust:100%;}
/* overflow-x stays on html only: on body as well it makes body its own scroll
   container, and position:sticky (header, tab bar) silently stops sticking */
body{max-width:100vw;font-family:var(--font);color:var(--ink);font-size:13px;line-height:1.4;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;}
button,input,select,textarea{font-family:inherit;}
::-webkit-scrollbar{width:4px;height:4px;}
::-webkit-scrollbar-thumb{background:#d1d5db;border-radius:2px;}
.pos{color:#16a34a!important;}
.neg{color:#dc2626!important;}
.muted{color:#9ca3af!important;}
/* shared pieces: footnotes, sub-headings inside a card, selects */
.note{font-size:11px;color:#9ca3af;line-height:1.5;margin-top:10px;}
.sub-h{font-size:11px;font-weight:700;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;margin:14px 0 6px;}
.sel{padding:5px 10px;border:1px solid #e5e7eb;border-radius:6px;font-size:12px;color:#374151;background:#fff;cursor:pointer;outline:none;}
/* dividend calendar: roomier chips with the amount on a wide screen */
.cal-cell{min-height:92px;}
.cal-chip{font-size:11.5px;line-height:19px;}
.cal-amt{font-weight:400;opacity:.85;}
@media(max-width:1000px){.cal-amt{display:none;}}
@media(max-width:640px){.cal-cell{min-height:72px;}.cal-chip{font-size:10px;line-height:15px;padding:0 2px!important;}}
/* settings panel: two-column lists that wrap instead of scrolling */
.set-status td{white-space:normal;vertical-align:top;}
/* dialog: a sheet from the bottom on a phone, a centred card on a wider screen */
.sheet-x{position:sticky;top:0;height:0;display:flex;justify-content:flex-end;z-index:5;}
.sheet-x button{width:34px;height:34px;border-radius:17px;border:1px solid #e5e7eb;background:rgba(255,255,255,.95);box-shadow:0 2px 8px rgba(0,0,0,.12);font-size:15px;color:#374151;cursor:pointer;font-family:inherit;}
.sheet-close{display:block;width:100%;margin-top:18px;padding:10px;border-radius:10px;border:1px solid #e5e7eb;background:#f9fafb;font-size:14px;font-weight:600;color:#111827;cursor:pointer;font-family:inherit;}
.sheet-bg{position:fixed;inset:0;background:rgba(17,24,39,.45);z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;}
.sheet{background:#fff;width:100%;max-width:420px;max-height:calc(100vh - 48px);overflow-y:auto;border-radius:16px;padding:20px 24px 24px;box-shadow:0 20px 50px rgba(0,0,0,.2);}
@media(max-width:640px){
  .sheet-bg{align-items:flex-end;padding:0;}
  .sheet{max-width:none;max-height:92vh;border-radius:16px 16px 0 0;padding:18px 20px 28px;}
}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 1px 3px rgba(16,24,40,.05);min-width:0;}
table{border-collapse:collapse;width:100%;}
thead th{font-weight:700;color:#6b7280;text-transform:uppercase;font-size:10px;letter-spacing:.06em;padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:left;white-space:nowrap;background:#f9fafb;}
thead th:first-child{border-top-left-radius:8px;}thead th:last-child{border-top-right-radius:8px;}
tbody td{padding:8px 10px;border-bottom:1px solid #f3f4f6;font-size:13px;font-variant-numeric:tabular-nums;color:#374151;white-space:nowrap;}
tbody tr:last-child td{border-bottom:none;}
tbody tr:hover td{background:#f9fafb;}
tfoot td{padding:8px 10px;font-size:13px;font-variant-numeric:tabular-nums;border-top:2px solid #e5e7eb;background:#fafafa;font-weight:700;white-space:nowrap;}
.btn-p{background:#2563eb;color:#fff;border:none;padding:8px 18px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;font-family:inherit;}
.btn-p:hover{background:#1d4ed8;}
.btn-p:disabled{background:#bfdbfe;color:#93c5fd;cursor:not-allowed;}
.btn-s{background:#fff;border:1px solid #e5e7eb;color:#6b7280;padding:6px 12px;border-radius:6px;font-size:12px;cursor:pointer;white-space:nowrap;font-family:inherit;}
.btn-s:hover{background:#f9fafb;}
.btn-s.act{background:#111827;color:#fff;border-color:#111827;font-weight:600;}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;}
.pill-b{background:#eff6ff;color:#2563eb;border:1px solid #bfdbfe;}
.pill-a{background:#fffbeb;color:#d97706;border:1px solid #fde68a;}
.pill-g{background:#f0fdf4;color:#16a34a;border:1px solid #bbf7d0;}
.pill-r{background:#fef2f2;color:#dc2626;border:1px solid #fecaca;}
.st{font-size:11px;font-weight:700;color:#374151;text-transform:uppercase;letter-spacing:.05em;margin-bottom:12px;}
.search-box{width:100%;padding:7px 12px;border:1px solid #e5e7eb;border-radius:7px;font-size:13px;outline:none;font-family:inherit;margin-bottom:12px;}
.search-box:focus{border-color:#2563eb;}
.tbl-x{overflow-x:auto;-webkit-overflow-scrolling:touch;}
.app-root{background:#f4f5f7;}
.app-wrap{max-width:1360px;margin-left:auto;margin-right:auto;}
.app-header{background:#fff;border-bottom:1px solid #e5e7eb;position:sticky;top:0;z-index:100;}
.hdr-gear-phone{display:none;}
.app-header-row{padding:8px 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;}
.app-tabs{background:#fff;border-bottom:1px solid #e5e7eb;position:sticky;top:var(--hdr-h,52px);z-index:99;box-shadow:0 1px 3px rgba(16,24,40,.05);}
.app-tabs-scroll{display:flex;overflow-x:auto;padding:0 8px;scrollbar-width:none;}
.app-tabs-scroll::-webkit-scrollbar{display:none;}
.tab-btn{background:none;border:none;border-bottom:2px solid transparent;color:#6b7280;font-size:13px;font-weight:500;padding:11px 12px;cursor:pointer;font-family:inherit;white-space:nowrap;transition:color .15s,border-color .15s;}
.tab-btn:hover{color:#111827;}
.tab-btn.act{color:#2563eb;border-bottom-color:#2563eb;font-weight:700;}
.btn-s{transition:background .15s,border-color .15s;}
.btn-p{transition:background .15s;}
.tbl-compact thead th{padding:5px 8px;}
.tbl-compact tbody td,.tbl-compact tfoot td{padding:4px 8px;font-size:12.5px;}
.g3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
.g4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;}
.g5{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;}
.g2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;align-items:start;}
.g-main{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:12px;align-items:start;}
@media(max-width:1000px) and (min-width:641px){
  .g5{grid-template-columns:repeat(3,minmax(0,1fr));}
}
@media(max-width:640px){
  .g3{grid-template-columns:1fr 1fr;}
  .g3>:last-child:nth-child(odd){grid-column:span 2;}
  .g4{grid-template-columns:1fr 1fr;}
  .g4>:last-child:nth-child(odd){grid-column:span 2;}
  .g5{grid-template-columns:1fr 1fr;}
  .g5>:last-child:nth-child(odd){grid-column:span 2;}
  .g2{grid-template-columns:1fr;}
  .g-main{grid-template-columns:1fr;}
  .content-pad{padding:10px!important;}
  .tab-btn{font-size:12.5px;padding:10px 10px;}
  /* phone: the header scrolls away, the tab bar stays; a fade hints at more tabs */
  .app-header{position:relative;}
  .app-tabs{top:0;}
  .app-tabs::after{content:"";position:absolute;right:0;top:0;bottom:1px;width:28px;pointer-events:none;background:linear-gradient(90deg,rgba(255,255,255,0),#fff);}
  .app-header-row{padding:8px 12px;}
  .hdr-gear-phone{display:inline-block;}
  .hdr-gear-wide{display:none;}
  .hdr-nav{font-size:15px!important;}
  thead th{padding:7px 8px;}
  tbody td,tfoot td{padding:7px 8px;font-size:12.5px;}
  .tbl-compact tbody td,.tbl-compact tfoot td{padding:4px 7px;}
  /* Wide tables become cards: first cell is the title, the rest label/value pairs
     in two columns (labels copied from the header by components/StackTables). */
  table.stack-sm,table.stack-sm>tbody,table.stack-sm>tfoot{display:block;width:100%;}
  table.stack-sm>thead{display:none;}
  table.stack-sm>tbody>tr,table.stack-sm>tfoot>tr{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:1px 14px;padding:8px 4px;border-bottom:1px solid #e5e7eb;}
  table.stack-sm>tfoot>tr{background:#f9fafb;border-top:1px solid #e5e7eb;border-radius:8px;}
  table.stack-sm>tbody>tr>td,table.stack-sm>tfoot>tr>td{display:flex;justify-content:space-between;align-items:baseline;gap:6px;padding:2px 0!important;border:none!important;background:none!important;white-space:normal;text-align:right!important;min-width:0;font-size:12.5px;}
  table.stack-sm>tbody>tr>td::before,table.stack-sm>tfoot>tr>td::before{content:attr(data-label);flex-shrink:1;min-width:0;color:#9ca3af;font-size:9.5px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left;}
  table.stack-sm>tbody>tr>td:first-child,table.stack-sm>tfoot>tr>td:first-child{grid-column:1/-1;justify-content:flex-start;text-align:left!important;font-size:14px;padding-bottom:3px!important;}
  table.stack-sm>tbody>tr>td:first-child::before,table.stack-sm>tfoot>tr>td:first-child::before,
  table.stack-sm>tbody>tr>td[data-label=""]::before,table.stack-sm>tfoot>tr>td[data-label=""]::before{display:none;}
  table.stack-sm>tbody>tr>td[colspan]:not([colspan="1"]){grid-column:1/-1;display:block;}
  table.stack-sm>tbody>tr>td:empty,table.stack-sm>tfoot>tr>td:empty{display:none;}
  table.stack-sm>tbody>tr:hover>td{background:none!important;}
  /* sortable tables keep their headers, as a row of tappable chips */
  table.stack-sort>thead{display:block;}
  table.stack-sort>thead>tr{display:flex;flex-wrap:wrap;gap:4px;padding-bottom:6px;}
  table.stack-sort>thead>tr>th{border:1px solid #e5e7eb!important;border-radius:999px;padding:3px 8px!important;font-size:9.5px;background:#fff;}
  .card{padding:12px;border-radius:11px;}
  .stat-card{padding:10px 12px!important;}
  .stat-val-lg{font-size:18px!important;}
  .stat-val-md{font-size:15px!important;}
}
@media(max-width:380px){
  .g3{grid-template-columns:1fr;}
}
`;
