#!/usr/bin/env node
/**
 * GenCode® — one version tag for a release.
 * Browsers keep scripts and styles in their cache; every local import and stylesheet link carries "?v=…" so that a new
 * release is fetched fresh. Instead of bumping each file by hand, run this before committing a change:
 *
 *   node tools/release.mjs            → sets ?v=<YYYYMMDDHHmm> everywhere
 *   node tools/release.mjs --check    → only reports files whose tags differ (exit code 1)
 *
 * Touches: app.html, index.html, 404.html, prywatnosc.html and js/*.js (local paths only, never external URLs).
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ...['app.html', 'index.html', '404.html', 'prywatnosc.html'].map((f) => join(root, f)),
  ...readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).map((f) => join(root, 'js', f))
];
// a local path (./x, ../x, js/x) to a .js or .css file followed by ?v=…
const TAG = /(["'(])((?:\.{1,2}\/|js\/)[^"'()\s?]*?\.(?:js|css))\?v=[\w.-]+/g;

const check = process.argv.includes('--check');
const d = new Date();
const pad = (n) => String(n).padStart(2, '0');
const version = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;

const seen = new Set();
let changed = 0;
for (const f of files) {
  let src;
  try { src = readFileSync(f, 'utf8'); } catch { continue; }
  for (const m of src.matchAll(TAG)) seen.add(m[0].split('?v=')[1]);
  if (check) continue;
  const out = src.replace(TAG, (m, q, path) => `${q}${path}?v=${version}`);
  if (out !== src) { writeFileSync(f, out); changed++; }
}
if (check) {
  console.log(seen.size <= 1 ? `OK — one version: ${[...seen][0] || '(none)'}` : `Different versions in use: ${[...seen].join(', ')}`);
  process.exit(seen.size <= 1 ? 0 : 1);
}
console.log(`Release version ${version} set in ${changed} file(s).`);
