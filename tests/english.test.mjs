// Wersja angielska: js/report-en.js (toEn, toEnWhole, enOf, startEnglishPass), js/analyzer.js (collectUntranslated,
// applyTranslation, translateCaseToEnglish — TYLKO stub fetch), angielskie teksty scenariuszy w js/live-lookup.js,
// walidacja /translate w worker/gencode-ai.js (analiza statyczna źródła — worker nie jest uruchamiany ani wywoływany).
// Testy z opcją { todo } opisują znalezione błędy: asercja sprawdza zachowanie POPRAWNE, więc dziś są raportowane jako # TODO.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, withFetch, ndjsonResponse, loadPrivate } from './helpers/harness.mjs';

const R = await import(`${ROOT}/js/report-en.js`);
const A = await import(`${ROOT}/js/analyzer.js`);
const { toEn, toEnWhole, enOf, startEnglishPass } = R;
const { collectUntranslated, applyTranslation, translateCaseToEnglish, ensureIntegrity, AiProxyError } = A;
const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]|\b(?:nie|jest|oraz|wynik\w*|badanie|rodzic\w*|ryzyk\w*|nosiciel\w*|dziecko|synowie|córki)\b/i;

/* ======================= report-en.js ======================= */
describe('toEn / toEnWhole — stałe frazy aplikacji', () => {
  test('pusty / null / undefined → ""', () => {
    for (const x of ['', null, undefined]) { assert.equal(toEn(x), ''); assert.equal(toEnWhole(x), ''); }
  });
  test('tekst angielski bez zmian', () => {
    const s = 'Pathogenic variant in BRCA1 c.68_69del (GRCh38).';
    assert.equal(toEn(s), s);
    assert.equal(toEnWhole(s), s);
  });
  test('pełne tłumaczenia statusów i etykiet', () => {
    const cases = {
      'Sprawdzono na żywo': 'Checked live',
      'Nosiciel obligatoryjny (AR)': 'Obligate carrier (AR)',
      'Prawdopodobna nosicielka — do potwierdzenia': 'Probable carrier — to be confirmed',
      '50% / Etap 2': '50% / Step 2',
      'Do ustalenia': 'To be determined',
      'Heterozygota': 'Heterozygous',
      'Bazy danych': 'Databases',
      '12 wyników': '12 results',
      'Błąd połączenia (HTTP 500)': 'Connection error (HTTP 500)',
      'Poprawiony zapis (było: c.68_69delAG)': 'Corrected notation (was: c.68_69delAG)',
      'Analiza przypadku — CFTR c.1521_1523del + CFTR c.350G>A (w trans)': 'Case analysis — CFTR c.1521_1523del + CFTR c.350G>A (in trans)'
    };
    for (const [pl, en] of Object.entries(cases)) assert.equal(toEnWhole(pl), en, pl);
  });
  test('CNV: tytuł z delecją obejmującą geny', () => {
    assert.equal(toEnWhole('Analiza przypadku — heterozygotyczna delecja obejmująca geny TBX1 i COMT'.replace(' i ', ' / ')), 'Case analysis — heterozygous deletion covering the genes TBX1 / COMT');
  });
  test('toEn jest idempotentne (drugi przebieg nic nie zmienia)', () => {
    for (const s of ['Sprawdzono na żywo', 'Heterozygota', 'Nosiciel obligatoryjny (AR)', 'ClinVar — 3 nakładające się CNV', 'Probant (KROK 1)']) {
      const once = toEn(s);
      assert.equal(toEn(once), once, s);
    }
  });
  test('toEnWhole: częściowe tłumaczenie → oryginał (bez mieszanki)', () => {
    const s = 'Heterozygota, zmiana odziedziczona po matce'; // tylko „Heterozygota” ma regułę
    assert.equal(toEnWhole(s), s);
    assert.doesNotMatch(toEnWhole('Złożona heterozygota'), /heterozygous/, 'nie „Złożona heterozygous”');
  });
  test('toEnWhole nigdy nie zwraca mieszanki PL/EN (próbka fraz z aplikacji)', () => {
    const samples = ['Sprawdzono', 'Nie oceniano automatycznie — klasyfikacja z wyniku laboratorium', 'Brak nakładających się CNV', 'materiał nie podany',
      'Zygotyczność (z opisu): heterozygota', 'Haploinsuficjencja: wystarczające dowody', 'krewny I stopnia', 'ClinVar — nie znaleziono'];
    for (const s of samples) {
      const r = toEnWhole(s);
      assert.ok(r === s || !POLISH.test(r), `mieszanka: ${s} → ${r}`);
    }
  });

  // BŁĄD: reguła „Nie sprawdzono (błąd połączenia)” (report-en.js:75) jest martwa — wcześniej reguła /sprawdzono\b/ (report-en.js:69)
  // zamienia środek frazy na „Nie checked (błąd połączenia)”; toEnWhole cofa to do polskiego, więc status zostaje po polsku.
  test('„Nie sprawdzono (błąd połączenia)” → „Not checked (connection error)”', () => {
    assert.equal(toEnWhole('Nie sprawdzono (błąd połączenia)'), 'Not checked (connection error)');
  });
  test('„Nie sprawdzono (błąd połączenia)” → całe zdanie po angielsku (naprawione)', () => {
    assert.equal(toEn('Nie sprawdzono (błąd połączenia)'), 'Not checked (connection error)');
  });

  // BŁĄD: \b w JS jest tylko ASCII, więc po „ę” nie ma granicy słowa: /\bdelecj[aię]\b/ (report-en.js:107) nie łapie „delecję”.
  test('„delecję” / „duplikację” (biernik) są tłumaczone', () => {
    assert.match(toEn('Stwierdzono delecję'), /deletion/);
    assert.match(toEn('Stwierdzono duplikację'), /duplication/);
  });
  test('„delecja” i „delecję” są tłumaczone (naprawione)', () => {
    assert.match(toEn('delecja'), /deletion/);
    assert.equal(toEn('delecję'), 'deletion');
  });
});

describe('enOf — wybór pola EN', () => {
  test('en różne od pl → en', () => assert.equal(enOf({ pl: 'Heterozygota', en: 'Heterozygous (lab)' }), 'Heterozygous (lab)'));
  test('en puste lub = pl → tłumaczenie stałej frazy', () => {
    assert.equal(enOf({ pl: 'Heterozygota', en: '' }), 'Heterozygous');
    assert.equal(enOf({ pl: 'Heterozygota', en: 'Heterozygota' }), 'Heterozygous');
  });
  test('null / string / brak pl', () => {
    assert.equal(enOf(null), '');
    assert.equal(enOf('Do ustalenia'), 'To be determined');
    assert.equal(enOf({ en: 'Only English' }), 'Only English');
  });
  // BŁĄD (niski — enOf nie jest dziś nigdzie importowane): enOf używa toEn zamiast toEnWhole (report-en.js:163,165),
  // więc łamie zasadę „bez mieszanki PL/EN”.
  test('enOf nie zwraca mieszanki PL/EN', () => {
    const r = enOf({ pl: 'Nie sprawdzono (błąd połączenia)', en: '' });
    assert.ok(r === 'Nie sprawdzono (błąd połączenia)' || !POLISH.test(r), r);
  });
});

/* ---- startEnglishPass na minimalnym, fikcyjnym DOM (bez przeglądarki) ---- */
function miniDom() {
  class El {
    constructor(tag, attrs = {}) { this.nodeType = 1; this.tag = tag; this.attrs = attrs; this.childNodes = []; this.parentElement = null; }
    is(sel) {
      return sel.split(',').some((s) => {
        s = s.trim();
        if (s.startsWith('#')) return this.attrs.id === s.slice(1);
        if (s.startsWith('[')) return s.slice(1, -1) in this.attrs;
        return this.tag === s;
      });
    }
    matches(sel) { return this.is(sel); }
    closest(sel) { for (let e = this; e; e = e.parentElement) if (e.is(sel)) return e; return null; }
    append(...kids) { for (const k of kids) { k.parentElement = this; this.childNodes.push(k); } return this; }
  }
  const text = (t) => ({ nodeType: 3, textContent: t, parentElement: null });
  const observers = [];
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() { this.off = true; } };
  return { El, text, observers };
}

describe('startEnglishPass — tłumaczenie fraz w DOM', () => {
  test('tłumaczy pełne frazy, pomija textarea / #pro-original-text, nie robi mieszanki', () => {
    const { El, text } = miniDom();
    const root = new El('body');
    const a = text('Sprawdzono na żywo');
    const b = text('Heterozygota, zmiana odziedziczona po matce');
    const lab = text('Heterozygota');
    const ta = text('Heterozygota');
    root.append(new El('p').append(a), new El('p').append(b), new El('div', { id: 'pro-original-text' }).append(lab), new El('textarea').append(ta));
    const h = startEnglishPass(() => true, root);
    assert.equal(a.textContent, 'Checked live');
    assert.equal(b.textContent, 'Heterozygota, zmiana odziedziczona po matce', 'częściowe → bez zmian');
    assert.equal(lab.textContent, 'Heterozygota', 'oryginalny tekst laboratorium nietknięty');
    assert.equal(ta.textContent, 'Heterozygota');
    h.stop();
  });
  test('tryb PL → nic nie zmienia', () => {
    const { El, text } = miniDom();
    const t = text('Sprawdzono na żywo');
    startEnglishPass(() => false, new El('body').append(new El('p').append(t)));
    assert.equal(t.textContent, 'Sprawdzono na żywo');
  });
  test('treść dodana później (MutationObserver) jest tłumaczona', () => {
    const { El, text, observers } = miniDom();
    const root = new El('body');
    startEnglishPass(() => true, root);
    const t = text('Heterozygota');
    const p = new El('p').append(t);
    root.append(p);
    observers.at(-1).cb([{ type: 'childList', addedNodes: [p] }]);
    assert.equal(t.textContent, 'Heterozygous');
  });
  // BŁĄD: wstępny filtr (report-en.js:180) przepuszcza tylko teksty z nie-ASCII albo kilkoma słowami kluczowymi;
  // czysto-ASCII frazy, dla których są reguły (np. „Bazy danych”, „Patogenny”, „Germinalny”, „Do ustalenia”, „50% / Etap 2”,
  // „Zapis poprawny”, „Predyktory in silico”) nigdy nie są tłumaczone w DOM, choć toEn je zna.
  test('frazy czysto-ASCII z regułami („Bazy danych”, „Patogenny”, „Do ustalenia”) są tłumaczone w DOM', () => {
    const { El, text } = miniDom();
    const nodes = ['Bazy danych', 'Patogenny', 'Germinalny', 'Do ustalenia', '50% / Etap 2', 'Zapis poprawny'].map(text);
    startEnglishPass(() => true, new El('body').append(...nodes.map((n) => new El('span').append(n))));
    assert.deepEqual(nodes.map((n) => n.textContent), ['Databases', 'Pathogenic', 'Germline', 'To be determined', '50% / Step 2', 'Notation correct']);
  });
});

/* ======================= analyzer.js: tłumaczenie przypadku AI ======================= */
const aiCase = () => ({
  title: { pl: 'Analiza przypadku — BRCA1', en: 'Analiza przypadku — BRCA1' },
  rawText: { pl: 'Jan Testowy, wynik: BRCA1 c.68_69del', en: 'Jan Testowy, wynik: BRCA1 c.68_69del' },
  variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del', classification: { pl: 'Patogenny', en: 'Patogenny' } },
  patientReport: {
    summary: { pl: 'Wykryto zmianę w genie BRCA1, która zwiększa ryzyko.', en: '' },
    simpleSteps: { pl: ['Krok 1: Omów wynik z lekarzem.', 'Krok 2: Badanie krewnych.', 'Krok 3: Kontrola i obserwacja.'], en: ['Step 1: Discuss the result.', '', ''] }
  },
  familyPlan: [{ actionPl: 'Badanie siostry w kierunku zmiany', actionEn: '' }],
  scienceAnalysis: { note: { pl: 'nie sprawdzono w ClinVar', en: '' } },
  review: { pl: 'recenzja i uwagi', en: '' },
  done: { pl: 'Zmiana w genie', en: 'Change in the gene' }
});

describe('collectUntranslated', () => {
  test('zbiera tylko polskie teksty bez EN; pomija rawText / scienceAnalysis / review; ścieżki z indeksami', () => {
    const m = collectUntranslated(aiCase());
    // „Analiza przypadku — BRCA1” nie ma polskich znaków ani słów z LOOKS_POLISH → nie jest zbierane (tytuł tłumaczy reguła report-en)
    assert.deepEqual(Object.keys(m).sort(), ['familyPlan.0.actionPl', 'patientReport.simpleSteps.pl.1', 'patientReport.simpleSteps.pl.2', 'patientReport.summary.pl', 'variant.classification.pl'].sort());
  });
  test('limit znaków: elementy ponad limit pomijane, mniejsze dalej zbierane', () => {
    const c = { a: { pl: 'x '.repeat(30) + ' i', en: '' }, b: { pl: 'b i', en: '' } };
    const m = collectUntranslated(c, 20);
    assert.deepEqual(Object.keys(m), ['b.pl']);
  });
  test('pusty / null przypadek', () => {
    assert.deepEqual(collectUntranslated(null), {});
    assert.deepEqual(collectUntranslated({}), {});
  });
  test('„EN”, które jest wciąż polskie, jest zbierane; prawdziwy EN nie', () => {
    const m = collectUntranslated({ a: { pl: 'Badanie rodziców', en: 'Badanie rodziców i rodzeństwa' }, b: { pl: 'Badanie rodziców', en: 'Testing of the parents' } });
    assert.deepEqual(Object.keys(m), ['a.pl']);
  });
  // BŁĄD: LOOKS_POLISH (analyzer.js:315) nie zna „ó” ani typowych polskich słów bez znaków diakrytycznych, więc
  // najważniejsze pola (klasyfikacja, sposób dziedziczenia) NIE są wysyłane do tłumaczenia i w wersji EN zostają po polsku.
  test('typowe polskie klasyfikacje / dziedziczenie bez znaków diakrytycznych są zbierane', () => {
    const c = {
      a: { pl: 'Patogenny', en: 'Patogenny' }, b: { pl: 'Prawdopodobnie patogenny', en: '' },
      d: { pl: 'Wariant o niepewnym znaczeniu (VUS)', en: '' }, e: { pl: 'Dziedziczenie autosomalne recesywne', en: '' }, f: { pl: 'Rodowód kliniczny', en: '' }
    };
    assert.deepEqual(Object.keys(collectUntranslated(c)).sort(), ['a.pl', 'b.pl', 'd.pl', 'e.pl', 'f.pl']);
  });
});

describe('applyTranslation', () => {
  test('ustawia .en, .en[i] i actionEn; liczy zastosowane', () => {
    const c = aiCase();
    const n = applyTranslation(c, { 'patientReport.summary.pl': 'A change was found.', 'patientReport.simpleSteps.pl.1': 'Step 2: Testing relatives.', 'familyPlan.0.actionPl': 'Test the sister', 'title.pl': '  ', 'x.pl': 5 });
    assert.equal(n, 3);
    assert.equal(c.patientReport.summary.en, 'A change was found.');
    assert.deepEqual(c.patientReport.simpleSteps.en, ['Step 1: Discuss the result.', 'Step 2: Testing relatives.', '']);
    assert.equal(c.familyPlan[0].actionEn, 'Test the sister');
    assert.equal(c.title.en, 'Analiza przypadku — BRCA1', 'pusta wartość pominięta');
  });
  test('wiodąca kropka i ścieżka do nieistniejącego węzła', () => {
    const c = aiCase();
    assert.equal(applyTranslation(c, { '.patientReport.summary.pl': 'ok', 'nope.deep.pl': 'x' }), 1);
    assert.equal(c.patientReport.summary.en, 'ok');
    assert.equal(c.nope, undefined);
  });
  test('null / zła mapa → 0', () => {
    assert.equal(applyTranslation(aiCase(), null), 0);
    assert.equal(applyTranslation(aiCase(), 'tekst'), 0);
  });

  // BŁĄD (najpoważniejszy): klucz od modelu nie jest sprawdzany — „__proto__.pl” / „constructor.prototype.pl”
  // zapisuje Object.prototype.en (prototype pollution, analyzer.js:357-361). Od tej chwili KAŻDY obiekt ma „en”.
  test('klucz „__proto__.pl” nie zanieczyszcza Object.prototype', () => {
    try {
      const n = applyTranslation(aiCase(), { '__proto__.pl': 'POLLUTED', 'constructor.prototype.pl': 'POLLUTED2' });
      assert.equal(n, 0);
      assert.equal(({}).en, undefined);
    } finally { delete Object.prototype.en; }
  });
  test('klucz „__proto__.pl” nie zanieczyszcza prototypu (naprawione)', () => {
    try {
      assert.equal(applyTranslation({}, { '__proto__.pl': 'POLLUTED', 'constructor.prototype.pl': 'POLLUTED' }), 0);
      assert.equal(({}).en, undefined);
    } finally { delete Object.prototype.en; }
    assert.equal(({}).en, undefined);
  });
  // BŁĄD: odpowiedź może wskazać dowolne pole, także nie wysłane do tłumaczenia (NO_TRANSLATE: rawText, scienceAnalysis, review…).
  test('klucze spoza wysłanych (rawText.pl, scienceAnalysis…) są ignorowane', () => {
    const c = aiCase();
    applyTranslation(c, { 'rawText.pl': 'X', 'scienceAnalysis.note.pl': 'Y', 'variant.pl': 'Z' });
    assert.equal(c.rawText.en, 'Jan Testowy, wynik: BRCA1 c.68_69del');
    assert.equal(c.scienceAnalysis.note.en, '');
    assert.equal(c.variant.en, undefined, 'variant nie jest polem {pl,en}');
  });
  // BŁĄD: gdy en jest pustą/krótszą tablicą, częściowe tłumaczenie zostawia dziury (sparse array) zamiast tekstu PL.
  test('tablica en pusta + tłumaczenie tylko elementu 2 → bez dziur', () => {
    const c = { s: { pl: ['Krok 1 i', 'Krok 2 i', 'Krok 3 i'], en: [] } };
    applyTranslation(c, { 's.pl.2': 'Step 3' });
    assert.equal(c.s.en.length, 3);
    for (let i = 0; i < 3; i++) assert.ok(i in c.s.en && typeof c.s.en[i] === 'string', `en[${i}] jest dziurą`);
  });
  // BŁĄD: klucz „….pl.0” przy pl będącym napisem zamienia en z napisu na tablicę.
  test('„x.pl.0” dla pola z pl-napisem nie zmienia typu en', () => {
    const c = { t: { pl: 'tekst i', en: '' } };
    applyTranslation(c, { 't.pl.0': 'text' });
    assert.equal(typeof c.t.en, 'string');
  });
});

describe('translateCaseToEnglish — stub fetch (worker AI NIE jest wywoływany)', () => {
  const run = (c, lines, check = () => {}) => withFetch(async (url, opts) => {
    assert.match(url, /\/translate$/, 'jedyne dozwolone (zasymulowane) wywołanie to /translate');
    check(JSON.parse(opts.body), opts);
    return ndjsonResponse(lines);
  }, () => translateCaseToEnglish(c, ' TEST-CODE '));

  test('bez kodu → bad_code, bez sieci', async () => {
    await assert.rejects(translateCaseToEnglish(aiCase(), ''), (e) => e instanceof AiProxyError && e.code === 'bad_code');
  });
  test('nic do tłumaczenia → applied 0, bez sieci', async () => {
    assert.deepEqual(await translateCaseToEnglish({ a: { pl: 'BRCA1', en: 'BRCA1' } }, 'TEST-CODE'), { applied: 0, remaining: null });
  });
  test('wysyła tylko { texts } (bez rawText / danych osobowych), stosuje odpowiedź', async () => {
    const c = aiCase();
    const out = JSON.stringify({ 'patientReport.summary.pl': 'A change was found in BRCA1.', 'title.pl': 'Case analysis — BRCA1' });
    const r = await run(c, [{ t: out.slice(0, 10) }, { t: out.slice(10) }, { done: true, remaining: 4 }], (body, opts) => {
      assert.deepEqual(Object.keys(body), ['texts']);
      assert.doesNotMatch(JSON.stringify(body), /Jan Testowy/);
      assert.equal(opts.headers['X-Access-Code'], 'TEST-CODE');
    });
    // title.pl was not sent (no Polish signal) → its translation is ignored; the classification "Patogenny" is now sent
    assert.deepEqual(r, { applied: 1, total: 5, remaining: 4, truncated: false });
    assert.equal(c.patientReport.summary.en, 'A change was found in BRCA1.');
  });
  test('śmieci zamiast JSON → bad_output; ucięte → truncated', async () => {
    await assert.rejects(run(aiCase(), [{ t: 'Sorry, I cannot.' }, { done: true, remaining: 2 }]), (e) => e.code === 'bad_output' && e.remaining === 2);
    await assert.rejects(run(aiCase(), [{ t: 'no json' }, { done: true, truncated: true, remaining: 2 }]), (e) => e.code === 'truncated');
  });
  test('błąd workera (limit) → kod błędu', async () => {
    await assert.rejects(withFetch(async () => new Response(JSON.stringify({ error: 'limit', remaining: 0 }), { status: 429 }), () => translateCaseToEnglish(aiCase(), 'TEST-CODE')), (e) => e.code === 'limit' && e.remaining === 0);
  });
  test('odpowiedź modelu z kluczem „__proto__.pl” nie zanieczyszcza prototypu (pełna ścieżka)', async () => {
    try {
      await run(aiCase(), [{ t: '{"__proto__.pl":"POLLUTED","title.pl":"Case"}' }, { done: true, remaining: 1 }]);
      assert.equal(({}).en, undefined);
    } finally { delete Object.prototype.en; }
  });
});

describe('ensureIntegrity — angielska strona Poziomu 1', () => {
  test('po przetłumaczeniu klasyfikacji EN jest przebudowane', () => {
    const c = { variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del', classification: { pl: 'Patogenny', en: 'Patogenny' } } };
    ensureIntegrity(c);
    c.variant.classification.en = 'Pathogenic';
    ensureIntegrity(c);
    assert.equal(c.integrityAndProvenance.observedFinding.en, 'Laboratory reports: BRCA1 c.68_69del; classification per report: Pathogenic.');
  });
  test('wiersz „Inheritance:” przebudowany po tłumaczeniu werdyktu', () => {
    const c = { inheritanceMode: { pl: 'AD', en: 'Autosomal dominant' }, q2Analysis: { verdictBanner: { pl: 'Wariant patogenny.', en: 'Wariant patogenny.' } } };
    ensureIntegrity(c);
    c.q2Analysis.verdictBanner.en = 'Pathogenic variant.';
    ensureIntegrity(c);
    assert.equal(c.integrityAndProvenance.inferredInterpretation.en, 'Inheritance: Autosomal dominant. Pathogenic variant.');
  });
  test('granica klasyfikacja/rozpoznanie dodana raz (idempotentne)', () => {
    const c = { variant: { classification: { pl: 'Patogenny', en: '' } } };
    ensureIntegrity(c); const once = structuredClone(c.integrityAndProvenance.classificationVsDiagnosis);
    ensureIntegrity(c);
    assert.deepEqual(c.integrityAndProvenance.classificationVsDiagnosis, once);
    assert.match(once.en, /^The classification describes the variant, not the patient\./);
  });
  // BŁĄD (niski): bez tłumaczenia EN pola „observedFinding” zawiera polską klasyfikację („…per report: Patogenny.”), a ponieważ
  // „Patogenny” nie pasuje do LOOKS_POLISH, tekst nie trafia też do /translate. Mieszanka PL/EN w wersji angielskiej.
  test('observedFinding.en bez polskiej klasyfikacji', () => {
    const c = { variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del', classification: { pl: 'Patogenny', en: '' } } };
    ensureIntegrity(c);
    assert.doesNotMatch(c.integrityAndProvenance.observedFinding.en, /Patogenny/);
  });
});

/* ======================= live-lookup.js: EN scenariuszy, isParent ======================= */
const L = await loadPrivate('live-lookup.js', ['isParent', 'scenarioOf']);
const { analyzeOfflineGeneralGenetics } = A;
const offline = (text) => Object.assign(analyzeOfflineGeneralGenetics({ text }), { analysisSource: 'offline' });
const small = (gene, hgvsc, chr, conds, extra = {}) => ({
  kind: 'small', checkedAt: '2026-12-01 10:00', query: `${gene}:${hgvsc}`,
  vep: { gene, transcript: 'NM_TEST.1', hgvsc: `NM_TEST.1:${hgvsc}`, hgvsp: '', vcf: `${chr}-1000-A-G`, assembly: 'GRCh38', consequence: 'missense_variant', impact: 'MODERATE' },
  clinvar: conds ? { accession: 'VCV000000001', classification: 'Pathogenic', conditions: conds, stars: 2, reviewStatus: 'criteria provided', url: 'https://example.invalid/1' } : null,
  gnomad: { found: false, id: `${chr}-1000-A-G` }, ...extra
});
const omim = (gene, ph) => [{ gene, geneMim: '100000', phenotypes: ph.map(([mim, name, inh]) => ({ mim, name, inheritance: inh ? { en: inh, pl: inh } : null })) }];
const BRCA1_AD = omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]);
const invalidCase = () => L.applyLiveData(offline('Gen BRCA1 c.68_69del, heterozygota.'), small('BRCA1', 'c.68_69del', '17', ['HBOC'], { omim: BRCA1_AD, hgvsCheck: { status: 'invalid', reason: 'reference mismatch' } }));
const enTexts = (c) => {
  const pr = c.patientReport || {};
  return [pr.summary?.en, pr.hereditaryExplanation?.en, ...(pr.simpleSteps?.en || []),
    ...(c.pedigreeMembers || []).flatMap((m) => [m.testMethod?.en, m.riskByScenario?.pending?.riskEn ?? toEnWhole(m.riskByScenario?.pending?.risk || '')]),
    ...(c.q2Analysis?.cards || []).flatMap((k) => k.points?.en || [])].filter(Boolean);
};

describe('scenariusze — teksty angielskie', () => {
  test('INVALID: EN pacjenta i planu rodziny w całości po angielsku', () => {
    const c = invalidCase();
    assert.equal(c.scenario, 'INVALID');
    assert.match(c.patientReport.summary.en, /^The variant as written in the report \(BRCA1 c\.68_69del\) could not be confirmed/);
    assert.equal(c.patientReport.simpleSteps.en.length, c.patientReport.simpleSteps.pl.length);
    const bad = enTexts(c).filter((t) => POLISH.test(t));
    assert.deepEqual(bad, []);
    for (const m of c.pedigreeMembers.filter((m) => /^II-[12]$/.test(m.id))) {
      assert.match(m.testMethod.en, /^On hold/);
      assert.equal(m.riskByScenario?.pending?.riskEn ?? 'To be determined', 'To be determined');
    }
  });
  test('INVALID: plakietka karty genu (card1) nie podaje modelu dziedziczenia', () => {
    const c = invalidCase();
    const card1 = c.dashboardTelemetry?.card1;
    if (card1) assert.equal(card1.badgeUnit, '?');
  });
  test('AD/AR: kroki EN tej samej długości co PL', () => {
    const c = L.applyLiveData(offline('Gen CFTR c.1521_1523del, heterozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', [['219700', 'Cystic fibrosis', 'Autosomal recessive']]) }));
    assert.equal(c.patientReport.simpleSteps.en.length, c.patientReport.simpleSteps.pl.length);
    assert.ok(c.patientReport.simpleSteps.en.every((s) => /^Step \d:/.test(s)));
  });
  // BŁĄD: scenariusz XLR (i UNKNOWN) nie ma tekstów w rewriteForScenario (live-lookup.js:870-871 „default: return”), a karta ryzyka
  // dostaje points = { pl:[txt], en:[txt] } z polskim tekstem po obu stronach (live-lookup.js:1323).
  test('XLR: karta ryzyka EN po angielsku', () => {
    const c = L.applyLiveData(offline('Pacjent, gen DMD c.31+1G>A, hemizygota.'), small('DMD', 'c.31+1G>A', 'X', ['Duchenne muscular dystrophy'], { omim: omim('DMD', [['310200', 'Duchenne muscular dystrophy', 'X-linked recessive']]) }));
    assert.equal(c.scenario, 'XLR');
    const risk = (c.q2Analysis.cards || []).flatMap((k) => k.points?.en || []).filter((t) => /50%/.test(t));
    assert.ok(risk.length);
    for (const t of risk) assert.doesNotMatch(toEnWhole(t), POLISH);
  });
});

describe('isParent', () => {
  const ped = (extra) => ({ pedigreeMembers: [{ id: 'III-1', proband: true }, ...extra] });
  test('rodzice z nazwy (PL/EN) i z układu II-1/II-2 przy probancie w III', () => {
    const c = ped([]);
    assert.equal(L.isParent({ id: 'X', name: { pl: 'Matka probanta' } }, c), true);
    assert.equal(L.isParent({ id: 'X', name: { en: "Proband's Father" } }, c), true);
    assert.equal(L.isParent({ id: 'II-2' }, c), true);
    assert.equal(L.isParent({ id: 'II-3' }, c), false);
    assert.equal(L.isParent({ id: 'II-1', proband: true }, c), false);
    assert.equal(L.isParent(null, c), false);
  });
  test('II-1 nie jest rodzicem, gdy proband jest w pokoleniu II', () => {
    assert.equal(L.isParent({ id: 'II-1' }, { pedigreeMembers: [{ id: 'II-2', proband: true }] }), false);
  });
  // BŁĄD: dopasowanie podciągów /ojciec|matka|rodzic|father|mother|parent/ (live-lookup.js:1338) uznaje za rodzica dziadków,
  // ciotki, „matkę chrzestną” itp. Takie osoby dostają w AR_AFFECTED „Prawdopodobny nosiciel — do potwierdzenia” i test rodziców.
  test('dziadkowie / ciotki nie są rodzicami', () => {
    const c = ped([]);
    for (const name of [{ pl: 'Babcia (matka ojca)', en: 'Paternal grandmother' }, { pl: 'Dziadek', en: 'Grandfather' }, { pl: 'Ciotka', en: "Mother's sister" }, { pl: 'Matka chrzestna', en: 'Godmother' }]) {
      assert.equal(L.isParent({ id: 'I-1', name }, c), false, JSON.stringify(name));
    }
  });
});

/* ======================= worker/gencode-ai.js /translate — analiza statyczna ======================= */
describe('worker /translate — walidacja wejścia (statycznie, worker nie jest uruchamiany)', () => {
  const src = readFileSync(path.join(ROOT, 'worker', 'gencode-ai.js'), 'utf8');
  const keyRe = new RegExp(src.match(/\/(\^\[\\w\.\\-\]\{1,120\}\$)\/\.test\(k\)/)[1]);
  const MAX_TRANSLATE = Number(src.match(/const MAX_TRANSLATE = (\d+)/)[1]);
  const perValue = Number(src.match(/v\.length <= (\d+)/)[1]);
  const maxKeys = Number(src.match(/Object\.entries\(t\)\.slice\(0, (\d+)\)/)[1]);
  test('stałe znalezione w źródle', () => { assert.equal(MAX_TRANSLATE, 60000); assert.equal(perValue, 4000); assert.equal(maxKeys, 600); });
  test('klucze generowane przez collectUntranslated przechodzą walidację workera', () => {
    for (const k of Object.keys(collectUntranslated(aiCase()))) assert.match(k, keyRe);
  });
  test('/translate liczy próbę dopiero po walidacji (413/400 nie zużywa limitu)', () => {
    const iVal = src.indexOf("error: 'too_large'"), iPut = src.indexOf('await env.USAGE?.put(codeKey');
    assert.ok(iVal > 0 && iPut > iVal);
  });
  // BŁĄD (obrona w głąb): walidacja kluczy w workerze przepuszcza „__proto__.pl” / „constructor.prototype.pl”
  // (gencode-ai.js:102), a model ma zwrócić „exactly the same keys” → wraca do applyTranslation (patrz pollution wyżej).
  test('worker odrzuca klucze __proto__ / constructor / prototype', () => {
    const protoRe = new RegExp(src.match(/!\/(\(\^\|\\\.\)\(__proto__\|constructor\|prototype\)\(\\\.\|\$\))\/\.test\(k\)/)[1]);
    for (const k of ['__proto__.pl', 'constructor.prototype.pl', 'a.__proto__.pl']) assert.ok(!keyRe.test(k) || protoRe.test(k), k);
  });
  // BŁĄD: niespójne limity klienta i workera — collectUntranslated liczy 55 000 znaków TREŚCI (analyzer.js:319), worker
  // 60 000 znaków JSON-a z kluczami i cudzysłowami (gencode-ai.js:104) → 413 too_large; pojedyncza wartość > 4000 znaków jest
  // po cichu ucinana (gencode-ai.js:102), a jej skrócone tłumaczenie zastępuje CAŁE pole EN.
  test('to, co klient zbiera, mieści się w limitach workera', () => {
    const c = { patientReport: {} };
    for (let i = 0; i < 400; i++) c.patientReport[`pole${i}`] = { pl: `Zdanie testowe numer ${i} jest długie i opisuje wynik badania. `.repeat(2), en: '' };
    c.long = { pl: 'Długi opis i wynik. '.repeat(250), en: '' }; // ~5000 znaków
    const texts = collectUntranslated(c);
    assert.ok(JSON.stringify(texts).length <= MAX_TRANSLATE, `JSON ${JSON.stringify(texts).length} > ${MAX_TRANSLATE} → 413`);
    assert.ok(Object.values(texts).every((v) => v.length <= perValue), 'wartość > 4000 znaków zostanie ucięta przez worker');
  });
});

describe('metryczka raportu', async () => {
  const { provenanceHtml } = await import(`${ROOT}/js/evidence-card.js`);
  test('przypadek AI z dopasowaniem ClinVar po pozycji i bez tłumaczenia', () => {
    const c = { analysisSource: 'ai', meta: { appVersion: '202612022100', createdAt: '2026-12-02 21:00', path: 'ai', aiModel: 'gemini-3.5-flash', aiTruncated: false, aiIncomplete: ['pedigreeMembers'], input: 'text' },
      live: { kind: 'small', checkedAt: '2026-12-02 21:01', vep: {}, hgvsCheck: { status: 'valid' }, clinvar: { accession: 'VCV002580782', matchedBy: 'position' }, gnomad: { found: false }, omim: [{}], clingen: { created: '2026-12-01' } } };
    const h = provenanceHtml(c, true);
    assert.match(h, /202612022100/);
    assert.match(h, /AI \(gemini-3\.5-flash\)/);
    assert.match(h, /pełna/);
    assert.doesNotMatch(h, /uzupełnione regułami/, 'sam rodowód nie jest „uzupełnieniem”');
    assert.match(h, /VCV002580782 — dopasowanie po pozycji genomowej/);
    assert.match(h, /nieprzetłumaczony tekst AI/);
  });
  test('plan awaryjny i stary przypadek bez metryczki', () => {
    assert.match(provenanceHtml({ analysisSource: 'offline', meta: { path: 'ai-fallback', aiFallback: 'truncated' } }, true), /AI nie odpowiedziało poprawnie.*ucięta odpowiedź/);
    assert.match(provenanceHtml({ analysisSource: 'offline' }, false), /unknown \(case made before this record\)/);
  });
});
