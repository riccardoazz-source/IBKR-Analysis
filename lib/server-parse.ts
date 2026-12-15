import "server-only";
import { DOMParser as LinkeDOMParser } from "linkedom";
import { parseFlexXMLMulti, type MultiAccountData } from "@/lib/parser";

// lib/parser is written for the browser's DOMParser. On the server, linkedom
// stands in for it, so a route can read a statement exactly as the app does.
export function parseFlexOnServer(xml: string): MultiAccountData {
  const g = globalThis as unknown as { DOMParser?: unknown };
  g.DOMParser ??= LinkeDOMParser;
  return parseFlexXMLMulti(xml);
}
