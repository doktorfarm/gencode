import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
const { applyRevision, undoRevision, buildReviseReport } = await import(`${ROOT}/js/review.js`);

const base = () => ({
  analysisSource: 'ai',
  title: { pl: 'Zespół Cowdena', en: 'Cowden syndrome' },
  variant: { gene: 'PTEN', hgvs_c: 'c.955_958del', classification: { pl: 'wg laboratorium: patogenny', en: 'pathogenic per lab' } },
  q2Analysis: {
    verdictBanner: { pl: 'Wynik wyjaśnia przyczynę objawów.', en: 'Explains the cause.' },
    cards: [{ tag: { pl: 'Analiza' }, title: { pl: 'Wariant', en: 'Variant' }, points: { pl: ['Dane z baz (na żywo 2026-12-03): ClinVar Pathogenic.', 'Delecja w ramce.'], en: ['Database data (live 2026-12-03): ClinVar Pathogenic.', 'In-frame deletion.'] } }]
  },
  integrityAndProvenance: { observedFinding: { pl: 'obs', en: 'obs' }, inferredInterpretation: { pl: 'inf', en: 'inf' } },
  patientReport: { summary: { pl: 'Masz chorobę.', en: 'You have the disease.' }, hereditaryExplanation: { pl: 'h', en: 'h' }, simpleSteps: { pl: ['Krok 1: a'], en: ['Step 1: a'] } },
  pedigreeMembers: []
});
const res = {
  verdict: 'istotne_bledy', summary: 'Nadmierna pewność.', model: 'claude-opus-5-5', usage: { input: 10000, output: 5000 },
  changes: [{ severity: 'wysoka', perspective: 'laboratoryjny', where: 'uzasadnienie', before: 'Delecja w ramce.', after: 'Przesunięcie ramki odczytu.', reason: 'c.955_958del: 4 nt' }],
  revised: {
    title: { pl: 'Wariant patogenny w genie PTEN (spektrum PHTS)', en: 'Pathogenic PTEN variant (PHTS spectrum)' },
    classification: { pl: '', en: '' },
    clinicalConclusion: { pl: 'Wynik może wyjaśniać objawy; ocenę przeprowadzi lekarz genetyk.', en: 'May explain the symptoms.' },
    reasoning: [{ title: { pl: 'Wariant', en: 'Variant' }, points: { pl: ['Przesunięcie ramki odczytu.'], en: ['Frameshift.'] } }, { title: { pl: 'nadmiarowa', en: 'extra' }, points: { pl: ['x'], en: ['x'] } }],
    observed: { pl: 'obs', en: 'obs' }, inferred: { pl: 'inf', en: 'inf' },
    patientSummary: { pl: 'Wykryto zmianę (wariant patogenny — zmiana, która może powodować chorobę).', en: 'A change was found.' },
    patientHeredity: { pl: 'h', en: 'h' },
    patientSteps: { pl: ['Krok 1: lekarz genetyk'], en: ['Step 1: geneticist'] }
  }
};

test('korekta: poprawione teksty trafiają do raportu, puste pola zostają bez zmian', () => {
  const c = applyRevision(base(), res);
  assert.equal(c.title.pl, 'Wariant patogenny w genie PTEN (spektrum PHTS)');
  assert.equal(c.variant.classification.pl, 'wg laboratorium: patogenny', 'pusta klasyfikacja nie kasuje oryginału');
  assert.match(c.q2Analysis.verdictBanner.pl, /może wyjaśniać/);
  assert.match(c.patientReport.summary.pl, /wariant patogenny — zmiana/);
  assert.equal(c.q2Analysis.cards.length, 1, 'model nie dodaje kart');
  assert.equal(c.revision.changes.length, 1);
  assert.ok(c.revision.costUsd > 0);
});
test('korekta: zdanie „Dane z baz” zostaje pierwsze i niezmienione', () => {
  const c = applyRevision(base(), res);
  assert.deepEqual(c.q2Analysis.cards[0].points.pl, ['Dane z baz (na żywo 2026-12-03): ClinVar Pathogenic.', 'Przesunięcie ramki odczytu.']);
  assert.match(c.q2Analysis.cards[0].points.en[0], /^Database data \(live/);
});
test('korekta: cofnięcie przywraca tekst sprzed korekty', () => {
  const c = undoRevision(applyRevision(base(), res));
  const b = base();
  assert.deepEqual(c.title, b.title);
  assert.deepEqual(c.q2Analysis.verdictBanner, b.q2Analysis.verdictBanner);
  assert.deepEqual(c.q2Analysis.cards[0].points, b.q2Analysis.cards[0].points);
  assert.deepEqual(c.patientReport.simpleSteps, b.patientReport.simpleSteps);
  assert.ok(c.revision.undone);
});
test('korekta: do modelu idą oba języki, bez danych rodowodu poza planem', () => {
  const r = buildReviseReport(base());
  assert.equal(r.title.en, 'Cowden syndrome');
  assert.equal(r.reasoning[0].points.pl.length, 2);
  assert.ok(!('rawText' in r));
});
test('worker: /revise jest obsługiwany i zgłaszany w /health', () => {
  const w = readFileSync(`${ROOT}/worker/gencode-omim.js`, 'utf8');
  assert.match(w, /url\.pathname === '\/revise'/);
  assert.match(w, /revise: Boolean\(env\.ANTHROPIC_API_KEY\)/);
  assert.match(w, /REVISE_SCHEMA/);
});
