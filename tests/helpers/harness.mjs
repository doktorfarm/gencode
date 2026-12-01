/**
 * Wspólne narzędzia testów GenCode (Node 18+, `node --test`).
 *
 * 1) Strażnik sieci: globalny `fetch` rzuca błąd przy KAŻDYM wywołaniu, którego test jawnie nie zasymulował.
 *    Dzięki temu żaden test nie dotknie workera AI (gencode-ai …/analyze), recenzji (gencode-omim …/review)
 *    ani publicznych baz. Test, który potrzebuje odpowiedzi, podmienia fetch przez `withFetch(handler, fn)`.
 * 2) `loadPrivate(file, names)`: ładuje moduł z gencode/js/ z dopisanym eksportem funkcji prywatnych
 *    (np. parseTarget, applyInheritance). Kod aplikacji NIE jest zmieniany — źródło jest czytane,
 *    importy względne zamieniane na bezwzględne file://, a całość importowana jako data: URL.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const JS = path.join(ROOT, 'js');

export const fetchLog = [];
const guardFetch = async (url) => {
  fetchLog.push(String(url));
  throw new Error(`[test guard] nieoczekiwane wywołanie sieci zablokowane: ${url}`);
};
globalThis.fetch = guardFetch;

/** Run fn with a stubbed fetch (handler(url, opts) → Response-like); always restores the guard. */
export async function withFetch(handler, fn) {
  globalThis.fetch = async (url, opts) => {
    fetchLog.push(String(url));
    return handler(String(url), opts || {});
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = guardFetch;
  }
}

/** Response-like object for a streamed NDJSON body (as the gencode-ai worker returns). */
export function ndjsonResponse(lines, { status = 200 } = {}) {
  const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n';
  return new Response(text, { status, headers: { 'Content-Type': 'application/x-ndjson' } });
}
export function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

const cache = new Map();
export async function loadPrivate(file, names) {
  const key = file + '|' + names.join(',');
  if (cache.has(key)) return cache.get(key);
  const abs = path.join(JS, file);
  let src = readFileSync(abs, 'utf8');
  const base = pathToFileURL(abs);
  src = src.replace(/(from\s+|import\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g, (m, pre, q, rel) => `${pre}${q}${new URL(rel, base).href}${q}`);
  // import.meta.url inside a data: module would not point at js/ — keep it pointing at the real file
  src = src.replace(/import\.meta\.url/g, JSON.stringify(base.href));
  src += `\nexport { ${names.join(', ')} };\n`;
  const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  cache.set(key, mod);
  return mod;
}

/** Deep copy (structuredClone is in Node 17+). */
export const clone = (x) => structuredClone(x);

/** Fictional PESEL with a valid checksum, built from a date and a serial (test data only). */
export function fakePesel(yy = 85, mm = 3, dd = 14, serial = 1234) {
  const d = `${String(yy).padStart(2, '0')}${String(mm).padStart(2, '0')}${String(dd).padStart(2, '0')}${String(serial).padStart(4, '0')}`;
  const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  const sum = d.split('').reduce((s, ch, i) => s + Number(ch) * w[i], 0);
  return d + String((10 - (sum % 10)) % 10);
}
