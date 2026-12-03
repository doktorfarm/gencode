import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('CSP: every inline script of the HTML pages has its hash in the policy', () => {
  for (const f of ['index.html', 'app.html', '404.html', 'prywatnosc.html']) {
    const s = read(f);
    for (const m of s.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      if (!m[1].trim() || /type="application\/(ld\+)?json"/.test(m[0])) continue;
      const h = createHash('sha256').update(m[1]).digest('base64');
      assert.ok(s.includes(`sha256-${h}`), `${f}: inline script (${m[1].length} chars) missing from CSP — sha256-${h}`);
    }
  }
});

test('CSP: the app may reach every service the browser code calls', () => {
  const csp = read('app.html').match(/connect-src([^;"]*)/)[1];
  for (const host of ['https://eutils.ncbi.nlm.nih.gov', 'https://icite.od.nih.gov']) assert.ok(csp.includes(host), `connect-src lacks ${host}`);
});
