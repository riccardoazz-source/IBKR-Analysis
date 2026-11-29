"use client";
import { useEffect } from "react";

// On phones, tables marked .stack-sm turn each row into a small card: the first
// cell as its title, the rest as label/value pairs (CSS in lib/constants). The
// labels come from each table's own header, copied onto its cells here, so the
// tables themselves need no per-cell markup. Runs again whenever the page
// changes (sorting, filtering, expanding a row, switching tab).

function labelTable(table: HTMLTableElement) {
  const heads: string[] = [];
  table.querySelectorAll(":scope > thead > tr:first-child > th").forEach((th) => {
    const text = (th.textContent || "").replace(/[↑↓▲▼]/g, "").trim();
    for (let i = 0; i < ((th as HTMLTableCellElement).colSpan || 1); i++) heads.push(text);
  });
  table.querySelectorAll(":scope > tbody > tr, :scope > tfoot > tr").forEach((tr) => {
    let col = 0;
    Array.from(tr.children).forEach((cell) => {
      const span = (cell as HTMLTableCellElement).colSpan || 1;
      const label = span === 1 ? heads[col] ?? "" : "";
      if (cell.getAttribute("data-label") !== label) cell.setAttribute("data-label", label);
      col += span;
    });
  });
}

export default function StackTables() {
  useEffect(() => {
    let raf = 0;
    const run = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => document.querySelectorAll<HTMLTableElement>("table.stack-sm").forEach(labelTable));
    };
    run();
    // Only structure and text: the labels themselves are attributes, so writing
    // them can't retrigger this.
    const mo = new MutationObserver(run);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => { mo.disconnect(); cancelAnimationFrame(raf); };
  }, []);
  return null;
}
