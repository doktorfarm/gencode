// Every module must be imported with ONE version tag (?v=…) everywhere; two tags load two copies of the
// same module (separate state) and let a browser keep a stale copy after a release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [...readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).map((f) => join(root, 'js', f)), join(root, 'app.html'), join(root, 'index.html')];

test('każdy moduł ma jedną wersję ?v= we wszystkich importach', () => {
  const seen = {};
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/["'(\/]([\w-]+\.js)\?v=([\w.-]+)/g)) (seen[m[1]] ||= new Set()).add(m[2]);
  }
  const bad = Object.entries(seen).filter(([, v]) => v.size > 1).map(([k, v]) => `${k}: ${[...v].join(', ')}`);
  assert.deepEqual(bad, [], `niespójne wersje: ${bad.join('; ')}`);
});

test('CSP w app.html nie pozwala na dowolne *.workers.dev ani zewnętrzne skrypty', () => {
  const csp = readFileSync(join(root, 'app.html'), 'utf8').match(/Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
  assert.ok(csp, 'brak CSP');
  assert.doesNotMatch(csp, /\*\.workers\.dev/);
  assert.doesNotMatch(csp, /esm\.sh/);
  assert.match(csp, /script-src 'self'/);
});
