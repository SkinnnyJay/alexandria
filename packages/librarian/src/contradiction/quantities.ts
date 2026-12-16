import { tokenizeWords } from "./text.js";
import type { ClaimSentence } from "./types.js";

const MEASUREMENT_RE =
  /(\d[\d,]*(?:\.\d+)?)\s*(km\/h|mph|kW|MW|hp|mm|cm|km|kg|tonnes?|tons?|volts?|kV|ft|mi|lb|psi|Hz)\b/gi;

const YEAR_RE = /\b(1[5-9]\d{2}|20\d{2})\b/g;

// Different units are never merged, so km/h is not compared with mph.
export function measurementsOf(text: string): Map<string, Set<number>> {
  const found = new Map<string, Set<number>>();
  const add = (unit: string, raw: string) => {
    const value = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) return;
    const key = unit.toLowerCase().replace(/s$/, "");
    const set = found.get(key);
    if (set === undefined) found.set(key, new Set([value]));
    else set.add(value);
  };

  for (const m of text.matchAll(MEASUREMENT_RE)) {
    if (m[1] !== undefined && m[2] !== undefined) add(m[2], m[1]);
  }
  for (const m of text.matchAll(YEAR_RE)) {
    if (m[1] !== undefined) add("year", m[1]);
  }
  return found;
}

const DESIGNATION_RE = /\b(class|type|series|model|mark)\s+(\d+)\b/gi;

// "Class 800" and "Class 801" are different subjects despite the shared words.
function namesDifferentDesignation(a: string, b: string): boolean {
  const designations = (text: string) => {
    const found = new Map<string, Set<string>>();
    for (const [, kind = "", id = ""] of text.matchAll(DESIGNATION_RE)) {
      const key = kind.toLowerCase();
      found.set(key, (found.get(key) ?? new Set()).add(id));
    }
    return found;
  };
  const right = designations(b);
  return [...designations(a)].some(([kind, ids]) => {
    const other = right.get(kind);
    return other !== undefined && ![...ids].some((id) => other.has(id));
  });
}

export function sharesSubject(
  a: ClaimSentence,
  b: ClaimSentence,
  isDistinctive: (token: string) => boolean,
): boolean {
  const left = tokenizeWords(a.pageTitle);
  if (left.size === 0) return false;
  const right = tokenizeWords(b.pageTitle);
  const named = (c: ClaimSentence) => `${c.pageTitle}\n${c.text}`;
  if (namesDifferentDesignation(named(a), named(b))) return false;
  for (const token of left) {
    if (right.has(token) && isDistinctive(token)) return true;
  }
  return false;
}

export function measurementDisagreement(
  a: Map<string, Set<number>>,
  b: Map<string, Set<number>>,
): string | null {
  for (const [unit, left] of a) {
    const right = b.get(unit);
    if (right === undefined) continue;
    const same =
      left.size === right.size && [...left].every((v) => right.has(v));
    if (same) continue;
    const fmt = (s: Set<number>) => [...s].sort((x, y) => x - y).join(", ");
    return `${unit}: ${fmt(left)} vs ${fmt(right)}`;
  }
  return null;
}
