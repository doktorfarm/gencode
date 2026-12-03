// Testy js/live-lookup.js: parseCoords, parseTarget, applyInheritance (przez applyLiveData), scenariusze, złożona heterozygota.
// Funkcje prywatne ładowane przez loadPrivate (kod aplikacji bez zmian). Odpowiedzi baz — wyłącznie fikcyjne obiekty `live`.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, loadPrivate, fetchLog } from './helpers/harness.mjs';

const L = await loadPrivate('live-lookup.js', ['parseTarget', 'parseCoords', 'inhClass', 'scenarioOf']);
const { applyLiveData, liveLookup } = L;
const { analyzeOfflineGeneralGenetics } = await import(`${ROOT}/js/analyzer.js`);

/* ---------- fikcyjne dane ---------- */
const offline = (text) => Object.assign(analyzeOfflineGeneralGenetics({ text }), { analysisSource: 'offline' });
const small = (gene, hgvsc, chr, conds, extra = {}) => ({
  kind: 'small', checkedAt: '2026-12-01 10:00', query: `${gene}:${hgvsc}`,
  vep: { gene, transcript: 'NM_TEST.1', hgvsc: `NM_TEST.1:${hgvsc}`, hgvsp: '', vcf: `${chr}-1000-A-G`, assembly: 'GRCh38', consequence: 'missense_variant', impact: 'MODERATE' },
  clinvar: conds ? { accession: 'VCV000000001', classification: 'Pathogenic', conditions: conds, stars: 2, reviewStatus: 'criteria provided', url: 'https://www.ncbi.nlm.nih.gov/clinvar/variation/1/' } : null,
  gnomad: { found: false, id: `${chr}-1000-A-G` },
  ...extra
});
const omim = (gene, ph) => [{ gene, geneMim: '100000', phenotypes: ph.map(([mim, name, inh]) => ({ mim, name, inheritance: inh ? { en: inh, pl: inh } : null })) }];
const CF = [['219700', 'Cystic fibrosis', 'Autosomal recessive'], ['211400', 'Sweat chloride elevation without CF', null]];
const cfCompound = () => {
  const l = small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', CF) });
  l.others = [small('CFTR', 'c.350G>A', '7', ['Cystic fibrosis'])];
  return l;
};
const proband = (c) => c.pedigreeMembers.find((m) => m.proband);
const riskCardText = (c) => (c.q2Analysis.cards.find((x) => /ryzyka|penetracja/i.test(x.tag?.pl || '')).points.pl || []).join(' ');

describe('parseCoords — koordynaty CNV', () => {
  const pc = L.parseCoords;
  test('ISCN arr[GRCh37] … x1 (z przecinkami)', () => assert.deepEqual(pc('arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1'), { chr: '22', start: 18900000, end: 21500000, copies: 1, asm: 'GRCh37' }));
  test('ISCN arr[hg19] … x3 → GRCh37, kopie 3', () => assert.equal(pc('arr[hg19] 22q11.21(18900000_21500000)x3').copies, 3));
  test('ISCN chrX x0', () => assert.deepEqual(pc('arr[GRCh38] Xp21.1(31000000-31500000)x0'), { chr: 'X', start: 31000000, end: 31500000, copies: 0, asm: 'GRCh38' }));
  test('NC_000023 → chrX', () => assert.deepEqual(pc('NC_000023.11:g.31000000_31100000del'), { chr: 'X', start: 31000000, end: 31100000 }));
  test('chr7:g.start_end', () => assert.deepEqual(pc('chr7:g.5970000_6010000del'), { chr: '7', start: 5970000, end: 6010000 }));
  test('spacje i półpauza jako separatory tysięcy/zakresu', () => assert.deepEqual(pc('chr12:21 007 962 – 21 392 730'), { chr: '12', start: 21007962, end: 21392730 }));
  test('kropki jako separatory tysięcy', () => assert.deepEqual(pc('chr22:18.900.000-21.500.000'), { chr: '22', start: 18900000, end: 21500000 }));
  test('goły zapis 7:start-end', () => assert.deepEqual(pc('Region 7:5970000-6010000'), { chr: '7', start: 5970000, end: 6010000 }));
  test('zakres < 1000 pz nie jest CNV (mała delecja / zakres c.)', () => {
    assert.equal(pc('NC_000007.14:g.117559590_117559592del'), null);
    assert.equal(pc('chr7:117559590-117559592'), null);
    assert.equal(pc('chr1:1000-1500'), null);
    assert.equal(pc('c.100_200del'), null);
  });
  test('tekst bez koordynat → null', () => assert.equal(pc('delecja eksonów 3-5 genu PMS2'), null));
});

describe('parseTarget — co sprawdzić w bazach', () => {
  const pt = L.parseTarget;
  test('CFTR: dwa warianty, gen i transkrypt dziedziczone przez drugi wariant, normalizacja delCTT → del', () => {
    const t = pt({ variant: { gene: 'CFTR', hgvs_c: 'c.1521_1523del' }, rawText: { pl: 'CFTR NM_000492.4: c.1521_1523delCTT p.(Phe508del) oraz c.350G>A p.(Arg117His) w trans' } });
    assert.equal(t.gene, 'CFTR');
    assert.equal(t.nm, 'NM_000492.4');
    assert.deepEqual(t.variants.map((v) => [v.hgvsC, v.gene, v.labP]), [['c.1521_1523del', 'CFTR', 'p.(Phe508del)'], ['c.350G>A', 'CFTR', 'p.(Arg117His)']]);
    assert.equal(t.cnv, null);
  });
  test('panel: gen z wcześniejszego zdania NIE jest przypisany do wariantu', () => {
    const t = pt({ variant: { gene: 'BRCA1 / BRCA2 / PALB2' }, rawText: { pl: 'Panel: BRCA1, BRCA2, PALB2. Wynik: c.5266dupC p.(Gln1756ProfsTer74).' } });
    assert.deepEqual(t.genes, ['BRCA1', 'BRCA2', 'PALB2']);
    assert.equal(t.gene, '');
    assert.equal(t.hgvsC, 'c.5266dup');
    assert.equal(t.variants[0].labP, 'p.(Gln1756ProfsTer74)');
  });
  test('dwa geny, każdy z własnym wariantem', () => {
    const t = pt({ variant: { gene: 'MLH1 / MSH2' }, rawText: { pl: 'MLH1 c.350C>T; MSH2 c.942+3A>T' } });
    assert.deepEqual(t.variants.map((v) => [v.gene, v.hgvsC]), [['MLH1', 'c.350C>T'], ['MSH2', 'c.942+3A>T']]);
  });
  test('wariant intronowy / 5′UTR / delG', () => {
    assert.equal(pt({ variant: { gene: 'DMD', hgvs_c: 'c.31+1G>A' }, rawText: { pl: 'gen DMD: c.31+1G>A hemizygota' } }).hgvsC, 'c.31+1G>A');
    assert.equal(pt({ variant: { gene: 'TTN' }, rawText: { pl: 'TTN c.-23A>G' } }).hgvsC, 'c.-23A>G');
    assert.equal(pt({ variant: { gene: 'GJB2' }, rawText: { pl: 'GJB2 c.35delG homozygota' } }).hgvsC, 'c.35del');
  });
  test('maks. 4 warianty z jednego opisu', () => {
    assert.equal(pt({ variant: { gene: 'CFTR' }, rawText: { pl: 'CFTR c.1521_1523delCTT i c.350G>A i c.3909C>G i c.1624G>T i c.2051_2052delinsG' } }).variants.length, 4);
  });
  test('genom referencyjny tylko z tekstu laboratorium', () => {
    assert.equal(pt({ variant: { gene: 'NF1' }, rawText: { pl: 'NF1 c.3525_3526delAG (GRCh37)' } }).asmHint, 'GRCh37');
    assert.equal(pt({ variant: { gene: 'NF1', genomic_grch38: 'chr17-1-A-G (GRCh37)' }, rawText: { pl: 'NF1 c.3525_3526del' } }).asmHint, null);
  });
  test('placeholdery „Gen / Locus” i „Kariotyp” nie są genami', () => {
    assert.deepEqual(pt({ variant: { gene: 'Gen / Locus' }, rawText: { pl: '' } }).genes, []);
    assert.deepEqual(pt({ variant: { gene: 'Kariotyp' }, rawText: { pl: '' } }).genes, []);
  });
  test('CNV z ISCN → cnv z isDup wg liczby kopii', () => {
    const t = pt({ variant: { gene: 'Gen / Locus' }, rawText: { pl: 'arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1' } });
    assert.deepEqual(t.cnv, { chr: '22', start: 18900000, end: 21500000, isDup: false });
    assert.equal(t.asmHint, 'GRCh37');
    assert.equal(pt({ variant: {}, rawText: { pl: 'arr[GRCh38] 22q11.21(18900000-21500000)x3' } }).cnv.isDup, true);
  });
  test('CNV opisana słownie bez koordynat → cnvWords', () => {
    const t = pt({ variant: { gene: 'PMS2' }, rawText: { pl: 'delecja eksonów 3-5 genu PMS2' } });
    assert.equal(t.cnv, null);
    assert.equal(t.cnvWords, true);
    assert.equal(t.hgvsC, undefined);
  });
  test('„GEN NM_…: c.” w opisie z kilkoma genami powinno przypisać gen do wariantu', () => {
    const t = pt({ variant: { gene: 'BRCA1 / BRCA2' }, rawText: { pl: 'Analizowano BRCA1 i BRCA2. Wynik: BRCA2 NM_000059.4: c.5946del p.(Ser1982ArgfsTer22)' } });
    assert.equal(t.gene, 'BRCA2');
  });
  test('„GEN: c.” (bez transkryptu) w opisie z kilkoma genami powinno przypisać gen', () => {
    const t = pt({ variant: { gene: 'BRCA1 / BRCA2' }, rawText: { pl: 'Analizowano geny BRCA1 i BRCA2. Wynik: BRCA2: c.5946del' } });
    assert.equal(t.gene, 'BRCA2');
  });
});

describe('inhClass — tekst OMIM → klasa', () => {
  for (const [t, k] of [['Autosomal recessive', 'AR'], ['Autosomal dominant', 'AD'], ['Semidominant', 'AD'], ['X-linked recessive', 'XLR'], ['X-linked dominant', 'XLD'], ['X-linked', 'XLR'], ['Digenic recessive', 'DIGENIC'], ['Mitochondrial', 'MITO'], ['Somatic mutation', null], ['', null]]) {
    test(`${t || '(pusty)'} → ${k}`, () => assert.equal(L.inhClass(t), k));
  }
});

describe('applyLiveData / applyInheritance — scenariusze', () => {
  test('AD: BRCA1 heterozygota, OMIM jednoznaczny AD → scenariusz AD, ryzyko 50%', () => {
    const c = applyLiveData(offline('Pacjentka, gen BRCA1 c.68_69del, heterozygota.'), small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]) }));
    assert.equal(c.scenario, 'AD');
    assert.equal(c.inheritanceClass, 'AD');
    assert.equal(c.inheritanceSource, 'omim');
    assert.match(c.inheritanceMode.pl, /^Autosomalne dominujące \(AD\) — wg OMIM #604370/);
    assert.equal(c.dashboardTelemetry.cond2.val, '50');
    assert.match(c.patientReport.hereditaryExplanation.pl, /dziedziczenie dominujące/);
    assert.equal(c.inheritanceOriginal.pl.startsWith('Autosomalne dominujące'), true, 'pierwotny model zachowany');
  });
  test('AR_CARRIER: CFTR heterozygota, choroba z ClinVar dopasowana do OMIM AR → nosicielstwo', () => {
    const c = applyLiveData(offline('Gen CFTR c.1521_1523del, heterozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', [...CF, ['277180', 'Congenital bilateral absence of vas deferens', 'Autosomal recessive']]) }));
    assert.equal(c.scenario, 'AR_CARRIER');
    assert.equal(c.carrierOnly, true);
    assert.match(c.inheritanceMode.pl, /u heterozygoty: nosicielstwo/);
    assert.match(c.patientReport.summary.pl, /Wykryto jedną zmianę w genie CFTR/);
    assert.notEqual(proband(c).phenotype, 'affected');
  });
  test('AR_AFFECTED: CFTR homozygota', () => {
    const c = applyLiveData(offline('Gen CFTR c.1521_1523del, homozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', CF) }));
    assert.equal(c.scenario, 'AR_AFFECTED');
    assert.equal(c.carrierOnly, false);
  });
  test('plakietka genu w karcie zgodna z dziedziczeniem (AR ≠ „AD”, AD = „AD”)', () => {
    // SLC26A4 is not on the offline AR list, so the offline guess is "AD" — the live OMIM AR must replace it
    const ar = applyLiveData(offline('Pacjent, gen SLC26A4 c.707T>C, homozygota.'), small('SLC26A4', 'c.707T>C', '7', ['Pendred syndrome'], { omim: omim('SLC26A4', [['274600', 'Pendred syndrome', 'Autosomal recessive']]) }));
    assert.equal(offline('Pacjent, gen SLC26A4 c.707T>C, homozygota.').dashboardTelemetry.card1.badgeUnit, 'AD', 'warunek testu: zgadywanie offline daje AD');
    assert.equal(ar.dashboardTelemetry.card1.badgeUnit, 'AR');
    const ad = applyLiveData(offline('Pacjentka, gen BRCA1 c.68_69del, heterozygota.'), small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]) }));
    assert.equal(ad.dashboardTelemetry.card1.badgeUnit, 'AD');
  });
  test('CNV_AD: delecja 22q11.2 z regionem ClinGen HI 3', () => {
    const c = applyLiveData(offline('Heterozygotyczna delecja arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1, tetralogia Fallota.'), {
      kind: 'cnv', checkedAt: '2026-12-01 10:00', assembly: 'GRCh37', cnv: { chr: '22', start: 18900000, end: 21500000, isDup: false, sizeKb: 2600 },
      genes: { GRCh37: ['TBX1', 'COMT'], GRCh38: ['TBX1'] }, clinvar: { count: 0, rows: [] },
      clingen: { genes: {}, regions: [{ id: 'ISCA-37446', name: '22q11.2 recurrent (DGS/VCFS) region (proximal, A-D) (includes TBX1)', hi: 3, ts: 1, overlap: 95 }] }
    });
    assert.equal(c.scenario, 'CNV_AD');
    assert.equal(c.inheritanceSource, 'clingen');
    assert.equal(c.variant.gene, '22q11.2 (CNV)');
    assert.match(c.cnvLabel, /^heterozygotyczna delecja chr22:18900000-21500000 \(GRCh37\) — 22q11\.2 recurrent/);
    assert.match(c.variant.genomic_grch38, /^chr22:18900000–21500000 \(GRCh37\)$/);
    assert.equal(proband(c).phenotype, 'affected');
  });
  test('CNV_AD: geny chorób AR w delecji (ClinGen HI 30) → zdanie o odsłonięciu choroby recesywnej', () => {
    const c = applyLiveData(offline('Heterozygotyczna delecja arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1, tetralogia Fallota.'), {
      kind: 'cnv', checkedAt: '2026-12-01 10:00', assembly: 'GRCh37', cnv: { chr: '22', start: 18900000, end: 21500000, isDup: false, sizeKb: 2600 },
      genes: { GRCh37: ['TBX1', 'GP1BB'], GRCh38: ['TBX1'] }, clinvar: { count: 0, rows: [] },
      clingen: { genes: { GP1BB: { dosage: { hi: 30, ts: 0 } } }, regions: [{ id: 'ISCA-37446', name: '22q11.2 recurrent (DGS/VCFS) region (proximal, A-D) (includes TBX1)', hi: 3, ts: 1, overlap: 95 }] }
    });
    assert.match(riskCardText(c) + JSON.stringify(c.q2Analysis.cards), /odsłonić chorobę recesywną[^"]*GP1BB/);
  });
  test('karta ryzyka dla rodziny dodana, gdy AI jej nie napisało (przypadek AI bez karty o ryzyku)', () => {
    const base = offline('Gen PTEN c.955_958del, heterozygota. Klasyfikacja: wariant patogenny (klasa 5).');
    base.analysisSource = 'ai';
    base.q2Analysis.cards = [{ tag: { pl: 'Analiza molekularna' }, title: { pl: 'Metoda' }, points: { pl: ['NGS'] } }];
    const c = applyLiveData(base, small('PTEN', 'c.955_958del', '10', ['Cowden syndrome'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) }));
    const rc = c.q2Analysis.cards.find((k) => /Ryzyko dla rodziny/.test(k.tag?.pl || ''));
    assert.ok(rc, 'dodana karta');
    assert.match(rc.points.pl[0], /^AD: każde dziecko nosiciela ma 50%/);
    // siblings depend on the parents' result, minors are the geneticist's decision (review panel)
    assert.match(rc.points.pl[0], /rodzeństwa zależy od wyniku rodziców/);
    assert.match(rc.points.pl[0], /mozaikowatości germinalnej/);
    assert.doesNotMatch(rc.points.pl[0], /rodzeństwo nosiciela mają 50%/);
    // AI report: the first reasoning card opens with the live database facts
    assert.match(c.q2Analysis.cards[0].points.pl[0], /^Dane z baz \(na żywo/);
    assert.equal(c.q2Analysis.cards.filter((k) => /Ryzyko dla rodziny/.test(k.tag?.pl || '')).length, 1);
    applyLiveData(c, small('PTEN', 'c.955_958del', '10', ['Cowden syndrome'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) }));
    assert.equal(c.q2Analysis.cards.filter((k) => /Ryzyko dla rodziny/.test(k.tag?.pl || '')).length, 1, 'bez duplikatu przy ponownym sprawdzeniu');
  });
  test('analiza offline: dziedziczenie z bazy nie jest już opisane jako „wywnioskowane z tekstu” (recenzja Opus)', () => {
    const c = applyLiveData(offline('Gen PTEN c.388C>T p.(Arg130Ter), heterozygota. Klasyfikacja: wariant patogenny (klasa 5).'), small('PTEN', 'c.388C>T', '10', ['Cowden syndrome'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) }));
    assert.doesNotMatch(c.q2Analysis.verdictBanner.pl, /wywnioskowany z tekstu/);
    assert.match(c.q2Analysis.verdictBanner.pl, /Model dziedziczenia \(wg (OMIM|ClinGen)\)/);
    assert.doesNotMatch(JSON.stringify(c), /50% risk for first-degree|children and siblings of a carrier|Sanger \/ MLPA \/ karyotype/);
  });
  test('analiza offline: klasyfikacja z wyniku laboratorium zamiast „Niesklasyfikowany”', () => {
    assert.equal(offline('Delecja 22q11.21. Klasyfikacja: zmiana patogenna.').variant.classification.pl, 'zmiana patogenna (wg laboratorium)');
    assert.match(offline('Gen PTEN c.955_958del.').variant.classification.pl, /^Niesklasyfikowany/);
  });
  test('CNV: gen AR z kuracji ClinGen (bez oceny dawki 30) też trafia na listę genów recesywnych', () => {
    const c = applyLiveData(offline('Heterozygotyczna delecja arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1, tetralogia Fallota.'), {
      kind: 'cnv', checkedAt: '2026-12-01 10:00', assembly: 'GRCh37', cnv: { chr: '22', start: 18900000, end: 21500000, isDup: false, sizeKb: 2600 },
      genes: { GRCh37: ['TBX1', 'CDC45'], GRCh38: ['TBX1'] }, clinvar: { count: 0, rows: [] },
      clingen: { genes: { CDC45: { validity: [{ d: 'Meier-Gorlin syndrome 7', mondo: 'MONDO:0000001', moi: 'AR', cls: 'Definitive', id: 'CGGV:test', date: '2020-01-01', panel: 'Test panel', valid: true }] } }, regions: [{ id: 'ISCA-37446', name: '22q11.2 recurrent (DGS/VCFS) region (proximal, A-D) (includes TBX1)', hi: 3, ts: 1, overlap: 95 }] }
    });
    assert.match(JSON.stringify(c.q2Analysis.cards), /odsłonić chorobę recesywną[^"]*CDC45/);
  });
  test('CNV: genom referencyjny podany w wyniku wraca do obserwacji (nie wywnioskowany)', () => {
    const base = offline('Delecja arr[GRCh38] 22q11.21(18912231_21465672)x1, heterozygota.');
    base.integrityAndProvenance = { observedFinding: { pl: 'Laboratorium opisuje: 22q11.21; położenie: arr 22q11.21(18912231_21465672)x1; zygotyczność/pochodzenie: heterozygota', en: '' } };
    const c = applyLiveData(base, { kind: 'cnv', checkedAt: '2026-12-01 10:00', assembly: 'GRCh38', assemblyInferred: false, cnv: { chr: '22', start: 18912231, end: 21465672, isDup: false, sizeKb: 2553 }, genes: { GRCh38: ['TBX1'] }, clinvar: { count: 0, rows: [] }, clingen: { genes: {}, regions: [] } });
    assert.match(c.integrityAndProvenance.observedFinding.pl, /położenie: arr 22q11\.21\(18912231_21465672\)x1 \[GRCh38, wg wyniku\]; zygotyczność/);
  });
  test('labLines (recenzja): wskazanie, materiał, metoda, klasyfikacja — bez innych linii', async () => {
    const { labLines } = await import(`${ROOT}/js/review.js`);
    const r = labLines('WYNIK\nWskazanie: dziecko 2 lata, tetralogia Fallota.\nMateriał: krew obwodowa. Metoda: mikromacierz SNP.\nWynik: arr 22q11.21x1\nKlasyfikacja: zmiana patogenna.\nUwagi: brak');
    assert.deepEqual(Object.keys(r).sort(), ['classification', 'indication', 'material', 'method']);
    assert.match(labLines('Zalecenie laboratorium: badanie segregacji.').recommendation, /segregacji/);
    assert.equal(r.material, 'Materiał: krew obwodowa.');
    assert.equal(labLines('Wynik: c.1A>G'), null);
  });
  test('labLines: etykieta sama w linii bierze wartość z następnych linii (OCR tabeli)', async () => {
    const { labLines } = await import(`${ROOT}/js/review.js`);
    const r = labLines('Wynik: p.Thr319Ter/-\ninterpretacja:\nAnaliza genu PTEN wykazała obecność mutacji\n[c.955_958del (p.Thr319Ter) w eksonie 8.\nZmiana ma charakter patogenny.\n|zapis zgodny z HGVS: NM_000314.8\nIMetoda analizy:\nsekwencjonowanie metodą Sangera\nCel badania: makrocefalia');
    assert.match(r.interpretation, /PTEN.*c\.955_958del.*charakter patogenny/);
    assert.doesNotMatch(r.interpretation, /HGVS/, 'kończy się na następnej etykiecie');
    assert.match(r.method, /Metoda analizy: sekwencjonowanie metodą Sangera/);
    assert.match(r.indication, /makrocefalia/);
  });
  test('INVALID: błędny zapis HGVS (VariantValidator) → interpretacja i badania rodziny wstrzymane', () => {
    const live = small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]), hgvsCheck: { status: 'invalid', reason: 'reference mismatch' } });
    const c = applyLiveData(offline('Gen BRCA1 c.68_69del, heterozygota.'), live);
    assert.equal(c.scenario, 'INVALID');
    assert.equal(c.hgvsInvalid, true);
    assert.equal(c.integrityAndProvenance.inferredInterpretation.pl, 'Interpretacja wstrzymana — zapis wariantu wymaga potwierdzenia.');
    assert.match(c.integrityAndProvenance.uncertaintyNote.pl, /nie zgadza się z sekwencją referencyjną/);
    for (const m of c.pedigreeMembers.filter((m) => /^II-[12]$/.test(m.id))) assert.match(m.testMethod.pl, /^Wstrzymane/);
  });
  test('INVALID: kafelki ryzyka nie powinny pokazywać 50%, skoro interpretacja jest wstrzymana', () => {
    const live = small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]), hgvsCheck: { status: 'invalid', reason: 'reference mismatch' } });
    const c = applyLiveData(offline('Gen BRCA1 c.68_69del, heterozygota.'), live);
    assert.equal(c.dashboardTelemetry.cond2.val, '—');
  });
  test('XLR: DMD hemizygota na chrX', () => {
    const c = applyLiveData(offline('Pacjent, gen DMD c.31+1G>A, hemizygota.'), small('DMD', 'c.31+1G>A', 'X', ['Duchenne muscular dystrophy'], { omim: omim('DMD', [['310200', 'Duchenne muscular dystrophy', 'X-linked recessive'], ['300376', 'Becker muscular dystrophy', 'X-linked recessive']]) }));
    assert.equal(c.inheritanceClass, 'XLR');
    assert.equal(c.scenario, 'XLR');
    assert.deepEqual(c.dashboardTelemetry.cond2.unit, { pl: '% synów', en: '% of sons' });
  });
  test('OMIM mieszany (AR + AD) bez dopasowania z ClinVar → „Nieustalone”, bez liczb ryzyka', () => {
    const c = applyLiveData(offline('Gen GJB2 c.35del, heterozygota.'), small('GJB2', 'c.35del', '13', null, { omim: omim('GJB2', [['220290', 'Deafness, autosomal recessive 1A', 'Autosomal recessive'], ['601544', 'Deafness, autosomal dominant 3A', 'Autosomal dominant']]) }));
    assert.equal(c.inheritanceClass, null);
    assert.equal(c.inheritanceSource, 'omim-mixed');
    assert.match(c.inheritanceMode.pl, /^Nieustalone/);
    assert.match(c.inheritanceMode.pl, /Heterozygota: dla chorób AR — nosicielstwo/);
    assert.equal(c.dashboardTelemetry.cond2.val, '—');
  });
  test('AI wskazało XLR dla genu autosomalnego → konflikt zgłoszony', () => {
    const c = offline('Gen BRCA1 c.68_69del');
    c.analysisSource = 'ai';
    c.inheritanceMode = { pl: 'Sprzężone z X recesywne', en: 'X-linked recessive' };
    applyLiveData(c, small('BRCA1', 'c.68_69del', '17', null, { omim: [] }));
    assert.deepEqual(c.inheritanceConflict, { ai: 'XLR', omim: 'chromosom 17' });
  });
  test('ClinGen ma pierwszeństwo przed OMIM (BRCA2: AD + AR Fanconi, heterozygota → AD)', () => {
    const live = small('BRCA2', 'c.5946del', '13', ['Hereditary breast ovarian cancer syndrome'], {
      omim: omim('BRCA2', [['612555', 'Breast-ovarian cancer, familial, 2', 'Autosomal dominant'], ['605724', 'Fanconi anemia, complementation group D1', 'Autosomal recessive']]),
      clingen: { genes: { BRCA2: { validity: [{ valid: true, moi: 'AD', d: 'hereditary breast ovarian cancer syndrome', cls: 'Definitive', id: 'X' }, { valid: true, moi: 'AR', d: 'Fanconi anemia complementation group D1', cls: 'Definitive', id: 'Y' }] } }, regions: [] }
    });
    const c = applyLiveData(offline('Gen BRCA2 c.5946del, heterozygota.'), live);
    assert.equal(c.inheritanceSource, 'clingen');
    assert.equal(c.inheritanceClass, 'AD');
    assert.equal(c.scenario, 'AD');
    assert.match(c.patientReport.hereditaryExplanation.pl, /Fanconi/);
  });

  test('AR heterozygota przy JEDNOZNACZNYM OMIM AR powinna dać AR_CARRIER (nie raport jak dla chorego)', () => {
    const c = applyLiveData(offline('Gen PAH c.1222C>T, heterozygota. Osoba zdrowa, badanie nosicielstwa.'), small('PAH', 'c.1222C>T', '12', ['Phenylketonuria'], { omim: omim('PAH', [['261600', 'Phenylketonuria', 'Autosomal recessive']]) }));
    assert.equal(c.scenario, 'AR_CARRIER');
    assert.doesNotMatch(riskCardText(c), /rodzice osoby chorej/);
    assert.notEqual(proband(c).phenotype, 'affected');
  });
});

describe('złożona heterozygota (dwa warianty w jednym genie)', () => {
  test('w trans → AR_AFFECTED, faza w tytule i źródłach', () => {
    const c = applyLiveData(offline('CFTR c.1521_1523del oraz c.350G>A w trans (złożona heterozygota).'), cfCompound());
    assert.deepEqual(c.compoundHet, { gene: 'CFTR', variants: ['c.1521_1523del', 'c.350G>A'], phase: 'trans' });
    assert.equal(c.scenario, 'AR_AFFECTED');
    assert.match(c.inheritanceMode.pl, /dwa warianty w CFTR \(w trans\)/);
    assert.match(c.title.pl, /c\.1521_1523del \+ CFTR c\.350G>A \(w trans\)/);
    assert.ok(c.integrityAndProvenance.sources.some((s) => s.db === 'Układ wariantów' && /w trans/.test(s.status)));
  });
  test('faza nieznana → AR_AFFECTED z adnotacją „faza nieznana” i zaleceniem badania rodziców', () => {
    const c = applyLiveData(offline('CFTR c.1521_1523del oraz c.350G>A.'), cfCompound());
    assert.equal(c.compoundHet.phase, 'unknown');
    assert.equal(c.scenario, 'AR_AFFECTED');
    assert.match(c.integrityAndProvenance.uncertaintyNote.pl, /faza nieznana \(cis czy trans\?\)/);
  });
  test('w cis → NIE jest AR_AFFECTED', () => {
    const c = applyLiveData(offline('CFTR c.1521_1523del oraz c.350G>A, oba warianty w cis.'), cfCompound());
    assert.equal(c.compoundHet.phase, 'cis');
    assert.notEqual(c.scenario, 'AR_AFFECTED');
  });
  test('„na tym samym allelu (wykluczono układ trans)” to faza cis', () => {
    const c = applyLiveData(offline('CFTR c.1521_1523del oraz c.350G>A na tym samym allelu (wykluczono układ trans).'), cfCompound());
    assert.equal(c.compoundHet.phase, 'cis');
  });
});

describe('brak danych z baz — nic nie jest zmyślane', () => {
  test('kind "none": ClinVar/gnomAD „nie sprawdzono”, model dziedziczenia oznaczony jako zgadnięty, bez liczb ryzyka', () => {
    const c = applyLiveData(offline('Wynik opisowy bez nazwy genu.'), { kind: 'none', checkedAt: '2026-12-01 10:00', note: '' });
    assert.match(c.scienceAnalysis.clinvar.significance, /^nie sprawdzono/);
    assert.equal(c.inheritanceSource, 'inferred');
    assert.match(c.inheritanceMode.pl, /wywnioskowane z opisu, niepotwierdzone$/);
    assert.equal(c.dashboardTelemetry.cond2.val, '—');
    assert.equal(c.badge.pl, 'Dziedziczenie niepotwierdzone');
  });
  test('kind "none" z CNV bez koordynat → prośba o koordynaty', () => {
    const c = applyLiveData(offline('Delecja eksonów 3-5 genu PMS2.'), { kind: 'none', checkedAt: 'x', cnvWithoutCoords: true });
    assert.match(c.integrityAndProvenance.uncertaintyNote.pl, /bez pozycji genomowych/);
  });
  test('kind "error" → „błąd połączenia”, źródło „do weryfikacji”', () => {
    const c = applyLiveData(offline('Gen BRCA1 c.68_69del.'), { kind: 'error', checkedAt: 'x', error: 'HTTP 500' });
    assert.match(c.scienceAnalysis.clinvar.significance, /błąd połączenia/);
    assert.ok(c.integrityAndProvenance.sources.some((s) => /Błąd połączenia \(HTTP 500\)/.test(s.status)));
  });
  test('liveLookup przy całkowitym braku sieci nie rzuca i NIE woła workera AI ani /review', async () => {
    const before = fetchLog.length;
    const r = await liveLookup(offline('Gen BRCA1 c.68_69del heterozygota'));
    assert.ok(['small', 'error', 'none'].includes(r.kind));
    const urls = fetchLog.slice(before);
    assert.ok(urls.length > 0, 'zapytania były próbowane (i zablokowane przez strażnika)');
    for (const u of urls) {
      assert.doesNotMatch(u, /gencode-ai/);
      assert.doesNotMatch(u, /\/review/);
    }
    const c = applyLiveData(offline('Gen BRCA1 c.68_69del heterozygota'), r);
    assert.doesNotMatch(c.scienceAnalysis.clinvar.significance, /Pathogenic|Benign/);
  });
});

const { toEn } = await import(`${ROOT}/js/report-en.js`);
describe('wersja EN raportu — bez polskich tekstów', () => {
  const POLISH = /[ąćęłńśźżĄĆĘŁŃŚŹŻ]|\b(nie|jest|oraz|wynik|badanie|rodzic\w*|ryzyko|krok|lekarz\w*|nosiciel\w*)\b/i;
  const enTexts = (c) => {
    const pr = c.patientReport || {};
    const fam = (c.pedigreeMembers || []).flatMap((m) => [m.testMethod?.en, m.riskByScenario?.pending?.riskEn ?? toEn(m.riskByScenario?.pending?.risk || '')]);
    const risk = (c.q2Analysis?.cards || []).flatMap((k) => k.points?.en || []);
    return [pr.summary?.en, pr.hereditaryExplanation?.en, ...(pr.simpleSteps?.en || []), c.q2Analysis?.verdictBanner?.en, toEn(c.integrityAndProvenance?.uncertaintyNote?.en || ''),
      ...fam, ...risk, ...(c.integrityAndProvenance?.sources || []).map((s) => toEn(s.status)), toEn(c.scienceAnalysis?.clinvar?.significance || '')].filter(Boolean);
  };
  const check = (c) => { const bad = enTexts(c).filter((t) => POLISH.test(t)); assert.deepEqual(bad, [], `polskie teksty w EN:\n${bad.join('\n')}`); };
  test('AD (BRCA1)', () => check(applyLiveData(offline('Pacjentka, gen BRCA1 c.68_69del, heterozygota.'), small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]) }))));
  test('AR nosiciel (CFTR heterozygota)', () => check(applyLiveData(offline('Gen CFTR c.1521_1523del, heterozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', [...CF, ['277180', 'Congenital bilateral absence of vas deferens', 'Autosomal recessive']]) }))));
  test('AR chory (CFTR homozygota)', () => check(applyLiveData(offline('Gen CFTR c.1521_1523del, homozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', CF) }))));
  test('złożona heterozygota w trans', () => check(applyLiveData(offline('CFTR c.1521_1523del oraz c.350G>A w trans.'), cfCompound())));
  test('CNV z regionem ClinGen', () => check(applyLiveData(offline('Heterozygotyczna delecja arr[GRCh37] 22q11.21(18,900,000-21,500,000)x1, tetralogia Fallota.'), {
    kind: 'cnv', checkedAt: '2026-12-01 10:00', assembly: 'GRCh37', cnv: { chr: '22', start: 18900000, end: 21500000, isDup: false, sizeKb: 2600 },
    genes: { GRCh37: ['TBX1', 'COMT'], GRCh38: ['TBX1'] }, clinvar: { count: 3, rows: [{ accession: 'VCV1', classification: 'Pathogenic', overlap: 0.9 }, { accession: 'VCV2', classification: 'Benign', overlap: 0.5 }] },
    clingen: { genes: {}, regions: [{ id: 'ISCA-37446', name: '22q11.2 recurrent (DGS/VCFS) region', hi: 3, ts: 1, overlap: 95 }] }
  })));
});

describe('kody w karcie pacjenta od AI', () => {
  test('ORPHA → „do weryfikacji”; OMIM zostaje tylko, gdy jest w danych OMIM', () => {
    const c = offline('Gen BRCA1 c.68_69del, heterozygota.');
    c.patientCard = { sections: [{ key: 'dx', title: { pl: 'Rozpoznanie', en: '' }, items: [{ label: { pl: 'Kody klasyfikacyjne', en: 'Codes' }, text: { pl: 'OMIM: #604370; OMIM #999999; ORPHA: 145; ICD-10: C50', en: 'OMIM #604370; ORPHA 145' } }] }] };
    const r = applyLiveData(c, small('BRCA1', 'c.68_69del', '17', ['Hereditary breast ovarian cancer syndrome'], { omim: omim('BRCA1', [['604370', 'Breast-ovarian cancer, familial, susceptibility to, 1', 'Autosomal dominant']]) }));
    const t = r.patientCard.sections[0].items[0].text;
    assert.match(t.pl, /OMIM #604370/);
    assert.doesNotMatch(t.pl, /999999|145/);
    assert.match(t.pl, /ORPHA: do weryfikacji przez lekarza/);
    assert.match(t.pl, /ICD-10: C50/);
    assert.match(t.en, /ORPHA: to be verified by the physician/);
  });
});

const P = await loadPrivate('live-lookup.js', ['indelSpan', 'sameIndel', 'spdiToVcf', 'spdiPlainMatch']);
describe('ClinVar: ten sam wariant w innym zapisie (dopasowanie po pozycji genomowej)', () => {
  // RERE c.4313_4318del — ClinVar: NM_001042681.2(RERE):c.4307TCCACC[1], VCV002580782 (dane z ClinVar, 2026-12)
  const rec = { title: 'NM_001042681.2(RERE):c.4307TCCACC[1] (p.1436LH[1])', variation_set: [{ variant_type: 'Microsatellite', canonical_spdi: 'NC_000001.11:8358216:GGTGGAGGTGGAGGTGG:GGTGGAGGTGG', variation_loc: [{ assembly_name: 'GRCh38', chr: '1', start: '8358217', stop: '8358222' }] }] };
  const span = P.indelSpan('1-8358216-TGGTGGA-T');
  test('zakres delecji z VCF', () => assert.deepEqual({ ...span, seq: undefined }, { chr: '1', kind: 'del', start: 8358217, end: 8358222, len: 6, seq: undefined }));
  test('rekord w notacji powtórzeń przechodzi wstępny filtr (typ, długość, miejsce)', () => assert.equal(P.sameIndel(rec, span), true));
  test('SPDI z kontekstem → VCF do normalizacji', () => assert.equal(P.spdiToVcf(rec.variation_set[0].canonical_spdi), '1-8358217-GGTGGAGGTGGAGGTGG-GGTGGAGGTGG'));
  test('inna długość delecji w tym samym miejscu nie przechodzi', () => assert.equal(P.sameIndel({ ...rec, title: 'NM_001042681.2(RERE):c.4307_4309del', variation_set: [{ ...rec.variation_set[0], variant_type: 'Deletion', variation_loc: [{ assembly_name: 'GRCh38', chr: '1', start: '8358217', stop: '8358219' }] }] }, span), false));
  test('prosta delecja SPDI bez kontekstu porównywana wprost', () => {
    assert.equal(P.spdiPlainMatch('NC_000017.11:43057062:G:', '17-43057070-AG-A'), false); // inne miejsce
    assert.equal(P.spdiPlainMatch('NC_000017.11:43057062:G:', '17-43057062-TG-T'), true);
  });
});

describe('uwagi recenzentów (PTEN): dziedziczenie, rodzice, probant, rodzeństwo i dzieci', () => {
  const ptenLive = () => small('PTEN', 'c.955_958del', '10', ['Cowden syndrome 1'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) });
  test('AD: rodzice nie „50% / Etap 2”, tylko „jedno z rodziców może być nosicielem (lub de novo)”', () => {
    const c = applyLiveData(offline('Gen PTEN c.955_958del, heterozygota. Interpretacja: wariant patogenny, choroba Cowdena.'), ptenLive());
    for (const m of c.pedigreeMembers.filter((x) => /^II-[12]$/.test(x.id))) assert.match(m.riskByScenario.pending.risk, /Jedno z rodziców/);
  });
  test('probant bez opisu objawów nie jest oznaczony jako chory (nazwa choroby w interpretacji to nie objawy)', () => {
    const c = applyLiveData(offline('Gen PTEN c.955_958del, heterozygota. Interpretacja: wariant patogenny związany z chorobą Cowdena.'), ptenLive());
    assert.notEqual(c.pedigreeMembers.find((m) => m.proband).phenotype, 'affected');
    const c2 = applyLiveData(offline('Wskazanie: rak piersi w wieku 38 lat. Gen PTEN c.955_958del, heterozygota.'), ptenLive());
    assert.equal(c2.pedigreeMembers.find((m) => m.proband).phenotype, 'affected');
  });
  test('rodzeństwo i dzieci probanta w planie rodziny, z ryzykiem dla AD', () => {
    const c = applyLiveData(offline('Gen PTEN c.955_958del, heterozygota.'), ptenLive());
    const sib = c.pedigreeMembers.find((m) => m.role === 'sibs');
    const kid = c.pedigreeMembers.find((m) => m.role === 'children');
    assert.match(sib.riskByScenario.pending.risk, /Zależy od wyniku rodziców/);
    assert.match(kid.riskByScenario.pending.risk, /^50%/);
  });
  test('przypadek AI: narracja AI zostaje, ale wyjaśnienie dziedziczenia i plan rodziny pochodzą z reguł', () => {
    const c = offline('Gen PTEN c.955_958del, heterozygota.');
    c.analysisSource = 'ai';
    c.patientReport.summary = { pl: 'Tekst AI dla pacjenta.', en: '' };
    c.patientReport.hereditaryExplanation = { pl: 'Każda z bliskich osób (dzieci, rodzeństwo, rodzice) ma 50% szans.', en: '' };
    const r = applyLiveData(c, ptenLive());
    assert.equal(r.patientReport.summary.pl, 'Tekst AI dla pacjenta.');
    assert.doesNotMatch(r.patientReport.hereditaryExplanation.pl, /rodzice\) ma 50%/);
    assert.match(r.patientReport.hereditaryExplanation.pl, /dominujące/);
    assert.ok(r.pedigreeMembers.some((m) => m.role === 'children'));
  });
});

describe('VUS, rozbieżność z ClinVar, osoba zdrowa', () => {
  const MYH7 = [['192600', 'Cardiomyopathy, familial hypertrophic, 1', 'Autosomal dominant']];
  const vusText = 'Wskazanie: kardiomiopatia przerostowa u osoby badanej. Gen MYH7 c.2389G>A p.(Ala797Thr), heterozygota.\nKlasyfikacja (ACMG): wariant o niepewnym znaczeniu klinicznym (VUS, klasa 3).';
  test('klasa wg tekstu: VUS / P / B / sprzeczne', () => {
    const { classTier } = L;
    assert.equal(classTier('wariant o niepewnym znaczeniu klinicznym (VUS, klasa 3)'), 'VUS');
    assert.equal(classTier('wariant prawdopodobnie chorobotwórczy (klasa 4)'), 'P');
    assert.equal(classTier('Likely benign'), 'B');
    assert.equal(classTier('Conflicting classifications of pathogenicity'), 'CONFLICT');
    assert.equal(classTier('Niesklasyfikowany — analiza offline'), '');
  });
  test('VUS (AD): scenariusz VUS, bez 50% dla krewnych, bez badań predykcyjnych dzieci', () => {
    const c = applyLiveData(offline(vusText), small('MYH7', 'c.2389G>A', '14', null, { omim: omim('MYH7', MYH7) }));
    assert.equal(c.scenario, 'VUS');
    const kids = c.pedigreeMembers.find((m) => m.role === 'children');
    assert.match(kids.riskByScenario.pending.risk, /Nie dotyczy/);
    assert.match(kids.testMethod.pl, /bez badań predykcyjnych/i);
    assert.match(kids.testMethod.pl, /niezależnie od wyniku genetycznego/, 'chory probant: przesiew kliniczny krewnych');
    assert.match(c.patientReport.simpleSteps.pl.join(' '), /Ponieważ masz objawy choroby/);
    assert.doesNotMatch(c.patientReport.hereditaryExplanation.pl, /każde dziecko osoby ze zmianą ma 1 na 2/);
    assert.equal(c.dashboardTelemetry.cond2.val, '—');
  });
  test('laboratorium VUS, ClinVar P/LP ★★ → rozbieżność w wniosku i w tekście dla pacjenta (bez duplikatu przy ponownym sprawdzeniu)', () => {
    const live = () => {
      const l = small('MYH7', 'c.2389G>A', '14', ['Myosin storage myopathy'], { omim: omim('MYH7', MYH7) });
      l.clinvar.classification = 'Pathogenic/Likely pathogenic';
      return l;
    };
    const c = applyLiveData(offline(vusText), live());
    assert.match(c.q2Analysis.verdictBanner.pl, /Rozbieżność klasyfikacji: laboratorium — o niepewnym znaczeniu \(VUS\); ClinVar — Pathogenic\/Likely pathogenic \(★★; dotyczy: Myosin storage myopathy\)\. Sprawdź, czy ocena ClinVar odnosi się do fenotypu pacjenta/);
    assert.match(c.patientReport.summary.pl, /ClinVar jest ona opisana jako patogenny/);
    assert.match(c.patientReport.simpleSteps.pl.join(' '), /już teraz poprosić laboratorium o ponowną ocenę/);
    applyLiveData(c, live());
    assert.equal((c.q2Analysis.verdictBanner.pl.match(/Rozbieżność klasyfikacji/g) || []).length, 1);
    assert.equal((c.patientReport.summary.pl.match(/Uwaga: laboratorium oceniło/g) || []).length, 1);
  });
  test('ta sama klasa w laboratorium i ClinVar → brak noty o rozbieżności', () => {
    const c = applyLiveData(offline('Gen PTEN c.955_958del, heterozygota. Klasyfikacja: wariant patogenny (klasa 5).'), small('PTEN', 'c.955_958del', '10', ['Cowden syndrome'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) }));
    assert.doesNotMatch(c.q2Analysis?.verdictBanner?.pl || '', /Rozbieżność/);
    assert.equal(c.classificationDiscordance, undefined);
  });
  test('wywiad „nagły zgon ojca w wieku 45 lat” → ojciec zmarły, bez zwykłego badania', () => {
    const c = applyLiveData(offline(vusText.replace('u osoby badanej.', 'u osoby badanej, w rodzinie nagły zgon ojca w wieku 45 lat.')), small('MYH7', 'c.2389G>A', '14', null, { omim: omim('MYH7', MYH7) }));
    const dad = c.pedigreeMembers.find((m) => m.sex === 'M' && !m.proband && /^II-/.test(m.id)) || c.pedigreeMembers.find((m) => /ojciec/i.test(m.name?.pl || ''));
    assert.ok(dad, 'jest ojciec w rodowodzie');
    assert.equal(dad.deceased, true);
    assert.match(dad.condition.pl, /Zmarły — nagły zgon w wieku 45 lat/);
    assert.match(dad.testMethod.pl, /zachowany materiał/);
  });
  test('nosiciel „zdrowy, bez objawów” z mukowiscydozą u kuzyna → probant bez objawów (nie „unknown”)', () => {
    const c = applyLiveData(offline('Badanie nosicielstwa; osoba badana zdrowa, bez objawów; w rodzinie partnera mukowiscydoza u kuzyna. CFTR c.1521_1523del, heterozygota.'), small('CFTR', 'c.1521_1523del', '7', ['Cystic fibrosis'], { omim: omim('CFTR', [['219700', 'Cystic fibrosis', 'Autosomal recessive']]) }));
    assert.equal(c.scenario, 'AR_CARRIER');
    assert.equal(proband(c).phenotype, 'unaffected');
  });
});

describe('karta pacjenta z reguł (gdy AI jej nie napisało)', () => {
  const PT = () => small('PTEN', 'c.955_958del', '10', ['Cowden syndrome'], { omim: omim('PTEN', [['158350', 'Cowden syndrome 1', 'Autosomal dominant']]) });
  test('analiza offline → karta z 6 sekcjami (dx, about, prog, risk, rec, support), choroba i kody z OMIM', () => {
    const c = applyLiveData(offline('Gen PTEN c.955_958del, heterozygota. Klasyfikacja: wariant patogenny (klasa 5).'), PT());
    assert.equal(c.patientCard.byRules, true);
    assert.deepEqual(c.patientCard.sections.map((s) => s.key), ['dx', 'about', 'prog', 'risk', 'rec', 'support']);
    const dx = c.patientCard.sections[0].items;
    assert.match(dx[0].text.pl, /Cowden syndrome 1/);
    assert.match(dx[1].text.pl, /^PTEN c\.955_958del/);
    assert.match(dx[2].text.pl, /OMIM #158350/);
    const c2 = applyLiveData(offline('Gen PTEN c.955_958del.'), PT());
    assert.doesNotMatch(c2.patientCard.sections[0].items[1].text.pl, /nieustal/, 'bez „(nieustalona)” w genotypie');
    // older saved case without a sheet: rebuilt from the stored database check when it is opened
    delete c2.patientCard;
    L.ensurePatientCard(c2, c2.live);
    assert.equal(c2.patientCard?.sections?.length, 6);
    assert.match(c.patientCard.sections[3].items[1].text.pl, /50%/);
    assert.match(c.patientCard.footer.pl, /bez AI/);
  });
  test('karta napisana przez AI nie jest zastępowana', () => {
    const base = offline('Gen PTEN c.955_958del, heterozygota.');
    base.patientCard = { title: { pl: 'Karta AI' }, sections: [{ key: 'dx', items: [] }] };
    const c = applyLiveData(base, PT());
    assert.equal(c.patientCard.title.pl, 'Karta AI');
    assert.equal(c.patientCard.byRules, undefined);
  });
  test('VUS → karta bez nazwy choroby jako rozpoznania i bez badań krewnych', () => {
    const c = applyLiveData(offline('Gen MYH7 c.2389G>A, heterozygota.\nKlasyfikacja: wariant o niepewnym znaczeniu (VUS, klasa 3).'), small('MYH7', 'c.2389G>A', '14', null, { omim: omim('MYH7', [['192600', 'Cardiomyopathy, familial hypertrophic, 1', 'Autosomal dominant']]) }));
    assert.match(c.patientCard.sections[0].items[0].text.pl, /^Nie ustalono — wariant o niepewnym znaczeniu/);
    assert.match(c.patientCard.sections[3].items[3].text.pl, /Nie wykonuje się badań krewnych/);
  });
});
