"use client";
import type { StoredPortfolio } from "@/lib/types";

// Browser side of the portfolio API. XML goes over the wire gzipped in both
// directions: a multi-year statement is several MB, and Vercel caps a function's
// request and response bodies at 4.5 MB.

async function gzip(text: string): Promise<ArrayBuffer | null> {
  if (typeof CompressionStream === "undefined") return null;
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

async function gunzip(buf: ArrayBuffer): Promise<string> {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

async function errorOf(r: Response): Promise<string> {
  try { const j = await r.json(); if (j?.error) return String(j.error); } catch { /* not JSON */ }
  return `HTTP ${r.status}`;
}

async function sendXml(url: string, method: "POST" | "PUT", xml: string, fileName: string, name?: string): Promise<string> {
  const gz = await gzip(xml);
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    "x-xml-encoding": gz ? "gzip" : "identity",
    "x-file-name": encodeURIComponent(fileName),
  };
  if (name != null) headers["x-portfolio-name"] = encodeURIComponent(name);
  const r = await fetch(url, { method, headers, body: gz ?? xml });
  if (!r.ok) throw new Error(await errorOf(r));
  return ((await r.json()) as { id: string }).id;
}

export const portfolioApi = {
  /** configured=false means the server has no DATABASE_URL yet. */
  async list(): Promise<{ configured: boolean; rows: StoredPortfolio[] }> {
    const r = await fetch("/api/portfolios", { cache: "no-store" });
    if (r.status === 503) return { configured: false, rows: [] };
    if (!r.ok) throw new Error(await errorOf(r));
    const j = (await r.json()) as { rows: StoredPortfolio[] };
    return { configured: true, rows: j.rows };
  },

  async get(id: string): Promise<{ xml: string; fileName: string } | null> {
    const r = await fetch(`/api/portfolios/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(await errorOf(r));
    const buf = await r.arrayBuffer();
    const xml = r.headers.get("x-xml-encoding") === "gzip" ? await gunzip(buf) : new TextDecoder().decode(buf);
    return { xml, fileName: decodeURIComponent(r.headers.get("x-file-name") || "portfolio.xml") };
  },

  create: (name: string, fileName: string, xml: string) => sendXml("/api/portfolios", "POST", xml, fileName, name),

  update: (id: string, fileName: string, xml: string) =>
    sendXml(`/api/portfolios/${encodeURIComponent(id)}`, "PUT", xml, fileName),

  async remove(id: string): Promise<void> {
    const r = await fetch(`/api/portfolios/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!r.ok) throw new Error(await errorOf(r));
  },
};
