// Testy js/clinic-plan.js i js/publications.js — tylko logika (bez sieci), dane fikcyjne.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { clinicPlan, caseTopic, GUIDELINES } from '../js/clinic-plan.js';
import { pubQuery, shapeSummary, pubmedSearchUrl, cleanTerms, DEFAULT_SORT, PUB_TABS, HUMANS_ONLY, normFilters } from '../js/publications.js';

const base = (sc, extra = {}) => ({ scenario: sc, live: { kind: 'small' }, variant: { gene: 'PTEN' }, scienceAnalysis: { omim: [{ phenotypes: [{ mim: '158350', name: 'Cowden syndrome 1' }] }] }, pedigreeMembers: [{ proband: true, phenotype: 'unknown' }], ...extra });
const text = (p) => p.items.map((i) => i.pl).join('\n');

describe('zalecenia poradni', () => {
  test('AD: specjalista, rodzice, kaskada, małoletni wg ESHG/ASHG, prokreacja, ponowny kontakt', () => {
    const p = clinicPlan(base('AD'));
    const t = text(p);
    assert.match(t, /ośrodka eksperckiego.*\(Cowden syndrome\)/);
    assert.match(t, /Badania kaskadowe/);
    assert.match(t, /Małoletni: badanie predykcyjne, gdy choroba może ujawnić się w dzieciństwie/);
    assert.ok(p.items.some((i) => i.basis.includes('eshg2009') && i.basis.includes('ashg2015')));
    assert.ok(p.items.some((i) => i.basis.includes('acmg2019')));
  });
  test('VUS: bez decyzji klinicznych (ACMG/AMP 2015), segregacja, reinterpretacja; bez ryzyka 50%', () => {
    const p = clinicPlan(base('VUS'));
    const t = text(p);
    assert.match(t, /nie jest podstawą decyzji klinicznych/);
    assert.match(t, /segregacji/);
    assert.doesNotMatch(t, /50%/);
    assert.ok(p.items.find((i) => /decyzji klinicznych/.test(i.pl)).basis.includes('acmg2015'));
    assert.doesNotMatch(t, /poszerzenie diagnostyki/, 'tylko gdy proband ma objawy');
    assert.match(text(clinicPlan(base('VUS', { pedigreeMembers: [{ proband: true, phenotype: 'affected' }] }))), /poszerzenie diagnostyki/);
  });
  test('nosiciel AR: partner, bez badań nosicielstwa u małoletnich', () => {
    const t = text(clinicPlan(base('AR_CARRIER')));
    assert.match(t, /badanie nosicielstwa u partnera/);
    assert.match(t, /Nosicielstwa u małoletnich nie bada się/);
  });
  test('CNV: rodzice i standard ACMG/ClinGen 2020', () => {
    const p = clinicPlan(base('CNV_AD', { live: { kind: 'cnv' } }));
    assert.match(text(p), /Badanie rodziców \(FISH, MLPA/);
    assert.ok(p.items.some((i) => i.basis.includes('cnv2020')));
  });
  test('zalecenie laboratorium z treści wyniku', () => {
    const p = clinicPlan(base('AD', { rawText: { pl: 'Gen PTEN.\nZalecenie: konsultacja w poradni genetycznej.' } }));
    assert.match(p.labRecommendation, /konsultacja w poradni/);
  });
  test('każda podstawa to znany klucz wytycznych', () => {
    for (const sc of ['AD', 'VUS', 'AR_CARRIER', 'AR_AFFECTED', 'XLR', 'CNV_AD', 'UNKNOWN'])
      for (const i of clinicPlan(base(sc)).items) for (const k of i.basis) assert.ok(GUIDELINES[k] || k === 'genereviews' || k === 'pubmed', `${sc}: ${k}`);
  });
});

describe('PubMed', () => {
  test('temat: gen + choroba bez numeru OMIM; CNV bez genu', () => {
    assert.deepEqual(caseTopic(base('AD')), { gene: 'PTEN', disease: 'Cowden syndrome' });
    assert.equal(caseTopic(base('CNV_AD', { live: { kind: 'cnv' } })).gene, '');
  });
  test('zapytania dla zakładek', () => {
    const t = { gene: 'PTEN', disease: 'Cowden syndrome' };
    assert.equal(pubQuery('cited', t), `("Cowden syndrome"[tiab] OR (PTEN[ti] AND (germline[tiab] OR hereditary[tiab] OR inherited[tiab] OR syndrome[tiab] OR familial[tiab]))) ${HUMANS_ONLY}`);
    assert.ok(PUB_TABS.filter((k) => k !== 'search').every((k) => pubQuery(k, t).endsWith(HUMANS_ONLY)), 'każda kategoria tylko badania u ludzi');
    assert.ok(pubQuery('search', t, 2026, { terms: 'x', scoped: false }).endsWith(HUMANS_ONLY));
    assert.match(pubQuery('cited', { gene: 'PTEN', disease: '' }), /^\(PTEN\[ti\] AND \(germline/);
    assert.match(pubQuery('newest', t), /hasabstract NOT \(animals/);
    assert.match(pubQuery('treatment', t, 2026), /"2016"\[dp\] : "3000"\[dp\]/);
    assert.match(pubQuery('guidelines', t), /practice guideline\[pt\].*GeneReviews\[book\]/);
    assert.equal(pubQuery('newest', { gene: '', disease: '' }), '');
    assert.match(pubmedSearchUrl('PTEN[tiab]', 'newest'), /sort=date$/);
    assert.equal(pubQuery('cited', { gene: '', disease: 'Cowden syndrome' }), `"Cowden syndrome"[tiab] ${HUMANS_ONLY}`);
  });
  test('PubMed: opisy przypadków, przeglądy i metaanalizy, własne wyszukiwanie', () => {
    const t = { gene: 'PTEN', disease: 'Cowden syndrome' };
    assert.match(pubQuery('cases', t), /AND \(case reports\[pt\]\) NOT/);
    assert.match(pubQuery('reviews', t), /review\[pt\] OR systematic review\[pt\] OR meta-analysis\[pt\]/);
    assert.match(pubQuery('search', t, 2026, { terms: 'breast surveillance' }), /^\(breast surveillance\) AND \("Cowden syndrome"\[tiab\]/);
    assert.equal(pubQuery('search', t, 2026, { terms: 'mTOR', scoped: false }), `(mTOR) ${HUMANS_ONLY}`);
    assert.equal(pubQuery('search', t, 2026, { terms: '   ' }), '');
    assert.equal(cleanTerms('a <b>\n  c'), 'a b c');
    assert.equal(cleanTerms('x'.repeat(300)).length, 200);
    assert.equal(DEFAULT_SORT.cases, 'date');
    assert.ok(PUB_TABS.every((k) => DEFAULT_SORT[k]));
    assert.match(pubmedSearchUrl('q', 'date'), /sort=date$/);
    assert.doesNotMatch(pubmedSearchUrl('q', 'cited'), /sort=/);
  });
  test('PubMed: filtry rok, wiek, język, darmowy pełny tekst', () => {
    const t = { gene: 'PTEN', disease: 'Cowden syndrome' };
    assert.match(pubQuery('newest', t, 2026, { filters: { years: 5 } }), /hasabstract AND \("2022"\[dp\] : "3000"\[dp\]\) NOT \(animals/);
    assert.match(pubQuery('cases', t, 2026, { filters: { from: 2010, to: 2015 } }), /\("2010"\[dp\] : "2015"\[dp\]\)/);
    assert.deepEqual([normFilters({ from: 2020, to: 2010 }, 2026).from, normFilters({ from: 2020, to: 2010 }, 2026).to], [2010, 2020]);
    assert.equal(normFilters({ from: 1500, age: 'x', lang: 'fra' }, 2026).from, null);
    const q = pubQuery('reviews', t, 2026, { filters: { age: 'child', lang: 'eng', free: true } });
    assert.match(q, /AND child\[mh\] AND english\[la\] AND free full text\[sb\] NOT/);
    // the doctor's year filter replaces the built-in 10-year window of "treatment"
    assert.match(pubQuery('treatment', t, 2026), /"2016"\[dp\]/);
    const tr = pubQuery('treatment', t, 2026, { filters: { from: 2000 } });
    assert.doesNotMatch(tr, /"2016"\[dp\]/);
    assert.match(tr, /\("2000"\[dp\] : "3000"\[dp\]\)/);
    assert.equal(pubQuery('cited', t, 2026, { filters: {} }), pubQuery('cited', t, 2026));
  });
  test('rekord esummary → wpis listy (bez HTML w tytule, cytowania z iCite)', () => {
    const p = shapeSummary({ uid: '123', title: 'A <i>PTEN</i> study', authors: [{ name: 'Kowalski J' }, { name: 'Nowak A' }], source: 'Genet Med', pubdate: '2024 Jan', pubtype: ['Journal Article', 'Practice Guideline'] }, { 123: 42 });
    assert.equal(p.title, 'A PTEN study');
    assert.equal(p.authors, 'Kowalski J i wsp.');
    assert.equal(p.year, '2024');
    assert.equal(p.cited, 42);
    assert.deepEqual(p.types, ['Practice Guideline']);
    assert.equal(p.url, 'https://pubmed.ncbi.nlm.nih.gov/123/');
  });
});
