// Testy js/sanitize.js: neutralizacja danych z niezaufanych źródeł (link od lekarza, plik raportu, odpowiedź AI).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers/harness.mjs';

const { sanitizeCase: S, sanitizeUntrustedCase: SU } = await import(`${ROOT}/js/sanitize.js`);

describe('sanitizeCase — XSS w polach przypadku', () => {
  const payloads = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '"><svg onload=alert(1)>',
    '<a href="javascript:alert(1)">x</a>',
    '`${alert(1)}`',
    '<iframe srcdoc="<script>alert(1)</script>">'
  ];
  for (const p of payloads) {
    test(`rozbraja: ${p.slice(0, 30)}`, () => {
      const out = S({ title: { pl: p }, list: [p], deep: { a: { b: p } } });
      for (const s of [out.title.pl, out.list[0], out.deep.a.b]) {
        assert.doesNotMatch(s, /[<"`]/, 'brak znaków < " ` po sanityzacji');
      }
    });
  }
  test('notacja HGVS z ">" pozostaje czytelna', () => assert.equal(S('c.3607C>T'), 'c.3607C>T'));
  test('zamiana na typograficzne odpowiedniki', () => assert.equal(S('<a "b" `c`'), '‹a ”b” ʼcʼ'));
  test('liczby i wartości logiczne bez zmian; null/undefined/funkcje usunięte', () => {
    assert.deepEqual(S({ n: 3.5, b: false, z: null, u: undefined, f: () => 1 }), { n: 3.5, b: false, z: undefined, u: undefined, f: undefined });
  });
  test('klucze spoza [A-Za-z0-9_-] odrzucane', () => {
    assert.deepEqual(S({ ok_key: 1, 'zły klucz': 2, 'onclick="x"': 3, '<b>': 4 }), { ok_key: 1 });
  });
  test('__proto__ / constructor / prototype odrzucane (brak zanieczyszczenia prototypu)', () => {
    const out = S(JSON.parse('{"__proto__":{"polluted":1},"constructor":{"x":1},"prototype":{"y":1},"a":1}'));
    assert.deepEqual(Object.keys(out), ['a']);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
  });
  test('limity: napis ≤ 20000 znaków, tablica ≤ 200, głębokość ≤ 12', () => {
    assert.equal(S('x'.repeat(30000)).length, 20000);
    assert.equal(S(Array(500).fill(1)).length, 200);
    let deep = 'dno';
    for (let i = 0; i < 20; i++) deep = { d: deep };
    let cur = S(deep), depth = 0;
    while (cur && typeof cur === 'object') { cur = cur.d; depth++; }
    assert.ok(depth <= 13, `głębokość ${depth}`);
  });
});

describe('sanitizeUntrustedCase', () => {
  test('usuwa pole simulator (HTML tylko z wbudowanych przypadków)', () => {
    assert.equal(SU({ simulator: { html: '<b>x</b>' }, title: { pl: 'ok' } }).simulator, undefined);
  });
  test('normalizuje członków rodowodu: x/y liczby, płeć tylko M/F', () => {
    const out = SU({ pedigreeMembers: [{ id: 'I-1', x: '12', y: 'abc', sex: '<M>' }, { id: 'I-2', x: 5, y: 6, sex: 'M' }] });
    assert.deepEqual(out.pedigreeMembers.map((m) => [m.x, m.y, m.sex]), [[12, 0, 'F'], [5, 6, 'M']]);
  });
  test('wejście null → pusty obiekt', () => assert.deepEqual(SU(null), {}));
  test('zepsute pedigreeMembers (napis) nie powinno wywracać importu', { todo: 'sanitize.js:34 — s.pedigreeMembers.map is not a function (np. spreparowany link pacjenta); dla pliku łapie to try/catch w roles.js, dla linku/zapisu warto sprawdzić' }, () => {
    assert.doesNotThrow(() => SU({ pedigreeMembers: 'abc' }));
  });
  test('null w pedigreeMembers nie powinien wywracać importu', { todo: 'sanitize.js:35-38 — m.x na undefined → TypeError' }, () => {
    assert.doesNotThrow(() => SU({ pedigreeMembers: [null] }));
  });
});
