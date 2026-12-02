// NFZ clinic list: only stubbed fetch (no network); data shape as returned by api.nfz.gov.pl/app-itl-api/queues
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers/harness.mjs';
const { fetchClinics, niceCase, PROVINCES } = await import(`${ROOT}/js/clinics.js`);

const row = (o) => ({ attributes: { benefit: 'PORADNIA GENETYCZNA', provider: 'SZPITAL TESTOWY IM. JANA TESTOWEGO', 'provider-code': 'P1', place: 'PORADNIA GENETYCZNA', address: 'UL. TESTOWA 1', locality: 'KRAKÓW-PODGÓRZE', phone: '+48 12 000 00 00', latitude: 50, longitude: 20, statistics: { 'provider-data': { 'average-period': 120, update: '2026-11' } }, ...o } });

test('16 województw z kodami NFZ 01–16', () => {
  assert.equal(PROVINCES.length, 16);
  assert.deepEqual(PROVINCES.map(([c]) => c), Array.from({ length: 16 }, (_, i) => String(i + 1).padStart(2, '0')));
});
test('nazwy w czytelnej formie', () => {
  assert.equal(niceCase('SZPITAL UNIWERSYTECKI NR 1 IM. DR. ANTONIEGO JURASZA W BYDGOSZCZY'), 'Szpital Uniwersytecki Nr 1 im. dr. Antoniego Jurasza w Bydgoszczy');
  assert.equal(niceCase('NZOZ - PRACOWNIA GENETYKI NOWOTWORÓW SP. Z O. O.'), 'NZOZ - Pracownia Genetyki Nowotworów sp. z o.o.');
  assert.equal(niceCase('UL. PRĄDNICKA 80'), 'ul. Prądnicka 80');
});
test('pobiera, usuwa duplikaty, sortuje, pyta tylko o kod województwa', async () => {
  const calls = [];
  globalThis.fetch = async (u) => {
    calls.push(String(u));
    return { ok: true, json: async () => ({ data: [row({}), row({}), row({ provider: 'A-SZPITAL', 'provider-code': 'P2', locality: 'BOCHNIA', benefit: 'PORADNIA GENETYCZNA DLA DZIECI' }), row({ benefit: 'BADANIA GENETYCZNE', 'provider-code': 'P3' })], links: { next: null } }) };
  };
  const l = await fetchClinics('06');
  assert.equal(l.length, 2, 'duplikat usunięty, BADANIA GENETYCZNE (laboratorium) pominięte');
  assert.equal(l[0].town, 'Bochnia');
  assert.equal(l[0].children, true);
  assert.equal(l.find((x) => x.provider.startsWith('Szpital Testowy')).waitDays, 120);
  assert.match(calls[0], /^https:\/\/api\.nfz\.gov\.pl\/app-itl-api\/queues\?/);
  assert.match(calls[0], /province=06/);
  await assert.rejects(fetchClinics('99'));
});
