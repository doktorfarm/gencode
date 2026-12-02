// Testy js/analyzer.js: parseModelJson, ensureIntegrity, analyzeOfflineGeneralGenetics, analyzeClinicalCase (proxy — TYLKO stub fetch).
// Testy oznaczone { todo } opisują znane błędy: asercja sprawdza zachowanie POPRAWNE, więc dziś „nie przechodzą” (raport: # TODO).
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, withFetch, ndjsonResponse, jsonResponse, fetchLog } from './helpers/harness.mjs';
import { readFileSync } from 'node:fs';

const A = await import(`${ROOT}/js/analyzer.js`);
const { parseModelJson: P, ensureIntegrity: E, analyzeOfflineGeneralGenetics: OFF, analyzeClinicalCase, AiProxyError } = A;

describe('parseModelJson — tolerancyjny odczyt JSON z AI', () => {
  test('czysty JSON', () => assert.deepEqual(P('{"a":1}'), { a: 1 }));
  test('blok ```json … ```', () => assert.deepEqual(P('```json\n{"a":1}\n```'), { a: 1 }));
  test('proza przed i po obiekcie + przecinki wiszące', () => assert.deepEqual(P('Oto wynik: {"a":1,"b":[1,2,],} dzięki'), { a: 1, b: [1, 2] }));
  test('BOM na początku', () => assert.deepEqual(P('﻿{"a":1}'), { a: 1 }));
  test('klamra wewnątrz napisu nie myli parsera', () => assert.deepEqual(P('{"a":"}","b":2'), { a: '}', b: 2 }));
  test('ucięty w środku napisu → domknięty', () => assert.deepEqual(P('{"a":"x","b":"abc'), { a: 'x', b: 'abc' }));
  test('ucięty po dwukropku → null jako wartość', () => assert.deepEqual(P('{"a":"x","b":'), { a: 'x', b: null }));
  test('ucięta tablica', () => assert.deepEqual(P('{"a":[1,2'), { a: [1, 2] }));
  test('ucięty po przecinku w zagnieżdżonym obiekcie', () => assert.deepEqual(P('{"v":{"g":"BRCA1",'), { v: { g: 'BRCA1' } }));
  test('puste / null / brak obiektu → null', () => {
    assert.equal(P(''), null);
    assert.equal(P(null), null);
    assert.equal(P(undefined), null);
    assert.equal(P('brak JSON'), null);
  });
  test('sam JSON-owy array (bez obiektu) → null', () => assert.equal(P('[1,2]'), null));

  // --- znane słabości (odpowiedź AI z takim ucięciem/prozą przepada → błąd "truncated"/"bad_output" → plan awaryjny)
  test('ucięty w środku KLUCZA powinien dać obiekt z wcześniejszymi polami', () => {
    assert.deepEqual(P('{"a":"x","b'), { a: 'x' });
  });
  test('ucięty w środku literału (tru / 1.) powinien zachować wcześniejsze pola', () => {
    assert.ok(P('{"a":"x","b":tru'));
    assert.ok(P('{"a":"x","b":1.'));
  });
  test('klamra w prozie PRZED obiektem nie powinna psuć odczytu', () => {
    assert.deepEqual(P('Uwaga {ważne}: {"a":1}'), { a: 1 });
  });
  test('usuwanie wiszących przecinków nie powinno zmieniać treści napisów', () => {
    assert.deepEqual(P('{"a":"x, }", "b":[1,]}'), { a: 'x, }', b: [1] });
  });
});

describe('ensureIntegrity — Poziom 1 z pól wyniku', () => {
  const base = () => ({
    variant: {
      gene: 'BRCA1', transcript: 'NM_007294.4', hgvs_c: 'c.68_69del', hgvs_p: 'p.(Glu23ValfsTer17)',
      genomic_grch38: 'chr17:43124027 (GRCh38)', classification: { pl: 'Patogenny', en: 'Pathogenic' }, germlineLikelihood: 'heterozygota'
    },
    inheritanceMode: { pl: 'Autosomalne dominujące', en: 'Autosomal dominant' },
    q2Analysis: { verdictBanner: { pl: 'Wariant patogenny.', en: 'Pathogenic.' } }
  });
  test('buduje observedFinding z pól wariantu, bez etykiety genomu (GRCh38)', () => {
    const ip = E(base()).integrityAndProvenance;
    assert.match(ip.observedFinding.pl, /^Laboratorium opisuje: BRCA1 NM_007294\.4 c\.68_69del p\.\(Glu23ValfsTer17\)/);
    assert.match(ip.observedFinding.pl, /położenie: chr17:43124027;/);
    assert.doesNotMatch(ip.observedFinding.pl, /GRCh3[78]|hg19|hg38/);
    assert.match(ip.observedFinding.pl, /zygotyczność\/pochodzenie: heterozygota/);
    assert.match(ip.observedFinding.pl, /klasyfikacja wg wyniku: Patogenny/);
    assert.match(ip.observedFinding.en, /classification per report: Pathogenic/);
  });
  test('nie dubluje położenia, gdy jest już w zapisie wariantu (forma chrN:g.)', () => {
    const c = base();
    c.variant.hgvs_c = 'chr17:g.43124027del';
    c.variant.genomic_grch38 = 'chr17:43124027';
    assert.doesNotMatch(E(c).integrityAndProvenance.observedFinding.pl, /położenie/);
  });
  test('nie dubluje położenia przy zapisie NC_0000NN.x:g.', () => {
    const c = base();
    c.variant.hgvs_c = 'NC_000017.11:g.43124027del';
    c.variant.genomic_grch38 = 'chr17:43124027';
    assert.doesNotMatch(E(c).integrityAndProvenance.observedFinding.pl, /położenie/);
  });
  test('pomija transkrypt będący prążkiem chromosomu', () => {
    const c = base();
    c.variant.transcript = 'prążek 17q21.31';
    assert.doesNotMatch(E(c).integrityAndProvenance.observedFinding.pl, /prążek/);
  });
  test('inferredInterpretation = dziedziczenie + werdykt', () => {
    const ip = E(base()).integrityAndProvenance;
    assert.equal(ip.inferredInterpretation.pl, 'Sposób dziedziczenia: Autosomalne dominujące. Wariant patogenny.');
    assert.equal(ip.inferredInterpretation.en, 'Inheritance: Autosomal dominant. Pathogenic.');
  });
  test('granica klasyfikacja ≠ rozpoznanie zawsze obecna; dopisek z baz zachowany za nią', () => {
    const c = base();
    c.integrityAndProvenance = { classificationVsDiagnosis: { pl: 'sprawdzono na żywo', en: 'checked live' } };
    const b = E(c).integrityAndProvenance.classificationVsDiagnosis;
    assert.match(b.pl, /^Klasyfikacja „Patogenny” opisuje wariant, nie pacjenta\. .* sprawdzono na żywo$/);
    assert.match(b.en, /not the patient.*checked live$/);
  });
  test('nie nadpisuje pól, które AI już wypełniło', () => {
    const c = base();
    c.integrityAndProvenance = { observedFinding: { pl: 'AI: opis', en: 'AI' }, inferredInterpretation: { pl: 'AI: interpretacja', en: 'AI' } };
    const ip = E(c).integrityAndProvenance;
    assert.equal(ip.observedFinding.pl, 'AI: opis');
    assert.equal(ip.inferredInterpretation.pl, 'AI: interpretacja');
  });
  test('idempotentne — drugie wywołanie nie dokleja zdania granicy drugi raz', () => {
    const once = E(base());
    const first = once.integrityAndProvenance.classificationVsDiagnosis.pl;
    assert.equal(E(once).integrityAndProvenance.classificationVsDiagnosis.pl, first);
  });
  test('wejście nie-obiektowe zwracane bez zmian', () => {
    assert.equal(E(null), null);
    assert.equal(E('x'), 'x');
  });
  test('raport bez wariantu — nie rzuca, dodaje tylko granicę', () => {
    const ip = E({}).integrityAndProvenance;
    assert.equal(ip.observedFinding, undefined);
    assert.match(ip.classificationVsDiagnosis.pl, /opisuje wariant, nie pacjenta/);
  });
  test('granica jako NAPIS z AI ze słowem „rozpoznano” powinna zostać zamieniona na pełne zdanie granicy', () => {
    const c = base();
    c.integrityAndProvenance = { classificationVsDiagnosis: 'Nie rozpoznano wariantu w bazach.' };
    const b = E(c).integrityAndProvenance.classificationVsDiagnosis;
    assert.equal(typeof b, 'object');
    assert.match(b.pl, /opisuje wariant, nie pacjenta/);
  });
});

describe('analyzeOfflineGeneralGenetics — analiza lokalna (bez AI)', () => {
  const O = (text) => OFF({ text });
  test('BRCA1 frameshift, heterozygota, pacjentka', () => {
    const r = O('Pacjentka, gen BRCA1: wariant c.68_69del p.(Glu23ValfsTer17) w stanie heterozygotycznym. Materiał: krew.');
    assert.equal(r.variant.gene, 'BRCA1');
    assert.equal(r.variant.hgvs_c, 'c.68_69del');
    assert.equal(r.variant.hgvs_p, 'p.(Glu23ValfsTer17)');
    assert.equal(r.variant.germlineLikelihood, 'heterozygota');
    assert.match(r.inheritanceMode.pl, /^Autosomalne dominujące/);
    assert.equal(r.pedigreeMembers.find((m) => m.proband).sex, 'F');
  });
  test('nigdy nie wymyśla klasyfikacji ani danych z baz', () => {
    const r = O('Gen BRCA1 c.68_69del');
    assert.match(r.variant.classification.pl, /Niesklasyfikowany/);
    assert.match(r.scienceAnalysis.clinvar.significance, /nie sprawdzono/);
    assert.equal(r.scienceAnalysis.gnomad.globalAF, 'nie sprawdzono');
    assert.match(r.integrityAndProvenance.classificationVsDiagnosis.pl, /^ANALIZA OFFLINE/);
    for (const s of r.integrityAndProvenance.sources) assert.match(s.status, /Nie sprawdzono|Brak klasyfikacji/);
  });
  test('CFTR homozygota → AR', () => {
    const r = O('Gen CFTR c.1521_1523del p.(Phe508del), homozygota.');
    assert.equal(r.variant.germlineLikelihood, 'homozygota');
    assert.match(r.inheritanceMode.pl, /^Autosomalne recesywne/);
    assert.equal(r.dashboardTelemetry.cond2.val, '25.0');
  });
  test('złożona heterozygota rozpoznana z opisu', () => {
    assert.equal(O('CFTR c.1521_1523delCTT oraz c.350G>A — złożona heterozygota.').variant.germlineLikelihood, 'złożona heterozygota');
  });
  test('DMD, pacjent, hemizygota → X-linked, płeć M', () => {
    const r = O('Pacjent, gen DMD: delecja eksonów 45–50, hemizygota.');
    assert.match(r.inheritanceMode.pl, /^Sprzężone z chromosomem X/);
    assert.equal(r.variant.hgvs_c, 'delecja (eksony 45–50)');
    assert.equal(r.pedigreeMembers.find((m) => m.proband).sex, 'M');
  });
  test('CNV z koordynatami: etykieta i położenie', () => {
    const r = O('Heterozygotyczna delecja eksonów 3-5 genu PMS2, chr7:5 970 000-6 010 000.');
    assert.equal(r.variant.gene, 'PMS2');
    assert.equal(r.variant.hgvs_c, 'heterozygotyczna delecja (eksony 3–5) chr7:5970000–6010000');
    assert.equal(r.variant.genomic_grch38, 'chr7:5970000–6010000');
  });
  test('kariotyp bez genów → cytogenetyka', () => {
    const r = O('Kariotyp 46,XY,t(11;22)(q23;q11.2)');
    assert.equal(r.variant.hgvs_c, 'Kariotyp / Rearanżacja');
    assert.match(r.inheritanceMode.pl, /^Chromosomowe/);
  });
  test('wynik ujemny → ostrzeżenie w werdykcie', () => {
    const r = O('Nie stwierdzono wariantów patogennych w genach BRCA1, BRCA2.');
    assert.match(r.q2Analysis.verdictBanner.pl, /sprawdź, czy wynik nie jest ujemny/);
    assert.equal(r.variant.hgvs_c, 'Wariant nieodczytany z opisu');
  });
  test('wynik ujemny NIE jest zgłaszany, gdy jest notacja c.', () => {
    assert.doesNotMatch(O('Nie stwierdzono innych wariantów. BRCA1 c.68_69del').q2Analysis.verdictBanner.pl, /ujemny/);
  });
  test('materiał z guza → wymóg weryfikacji z krwi', () => {
    const r = O('Badanie materiału z guza (FFPE): TP53 c.817C>T p.(Arg273Cys).');
    assert.match(r.variant.sampleSource.pl, /guza/);
    assert.match(r.variant.germlineLikelihood, /materiał z guza/);
  });
  test('lista genów bez skrótów technicznych (NGS, MLPA…)', () => {
    const g = O('Panel NGS (MLPA): geny PALB2, BRCA2 i ATM. PALB2:c.509_510del').variant.gene.split(' / ');
    assert.deepEqual([...g].sort(), ['ATM', 'BRCA2', 'PALB2']);
  });
  test('kolejność genów powinna być jak w tekście', () => {
    assert.equal(O('Panel NGS (MLPA): geny PALB2, BRCA2 i ATM. PALB2:c.509_510del').variant.gene, 'PALB2 / BRCA2 / ATM');
  });
  test('ucięcie odpowiedzi AI w środku klucza gubi cały raport (dowód w realnym przepływie)', async () => {
    // ten sam scenariusz co w analyzeClinicalCase poniżej, tylko na samej funkcji
    const s = JSON.stringify({ variant: { gene: 'BRCA1' }, q2Analysis: { verdictBanner: { pl: 'x' } }, patientReport: { summary: { pl: 'abc' } } });
    assert.ok(P(s.slice(0, s.indexOf('"pl":"abc') + 1))?.variant);
  });
  test('pusty tekst — nie rzuca, placeholder genu', () => {
    const r = O('');
    assert.equal(r.variant.gene, 'Gen / Locus');
  });

  // --- znane błędy
  test('słowo „plasma” nie powinno zmieniać BRCA1 w chorobę AR', () => {
    const r = O('Gen BRCA1 c.68_69del p.(Glu23ValfsTer17), heterozygota. DNA wyizolowano z osocza (plasma).');
    assert.match(r.inheritanceMode.pl, /^Autosomalne dominujące/);
  });
  test('nagłówek wielkimi literami („WYNIK:”, „OPIS:”) nie jest genem', () => {
    assert.equal(O('WYNIK: NM_000492.4(CFTR):c.1521_1523del p.(Phe508del), homozygota.').variant.gene, 'CFTR');
    assert.equal(O('Badanie panelowe. OPIS: c.1A>G w genie GJB2.').variant.gene, 'GJB2');
  });
  test('MECP2 (gen sprzężony z X) nie powinien dostać domyślnie AD', () => {
    assert.doesNotMatch(O('Syn, gen MECP2 c.473C>T').inheritanceMode.pl, /^Autosomalne dominujące/);
  });
});

describe('analyzeClinicalCase przez proxy — stub fetch (worker AI NIE jest wywoływany)', () => {
  const okCase = { variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del', classification: { pl: 'Patogenny', en: '' } }, q2Analysis: { verdictBanner: { pl: 'Wariant patogenny.', en: '' } } };
  const call = (resp) => withFetch(async (url) => {
    assert.match(url, /\/analyze$/, 'jedyne dozwolone (zasymulowane) wywołanie to /analyze');
    if (resp instanceof Error) throw resp;
    return typeof resp === 'function' ? resp() : resp;
  }, () => analyzeClinicalCase({ text: 'Jan Testowy — BRCA1 c.68_69del', accessCode: 'TEST-CODE' }));
  const quiet = () => mock.method(console, 'warn', () => {});

  test('strumień NDJSON z JSON-em w bloku ``` → raport z Poziomem 1 i en ← pl', async () => {
    const s = JSON.stringify(okCase);
    const r = await call(() => ndjsonResponse([{ t: '```json\n' + s.slice(0, 20) }, { t: s.slice(20) + '\n```' }, { done: true, remaining: 7, limit: 10 }]));
    assert.equal(r.variant.gene, 'BRCA1');
    assert.equal(r._aiRemaining, 7);
    assert.match(r.integrityAndProvenance.observedFinding.pl, /Laboratorium opisuje: BRCA1 c\.68_69del/);
    assert.equal(r.variant.classification.en, 'Patogenny', 'puste "en" uzupełnione z "pl"');
    assert.equal(r.rawText.pl, 'Jan Testowy — BRCA1 c.68_69del');
  });
  test('ucięta odpowiedź z rdzeniem (variant + q2Analysis) → przyjęta z notą o ucięciu', async () => {
    const s = JSON.stringify({ ...okCase, patientReport: { summary: { pl: 'abc' } } });
    // cięcie w środku WARTOŚCI napisu ("ab|c"); cięcie w kluczu to osobny znany błąd (patrz parseModelJson todo)
    const r = await call(() => ndjsonResponse([{ t: s.slice(0, s.indexOf('abc') + 2) }, { done: true, truncated: true, remaining: 3 }]));
    assert.equal(r.variant.gene, 'BRCA1');
    assert.match(r.integrityAndProvenance.uncertaintyNote.pl, /^Odpowiedź AI została ucięta/);
  });
  test('ucięta odpowiedź BEZ rdzenia → AiProxyError("truncated")', async () => {
    const w = quiet();
    await assert.rejects(call(() => ndjsonResponse([{ t: '{"title":{"pl":"x"},"patientRep' }, { done: true, truncated: true, remaining: 3 }])), (e) => e instanceof AiProxyError && e.code === 'truncated' && e.remaining === 3);
    w.mock.restore();
  });
  test('śmieci zamiast JSON → AiProxyError("bad_output"); log bez treści przypadku', async () => {
    const w = quiet();
    await assert.rejects(call(() => ndjsonResponse([{ t: 'Przepraszam, nie mogę.' }, { done: true, remaining: 2 }])), (e) => e.code === 'bad_output');
    const logged = JSON.stringify(w.mock.calls.map((c) => c.arguments));
    assert.doesNotMatch(logged, /Przepraszam|Testowy/, 'treść modelu/przypadku nie trafia do konsoli');
    w.mock.restore();
  });
  test('błąd w strumieniu {"error":"empty_output"} → AiProxyError("empty_output")', async () => {
    await assert.rejects(call(() => ndjsonResponse([{ error: 'empty_output', remaining: 4 }])), (e) => e.code === 'empty_output' && e.remaining === 4);
  });
  test('brak linii końcowej → "upstream"', async () => {
    await assert.rejects(call(() => ndjsonResponse([{ t: '{"a":1}' }])), (e) => e.code === 'upstream');
  });
  for (const [status, body, code] of [[401, { error: 'bad_code' }, 'bad_code'], [429, { error: 'limit', remaining: 0, limit: 10 }, 'limit'], [502, { error: 'busy' }, 'busy'], [413, { error: 'image' }, 'image']]) {
    test(`HTTP ${status} ${body.error} → AiProxyError("${code}")`, async () => {
      await assert.rejects(call(() => jsonResponse(body, status)), (e) => e instanceof AiProxyError && e.code === code);
    });
  }
  test('HTTP 500 bez JSON → "upstream"', async () => {
    await assert.rejects(call(() => new Response('oops', { status: 500 })), (e) => e.code === 'upstream');
  });
  test('błąd sieci → "network"', async () => {
    await assert.rejects(call(new TypeError('fetch failed')), (e) => e.code === 'network');
  });
  test('bez kodu i bez klucza → analiza lokalna, zero wywołań sieci', async () => {
    const n = fetchLog.length;
    const r = await analyzeClinicalCase({ text: 'Gen BRCA1 c.68_69del' });
    assert.equal(r.variant.gene, 'BRCA1');
    assert.equal(fetchLog.length, n);
  });
});

describe('pakiet 3: materiał, homozygota AR, płeć', () => {
  const O = (text) => OFF({ text });
  test('materiał tylko z opisu materiału; wzmianka o kontroli w osoczu go nie ustawia', () => {
    assert.match(O('Materiał: krew obwodowa EDTA. Gen BRCA1 c.68_69del, heterozygota.').variant.sampleSource.pl, /Krew obwodowa/);
    assert.match(O('Gen BRCA1 c.68_69del, heterozygota. Kontrola: plasma (ctDNA).').variant.sampleSource.pl, /nie podano/);
    assert.match(O('DNA wyizolowane z krwi. Gen BRCA1 c.68_69del.').variant.sampleSource.pl, /Krew/);
  });
  test('homozygota (gen spoza listy AR): rodzice jako nosiciele, bez „de novo”', () => {
    const c = O('Homozygotyczna zmiana w genie SLC26A4 c.707T>C, homozygota.');
    assert.doesNotMatch(c.integrityAndProvenance.uncertaintyNote.pl, /de novo/);
    const father = c.pedigreeMembers.find((m) => m.id === 'II-1');
    assert.doesNotMatch(father.condition.pl + father.clinicalRationale.pl, /de novo/);
  });
  test('płeć nieustalona → "U" (romb), nie domyślnie kobieta', () => {
    const p = O('Gen BRCA1 c.68_69del, heterozygota.').pedigreeMembers.find((m) => m.proband);
    assert.equal(p.sex, 'U');
    assert.equal(O('Pacjentka, gen BRCA1 c.68_69del.').pedigreeMembers.find((m) => m.proband).sex, 'F');
  });
});

describe('nowy format odpowiedzi AI (sam tekst, tylko "pl", wymuszony schemat)', () => {
  const call = (resp) => withFetch(async () => resp(), () => A.analyzeClinicalCase({ text: 'Pacjentka (fikcyjna), gen BRCA1 c.68_69del, heterozygota.', accessCode: 'TEST' }));
  const textOnly = {
    title: { pl: 'Zespół dziedzicznej predyspozycji BRCA1' }, category: { pl: 'Onkogenetyka' }, inheritanceMode: { pl: 'Autosomalne dominujące' },
    variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del', classification: { pl: 'Patogenny' } },
    q2Analysis: { verdictBanner: { pl: 'Wariant patogenny w BRCA1.' }, cards: [{ tag: { pl: 'Mechanizm' }, title: { pl: 'Utrata funkcji' }, points: { pl: ['Przesunięcie ramki odczytu.'] } }] },
    patientReport: { headline: { pl: 'Wynik' }, summary: { pl: 'Wykryto zmianę w genie BRCA1.' }, hereditaryExplanation: { pl: 'Dziedziczenie dominujące.' }, simpleSteps: { pl: ['Krok 1: Omów wynik z lekarzem genetykiem.'] } },
    patientCard: { title: { pl: 'Karta' }, subtitle: { pl: 'BRCA1' }, footer: { pl: 'Karta informacyjna.' }, sections: [{ key: 'dx', title: { pl: 'Rozpoznanie' }, items: [{ label: { pl: 'Nazwa choroby' }, text: { pl: 'Zespół HBOC' } }] }] }
  };
  test('pola tylko "pl" dostają miejsce na angielski; rodowód i plan buduje aplikacja; bez noty „niepełna”', async () => {
    const r = await call(() => ndjsonResponse([{ t: JSON.stringify(textOnly) }, { done: true, remaining: 7 }]));
    assert.equal(r.title.pl, 'Zespół dziedzicznej predyspozycji BRCA1');
    assert.ok('en' in r.title && 'en' in r.q2Analysis.cards[0].points);
    assert.ok(Array.isArray(r.pedigreeMembers) && r.pedigreeMembers.length >= 2, 'rodowód z reguł aplikacji');
    assert.doesNotMatch(r.integrityAndProvenance?.uncertaintyNote?.pl || '', /niepełna/);
  });
  test('brak tekstu dla lekarza (q2Analysis) → uzupełniony regułami i oznaczony notą', async () => {
    const { q2Analysis, ...rest } = textOnly;
    const r = await call(() => ndjsonResponse([{ t: JSON.stringify(rest) }, { done: true, remaining: 7 }]));
    assert.ok(r.q2Analysis?.verdictBanner?.pl);
    assert.match(r.integrityAndProvenance.uncertaintyNote.pl, /Odpowiedź AI była niepełna/);
  });
});

describe('worker: schemat odpowiedzi (analiza statyczna)', () => {
  const src = readFileSync(`${ROOT}/worker/gencode-ai.js`, 'utf8');
  test('/analyze wysyła responseSchema z wymaganymi sekcjami; /translate bez schematu', () => {
    assert.match(src, /responseSchema: schema/);
    assert.match(src, /const schema = isTranslate \? null : REPORT_SCHEMA/);
    for (const k of ['title', 'variant', 'q2Analysis', 'patientReport', 'patientCard']) assert.match(src.slice(src.indexOf('const REPORT_SCHEMA')), new RegExp(`'${k}'`));
  });
  test('model, który odrzuca schemat (400), dostaje zapytanie bez schematu', () => {
    assert.match(src, /res\.status === 400 && useSchema && schema/);
  });
  test('prompt nie prosi już o rodowód ani plan rodziny', () => {
    const p = src.slice(src.indexOf('function buildPrompt'));
    assert.doesNotMatch(p, /pedigreeMembers|riskByScenario|dashboardTelemetry/);
  });
});

describe('uzupełnianie rodowodu przy AI: nazwa genu z odczytu AI, nie z zaszumionego OCR', () => {
  test('„TENIS / PTEN” z lokalnego odczytu zamienione na gen od AI', () => {
    const c = { variant: { gene: 'PTEN', hgvs_c: 'c.955_958del' }, q2Analysis: { verdictBanner: { pl: 'x', en: '' }, cards: [] }, patientReport: { summary: { pl: 's', en: '' } } };
    A.completeFromOffline(c, 'gen TENIS i PTEN c.955_958del heterozygota');
    assert.doesNotMatch(JSON.stringify(c.pedigreeMembers), /TENIS/);
    assert.match(JSON.stringify(c.pedigreeMembers), /PTEN/);
  });
});
