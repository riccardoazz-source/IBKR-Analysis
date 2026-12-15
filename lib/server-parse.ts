import "server-only";
import { DOMParser as LinkeDOMParser, Element as LinkeElement } from "linkedom";
import { parseFlexXMLMulti, type MultiAccountData } from "@/lib/parser";

// lib/parser is written for the browser's DOMParser. On the server, linkedom
// stands in for it, so a route can read a statement exactly as the app does.
//
// One difference to make up for: in XML mode linkedom hands attribute values
// back with their entities still encoded ("Inc&amp;gro"), where a browser
// decodes them ("Inc&gro"). getAttribute is wrapped once to decode them.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

let patched = false;
function setup() {
  if (patched) return;
  patched = true;
  const proto = (LinkeElement as unknown as { prototype: { getAttribute(n: string): string | null } }).prototype;
  const raw = proto.getAttribute;
  proto.getAttribute = function (this: unknown, name: string) {
    const v = raw.call(this, name);
    return v != null && v.includes("&") ? decodeEntities(v) : v;
  };
  const g = globalThis as unknown as { DOMParser?: unknown };
  g.DOMParser ??= LinkeDOMParser;
}

export function parseFlexOnServer(xml: string): MultiAccountData {
  setup();
  return parseFlexXMLMulti(xml);
}
