// Testy obsługi błędów AI w js/app.js (handleAnalyzeCustomCase): kod błędu → komunikat albo plan awaryjny (analiza lokalna).
// Worker AI NIE jest wywoływany: fetch to stub zwracający zasymulowane odpowiedzi /analyze. DOM — minimalne atrapy.
import { test, describe, mock, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, JS, loadPrivate, withFetch, ndjsonResponse, jsonResponse } from './helpers/harness.mjs';

/* ---------- atrapy przeglądarki (przed importem app.js, który przy imporcie rejestruje DOMContentLoaded) ---------- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
const el = () => ({ textContent: '', hidden: true, value: '', classList: { add() {}, remove() {}, toggle() {} } });
let els = {};
globalThis.document = { addEventListener() {}, getElementById: (id) => els[id] || null, documentElement: {} };
globalThis.window = globalThis.window || { location: { search: '' }, addEventListener() {} };

let App, T;
before(async () => {
  const m = await loadPrivate('app.js', ['ClinicalGeneticsWorkspace', 'UI_TRANSLATIONS']);
  App = m.ClinicalGeneticsWorkspace;
  T = m.UI_TRANSLATIONS;
});

const REPORT = 'Pacjent: [usunięto]\nGen BRCA1 c.68_69del p.(Glu23ValfsTer17), heterozygota.';

/** Instance without constructor (no DOM wiring); network-touching methods replaced by spies. */
function makeApp({ text = REPORT, code = 'TEST-CODE', image = null } = {}) {
  els = { 'custom-case-textarea': { ...el(), value: text }, 'ai-code-input': { ...el(), value: code }, 'btn-run-case-label': el(), 'gc-case-error': el(), 'case-file-info': el() };
  const app = Object.create(App.prototype);
  Object.assign(app, { lang: 'pl', uploadedImageBase64: image, uploadedImageMimeType: image ? 'image/png' : null });
  app.loaded = [];
  app.liveCalls = [];
  app.loadCase = (c) => app.loaded.push(c);
  app.closeCaseModal = () => {};
  app.refreshAiBox = () => {};
  app.runLiveLookup = async (c) => { app.liveCalls.push(c); };
  return app;
}
async function runWith(app, handler) {
  const w = mock.method(console, 'warn', () => {});
  const e = mock.method(console, 'error', () => {});
  try {
    await withFetch(async (url, opts) => {
      assert.match(url, /\/analyze$/, `nieoczekiwany adres: ${url}`);
      assert.equal(opts.headers['X-Access-Code'], 'TEST-CODE');
      return handler();
    }, () => app.handleAnalyzeCustomCase());
  } finally {
    w.mock.restore();
    e.mock.restore();
  }
}

const RECOVERABLE = ['upstream', 'bad_output', 'truncated', 'empty_output', 'blocked', 'busy', 'network', 'limit', 'overloaded', 'timeout'];

describe('plan awaryjny: AI zawodzi z przyczyn niezależnych od użytkownika → analiza lokalna + bazy', () => {
  const respFor = (code) => {
    if (code === 'network') return () => { throw new TypeError('fetch failed'); };
    if (code === 'bad_output') return () => ndjsonResponse([{ t: 'nie-JSON' }, { done: true, remaining: 5 }]);
    if (code === 'truncated') return () => ndjsonResponse([{ t: '{"title":{"pl":"x"' }, { done: true, truncated: true, remaining: 5 }]);
    if (code === 'limit') return () => jsonResponse({ error: 'limit', remaining: 0, limit: 10 }, 429);
    if (code === 'busy' || code === 'upstream') return () => jsonResponse({ error: code }, 502);
    return () => ndjsonResponse([{ error: code, remaining: 5 }]);
  };
  for (const code of RECOVERABLE) {
    test(`${code} → raport lokalny z adnotacją, sprawdzenie baz uruchomione`, async () => {
      store.clear();
      const app = makeApp();
      await runWith(app, respFor(code));
      assert.equal(app.loaded.length, 1, 'raport załadowany');
      const c = app.loaded[0];
      assert.equal(c.aiFallback, code);
      assert.equal(c.analysisSource, 'offline');
      assert.match(c.integrityAndProvenance.uncertaintyNote.pl, new RegExp(`^Silnik AI nie odpowiedział poprawnie \\(${code}\\)`));
      assert.equal(c.variant.gene, 'BRCA1');
      assert.equal(app.liveCalls.length, 1);
      assert.equal(els['gc-case-error'].hidden, true, 'bez komunikatu błędu');
      assert.equal(store.has('gencode_ai_code_v1'), false, 'kod NIE zapisany po nieudanej analizie AI');
    });
  }
});

describe('błędy, które musi naprawić użytkownik → komunikat, bez raportu', () => {
  const dictPl = () => T.pl;
  const cases = [
    ['bad_code', 401, () => dictPl().ai_err_bad_code],
    ['image', 413, () => dictPl().ai_err_image],
    ['origin', 403, () => dictPl().ai_err_upstream],
    ['bad_json', 400, () => dictPl().ai_err_upstream]
  ];
  for (const [code, status, msg] of cases) {
    test(`${code} (HTTP ${status}) → komunikat`, async () => {
      store.clear();
      store.set('gencode_ai_code_v1', 'TEST-CODE');
      const app = makeApp();
      await runWith(app, () => jsonResponse({ error: code }, status));
      assert.equal(app.loaded.length, 0);
      assert.equal(els['gc-case-error'].hidden, false);
      assert.equal(els['gc-case-error'].textContent, msg());
      assert.equal(store.has('gencode_ai_code_v1'), code !== 'bad_code', 'zły kod usuwany z pamięci przeglądarki');
    });
  }
  test('błąd odzyskiwalny, ale brak tekstu (samo zdjęcie bez OCR) → komunikat zamiast raportu', async () => {
    const app = makeApp({ text: '', image: 'AQID' });
    await runWith(app, () => jsonResponse({ error: 'busy' }, 502));
    assert.equal(app.loaded.length, 0);
    assert.equal(els['gc-case-error'].textContent, T.pl.ai_err_busy);
  });
  test('limit — komunikat podstawia liczbę z serwera', () => {
    const app = makeApp();
    assert.match(app.aiErrorMessage({ code: 'limit', limit: 10 }), /\(10\)/);
    assert.equal(app.aiErrorMessage({ code: 'truncated' }), T.pl.ai_err_bad_output);
    assert.equal(app.aiErrorMessage({ code: 'nieznany' }), T.pl.ai_err_upstream);
  });
});

describe('sukces AI', () => {
  test('poprawna odpowiedź → źródło "ai", kod zapisany, Poziom 1 uzupełniony', async () => {
    store.clear();
    const app = makeApp();
    const body = JSON.stringify({ variant: { gene: 'BRCA1', hgvs_c: 'c.68_69del' }, q2Analysis: { verdictBanner: { pl: 'ok', en: '' } } });
    await runWith(app, () => ndjsonResponse([{ t: body }, { done: true, remaining: 9, limit: 10 }]));
    const c = app.loaded[0];
    assert.equal(c.analysisSource, 'ai');
    assert.equal(c.aiFallback, undefined);
    assert.equal(store.get('gencode_ai_code_v1'), 'TEST-CODE');
    assert.match(c.integrityAndProvenance.observedFinding.pl, /BRCA1 c\.68_69del/);
  });
  test('odpowiedź AI z HTML-em jest rozbrajana przed załadowaniem (sanitizeUntrustedCase)', async () => {
    const app = makeApp();
    const body = JSON.stringify({ title: { pl: '<img src=x onerror=alert(1)>' }, variant: { gene: 'BRCA1' }, q2Analysis: { verdictBanner: { pl: 'x' } }, simulator: { html: '<script>' } });
    await runWith(app, () => ndjsonResponse([{ t: body }, { done: true, remaining: 9 }]));
    const c = app.loaded[0];
    assert.doesNotMatch(c.title.pl, /</);
    assert.equal(c.simulator, undefined);
  });
});

describe('kontrakt kodów błędów: worker gencode-ai ↔ app.js (analiza statyczna, bez sieci)', () => {
  const worker = readFileSync(path.join(ROOT, 'worker', 'gencode-ai.js'), 'utf8');
  const app = readFileSync(path.join(JS, 'app.js'), 'utf8');
  // każde `error: …` do przecinka/klamry; zbiera wszystkie napisy (także z operatora ?:)
  const workerCodes = [...new Set([...worker.matchAll(/error:\s*([^,}]+)/g)].flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])))];
  const recoverable = JSON.parse(app.match(/const recoverable = [^[]*(\[[^\]]+\])/)[1].replace(/'/g, '"'));
  const mapped = [...app.match(/const map = \{([^}]+)\}/)[1].matchAll(/([a-z_]+):\s*dict\./g)].map((m) => m[1]);
  test('lista recoverable w testach = lista w app.js', () => assert.deepEqual([...recoverable].sort(), [...RECOVERABLE].sort()));
  test('każdy kod workera jest albo odzyskiwalny, albo ma własny komunikat, albo jest „techniczny” (origin/not_found/bad_json/empty)', () => {
    const technical = ['origin', 'not_found', 'bad_json', 'empty'];
    assert.ok(workerCodes.length >= 8, `znalezione kody: ${workerCodes}`);
    for (const c of workerCodes) assert.ok(recoverable.includes(c) || mapped.includes(c) || technical.includes(c), `kod workera bez obsługi: ${c}`);
  });
  test('informacyjnie: kody z listy recoverable, których worker nie zwraca', () => {
    const extra = recoverable.filter((c) => !workerCodes.includes(c) && !['bad_output', 'truncated', 'network'].includes(c));
    assert.deepEqual(extra.sort(), ['overloaded', 'timeout'], 'martwe wpisy (nieszkodliwe) — jeśli worker zacznie je zwracać, test przypomni o komunikatach');
  });
});

describe('ryzyko: nie-AI błąd w trakcie analizy', () => {
  test('wyjątek spoza AI (np. w sprawdzeniu baz) nie powinien po cichu pokazać przypadku demonstracyjnego', { todo: 'app.js:855-869 — w trybie bez ?role= (klasyczne demo) catch ładuje CASES_DATA[DEFAULT_CASE_ID] (NF1) zamiast komunikatu; w trybie role=clinician jest showCaseError()' }, async () => {
    const app = makeApp();
    app.runLiveLookup = async () => { throw new Error('nieoczekiwany błąd'); };
    const body = JSON.stringify({ variant: { gene: 'BRCA1' }, q2Analysis: { verdictBanner: { pl: 'x' } } });
    await runWith(app, () => ndjsonResponse([{ t: body }, { done: true, remaining: 9 }]));
    assert.ok(!app.loaded.some((c) => c.id === 'nf1'), 'załadowano przypadek demonstracyjny NF1 zamiast błędu');
  });
});
