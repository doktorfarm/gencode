// Testy js/file-intake.js: redactPersonalData (usuwanie danych osobowych) i readCaseFile (bez PDF — pdf.js to moduł przeglądarkowy).
// Wyłącznie fikcyjne dane: „Jan Testowy”, PESEL generowany z poprawną sumą kontrolną.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, fakePesel } from './helpers/harness.mjs';

const { redactPersonalData: R, readCaseFile } = await import(`${ROOT}/js/file-intake.js`);
const PESEL = fakePesel(85, 3, 14, 1234);
const PESEL_F = fakePesel(2, 25, 7, 5678); // urodzona 2002 (miesiąc +20)

describe('redactPersonalData', () => {
  test('fikcyjny PESEL ma 11 cyfr (generator testowy)', () => assert.match(PESEL, /^\d{11}$/));
  const cases = [
    ['Imię i nazwisko: Jan Testowy', 'Imię i nazwisko: [usunięto]'],
    ['Nazwisko: Testowy', 'Nazwisko: [usunięto]'],
    ['Pacjent: Jan Testowy', 'Pacjent: [usunięto]'],
    ['Pacjentka: Anna Testowa', 'Pacjentka: [usunięto]'],
    ['Osoba badana: Jan Testowy', 'Osoba badana: [usunięto]'],
    [`PESEL: ${PESEL}`, 'PESEL: [usunięto]'],
    ['Data urodzenia: 14.03.1985', 'Data urodzenia: [usunięto]'],
    ['ur.: 14.03.1985', 'ur.: [usunięto]'],
    ['Adres zamieszkania: ul. Testowa 1, 00-001 Testowo', 'Adres zamieszkania: [usunięto]'],
    ['Telefon: 600 100 200', 'Telefon: [usunięto]'],
    ['E-mail: jan.testowy@example.com', 'E-mail: [usunięto]'],
    ['Nr karty: 12345', 'Nr karty: [usunięto]'],
    ['Lekarz zlecający: dr Adam Przykładowy', 'Lekarz zlecający: [usunięto]']
  ];
  for (const [inp, out] of cases) test(`etykieta: ${inp.split(':')[0]}`, () => assert.equal(R(inp).text, out));

  test('PESEL w treści zdania (bez etykiety)', () => {
    const r = R(`Badany Jan Testowy (${PESEL_F}) — wynik prawidłowy.`);
    assert.doesNotMatch(r.text, new RegExp(PESEL_F));
    assert.match(r.text, /\[PESEL usunięty\]/);
  });
  test('PESEL z OCR (O zamiast 0, l zamiast 1)', () => {
    const ocr = PESEL.replace(/0/g, 'O').replace(/1/, 'l');
    const r = R(`numer ${ocr} w nagłówku`);
    assert.match(r.text, /\[PESEL usunięty\]/);
  });
  test('e-mail w tekście (także @ odczytane jako ©)', () => {
    assert.equal(R('kontakt jan.testowy@example.com').text, 'kontakt [e-mail usunięty]');
    assert.equal(R('pisz: jan.testowy©example.com').text, 'pisz: [e-mail usunięty]');
  });
  test('licznik usunięć', () => assert.equal(R(`Pacjent: Jan Testowy\nPESEL: ${PESEL}\nE-mail: a@b.pl`).removed, 3));
  test('treść kliniczna i identyfikatory naukowe nienaruszone', () => {
    const clin = 'BRCA1 NM_007294.4:c.68_69del p.(Glu23ValfsTer17), rs80357914, VCV000017662, chr17:43124027, NC_000017.11:g.43124027_43124028del, arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1';
    const r = R(clin);
    assert.equal(r.text, clin);
    assert.equal(r.removed, 0);
  });
  test('wiele linii: tylko linie z etykietą zmienione', () => {
    const r = R(`Pacjent: Jan Testowy\nWynik: CFTR c.1521_1523del homozygota\nPESEL: ${PESEL}`);
    assert.equal(r.text, 'Pacjent: [usunięto]\nWynik: CFTR c.1521_1523del homozygota\nPESEL: [usunięto]');
  });
  test('wejście puste / null', () => {
    assert.deepEqual(R(''), { text: '', removed: 0 });
    assert.deepEqual(R(null), { text: '', removed: 0 });
  });

  // --- znane luki (dane osobowe przechodzą do zapisu / do AI)
  test('„Nazwisko i imię: …” powinno być usunięte', () => {
    assert.equal(R('Nazwisko i imię: Testowy Jan').text, 'Nazwisko i imię: [usunięto]');
  });
  test('„Data ur.: …” powinna być usunięta', () => {
    assert.equal(R('Data ur.: 14.03.1985').text, 'Data ur.: [usunięto]');
  });
  test('„tel. 600 100 200” (bez dwukropka) powinien być usunięty', () => {
    assert.doesNotMatch(R('tel. 600 100 200').text, /600 100 200/);
  });
});

describe('readCaseFile (bez PDF)', () => {
  const file = (content, name, type) => new File([content], name, { type });
  test('plik .txt → tekst (przycięty)', async () => {
    assert.deepEqual(await readCaseFile(file('  BRCA1 c.68_69del \n', 'wynik.txt', 'text/plain')), { kind: 'text', text: 'BRCA1 c.68_69del', source: 'text' });
  });
  test('plik .csv bez typu MIME → tekst', async () => {
    assert.equal((await readCaseFile(file('gen;wariant', 'wynik.csv', ''))).kind, 'text');
  });
  test('obraz → base64 + mime', async () => {
    const r = await readCaseFile(file(new Uint8Array([1, 2, 3]), 'skan.png', 'image/png'));
    assert.deepEqual(r, { kind: 'image', base64: 'AQID', mime: 'image/png', source: 'image' });
  });
  test('obraz .heic bez typu → domyślnie image/jpeg', async () => {
    assert.equal((await readCaseFile(file(new Uint8Array([1]), 'zdjecie.heic', ''))).mime, 'image/jpeg');
  });
  test('Word → błąd "word"', async () => await assert.rejects(readCaseFile(file('x', 'wynik.docx', '')), /word/));
  test('nieobsługiwany → "unsupported"', async () => await assert.rejects(readCaseFile(file('x', 'wynik.zip', 'application/zip')), /unsupported/));
  test('brak pliku → "no_file"', async () => await assert.rejects(readCaseFile(null), /no_file/));
  test('> 25 MB → "too_large" (bez czytania treści)', async () => {
    await assert.rejects(readCaseFile({ size: 26 * 1024 * 1024, name: 'duzy.txt', type: 'text/plain' }), /too_large/);
  });
});
