// js/clinics.js — przypadki brzegowe niceCase i fetchClinics. Tylko stub fetch (bez api.nfz.gov.pl), fikcyjne poradnie.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, withFetch } from './helpers/harness.mjs';
const { fetchClinics, niceCase } = await import(`${ROOT}/js/clinics.js`);

const row = (o = {}, stats = { 'average-period': 30, update: '2026-11' }) => ({ attributes: { benefit: 'PORADNIA GENETYCZNA', provider: 'SZPITAL TESTOWY', 'provider-code': 'P1', place: 'PORADNIA', address: 'UL. TESTOWA 1', locality: 'TESTÓW', phone: ' 000 ', statistics: { 'provider-data': stats }, ...o } });
const page = (data, next = null) => ({ ok: true, json: async () => ({ data, links: { next } }) });

describe('niceCase', () => {
  test('puste / null / liczba', () => {
    assert.equal(niceCase(''), '');
    assert.equal(niceCase(null), '');
    assert.equal(niceCase(undefined), '');
    assert.equal(niceCase(12), '12');
  });
  test('nazwy z myślnikiem i cudzysłowem', () => {
    assert.equal(niceCase('KRAKÓW-PODGÓRZE'), 'Kraków-Podgórze');
    assert.equal(niceCase('PORADNIA „GENOM”'), 'Poradnia „Genom”');
    assert.equal(niceCase('ZOZ MSWIA'), 'ZOZ MSWiA');
    assert.equal(niceCase('SP ZOZ W TESTOWIE'), 'SP ZOZ w Testowie');
  });
  test('NIO-PIB: myślnik między nazwą a „Państwowy Instytut”', () => {
    assert.equal(niceCase('NARODOWY INSTYTUT ONKOLOGII IM. MARII SKŁODOWSKIEJ-CURIE-PAŃSTWOWY INSTYTUT BADAWCZY'), 'Narodowy Instytut Onkologii im. Marii Skłodowskiej-Curie – Państwowy Instytut Badawczy');
  });
  // BŁĄD (kosmetyczny): skróty spoza listy (clinics.js:32) są psute: „SPSK” → „Spsk”, „CZD” → „Czd”, „IMID” → „Imid”,
  // rzymskie liczebniki spoza listy: „VII” → „Vii”, adres www → „Www.Szpital.Pl”.
  test('skróty i liczby rzymskie spoza listy', () => {
    assert.equal(niceCase('SPSK NR 4 W LUBLINIE'), 'SPSK Nr 4 w Lublinie');
    assert.equal(niceCase('CZD'), 'CZD');
    assert.equal(niceCase('SZPITAL VII'), 'Szpital VII');
    assert.equal(niceCase('WWW.SZPITAL.PL'), 'www.szpital.pl');
  });
});

describe('fetchClinics — stub fetch', () => {
  test('zły kod województwa → wyjątek bez sieci', async () => {
    for (const p of ['00', '17', '1', 'ab', '06 ', null]) await assert.rejects(fetchClinics(p));
  });
  test('stronicowanie: maks. 4 strony po 25, potem stop', async () => {
    let n = 0;
    const l = await withFetch(async () => { n++; return page([row({ 'provider-code': `P${n}` })], 'next'); }, () => fetchClinics('01'));
    assert.equal(n, 4);
    assert.equal(l.length, 4);
  });
  test('HTTP 500 → nfz_500; błąd nie jest cache-owany (kolejna próba pyta ponownie)', async () => {
    await assert.rejects(withFetch(async () => ({ ok: false, status: 500 }), () => fetchClinics('02')), /nfz_500/);
    const l = await withFetch(async () => page([row()]), () => fetchClinics('02'));
    assert.equal(l.length, 1);
  });
  test('wynik cache-owany: druga prośba bez sieci', async () => {
    await withFetch(async () => page([row()]), () => fetchClinics('03'));
    const again = await fetchClinics('03'); // strażnik sieci rzuciłby błąd przy fetch
    assert.equal(again.length, 1);
  });
  test('brak average-period (undefined) → waitDays null', async () => {
    const l = await withFetch(async () => page([row({}, { update: 'x' })]), () => fetchClinics('04'));
    assert.equal(l[0].waitDays, null);
  });
  // BŁĄD: Number.isFinite(+null) === true i +'' === 0 (clinics.js:64) — brak danych o czasie oczekiwania (null / "")
  // pokazuje się jako „0 dni”, czyli najkrótszy możliwy termin.
  test('average-period null / "" → waitDays null (nie 0)', async () => {
    const l = await withFetch(async () => page([row({ 'provider-code': 'A' }, { 'average-period': null }), row({ 'provider-code': 'B' }, { 'average-period': '' })]), () => fetchClinics('05'));
    assert.deepEqual(l.map((x) => x.waitDays), [null, null]);
  });
  test('wiersze bez attributes / statistics nie wywracają funkcji', async () => {
    const l = await withFetch(async () => page([{}, { attributes: { benefit: 'PORADNIA GENETYCZNA', provider: 'X', locality: 'Y' } }]), () => fetchClinics('07'));
    assert.equal(l.length, 1);
    assert.equal(l[0].phone, '');
    assert.equal(l[0].waitDays, null);
  });
});
