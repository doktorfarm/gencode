/**
 * GenCode® — "Zalecenia poradni — dalsze postępowanie" (clinician view).
 * General follow-up steps for the scenario the app's rules decided (AD / AR / XLR / CNV / VUS / carrier), each tied to the
 * guideline it rests on. Disease-specific surveillance is NOT invented here: the clinician is pointed to GeneReviews and to
 * the guidelines found live in PubMed (publications panel). Nothing here is sent anywhere.
 */
import { labLines } from './review.js?v=202612031550';

/** Guidelines the steps rest on (PMIDs checked in PubMed). */
export const GUIDELINES = {
  acmg2015: { pmid: '25741868', short: 'ACMG/AMP 2015', cite: 'Richards S i wsp. Genet Med 2015;17:405–424 — standardy interpretacji wariantów sekwencji' },
  eshg2009: { pmid: '19277059', short: 'ESHG 2009', cite: 'European Society of Human Genetics. Eur J Hum Genet 2009 — badania genetyczne u bezobjawowych małoletnich' },
  ashg2015: { pmid: '26140447', short: 'ASHG 2015', cite: 'Botkin JR i wsp. Am J Hum Genet 2015;97:6–21 — badania genetyczne u dzieci i młodzieży' },
  acmg2019: { pmid: '31015575', short: 'ACMG 2019', cite: 'Deignan JL i wsp. Genet Med 2019;21:1267–1270 — ponowna ocena i reanaliza wyników badań genomowych' },
  cnv2020: { pmid: '31690835', short: 'ACMG/ClinGen 2020', cite: 'Riggs ER i wsp. Genet Med 2020;22:245–257 — interpretacja i raportowanie konstytucyjnych CNV' }
};

const pl = (x) => (x && typeof x === 'object' ? x.pl || x.en || '' : String(x || ''));

/** Gene symbol and disease name for the case (used by the plan and by the PubMed search). */
export function caseTopic(c) {
  const v = c?.variant || {};
  const sci = c?.scienceAnalysis || {};
  const gene = /^[A-Z][A-Z0-9-]{1,11}$/.test(String(v.gene || '').trim()) && c?.live?.kind !== 'cnv' ? String(v.gene).trim() : '';
  const clean = (t) => String(t || '').split(/[;,(]/)[0].replace(/["\[\]{}]/g, '').replace(/\s+\d+[A-Z]?$/, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cgv = Object.values(sci.clingen?.genes || {}).flatMap((e) => e.validity || []).find((x) => x && x.valid !== false && x.d);
  const omim = (sci.omim || []).flatMap((r) => r.phenotypes || []).find((p) => p && p.name);
  const region = (sci.clingen?.regions || []).find((r) => [2, 3].includes(r.hi) && r.name);
  const dx = pl((c?.patientCard?.sections || []).find((s) => s.key === 'dx')?.items?.[0]?.text);
  const fromCard = /^(Nie ustalono|Do ustalenia|Not established|To be established)/.test(dx) ? '' : dx.replace(/\s+—\s+nosicielstwo$/, '');
  const disease = clean(cgv?.d || omim?.name || region?.name || fromCard);
  return { gene, disease };
}

/**
 * Follow-up steps for the clinic. Returns { scenario, items: [{ pl, en, basis: [keys] }], labRecommendation }.
 * `basis` names GUIDELINES keys; 'genereviews' / 'pubmed' point to the live publications panel.
 */
export function clinicPlan(c) {
  const sc = c?.scenario || 'UNKNOWN';
  const { disease } = caseTopic(c);
  const proband = (c?.pedigreeMembers || []).find((m) => m.proband) || {};
  const affected = proband.phenotype === 'affected';
  const dz = disease ? ` (${disease})` : '';
  const items = [];
  const add = (p, e, basis = []) => items.push({ pl: p, en: e, basis });

  add('Wizyta w poradni genetycznej: omówienie wyniku, badanie kliniczne i rodowód (co najmniej 3 pokolenia); potwierdzenie, że badano materiał konstytucyjny (germinalny).',
    'Genetic clinic visit: discuss the result, clinical examination and a pedigree (at least 3 generations); confirm the test was on constitutional (germline) material.');

  if (sc === 'VUS') {
    add('Wariant o niepewnym znaczeniu (VUS) nie jest podstawą decyzji klinicznych ani badań predykcyjnych u krewnych — postępowanie wg fenotypu i wywiadu rodzinnego.',
      'A variant of uncertain significance (VUS) is not used for clinical decisions or predictive testing of relatives — manage by phenotype and family history.', ['acmg2015']);
    add('Badanie segregacji wariantu u krewnych z objawami, jeśli może pomóc w reklasyfikacji (decyzja lekarza genetyka).',
      'Segregation testing in affected relatives when it may help reclassify the variant (clinical geneticist’s decision).', ['acmg2015']);
    if (affected) add('Objawy u probanta: rozważyć poszerzenie diagnostyki (panel genów, eksom/genom) i opiekę specjalistyczną zgodną z obrazem klinicznym; krewni I stopnia — ocena kliniczna niezależnie od wariantu.',
      'Symptomatic proband: consider broader testing (gene panel, exome/genome) and specialist care for the clinical picture; first-degree relatives — clinical assessment regardless of the variant.');
    add('Ponowna interpretacja wariantu okresowo lub przy nowych danych klinicznych/rodzinnych; poinformować pacjenta o możliwej reklasyfikacji i ustalić sposób ponownego kontaktu.',
      'Re-interpret the variant periodically or when new clinical/family data arise; tell the patient it may be reclassified and agree how to recontact.', ['acmg2019']);
  } else if (sc === 'AR_CARRIER') {
    add('Nosicielstwo choroby recesywnej zwykle nie ma konsekwencji zdrowotnych dla nosiciela — sprawdzić w GeneReviews, czy dla tego genu opisano ryzyko u nosicieli.',
      'Carrying a recessive condition usually has no health consequences for the carrier — check GeneReviews for any carrier risk described for this gene.', ['genereviews']);
    add('Planowanie rodziny: badanie nosicielstwa u partnera/partnerki; gdy oboje są nosicielami — 25% ryzyka choroby u każdego dziecka; omówić diagnostykę prenatalną i PGT.',
      'Family planning: carrier testing of the partner; if both are carriers — 25% risk for each child; discuss prenatal diagnosis and PGT.');
    add('Dorosłe rodzeństwo: badanie nosicielstwa opcjonalnie (50% szans na nosicielstwo). Nosicielstwa u małoletnich nie bada się — odroczyć do pełnoletności.',
      'Adult siblings: optional carrier testing (50% chance). Do not test minors for carrier status — defer to adulthood.', ['eshg2009', 'ashg2015']);
  } else if (sc === 'CNV_AD') {
    add('Badanie rodziców (FISH, MLPA, qPCR lub mikromacierz) — ustalenie, czy CNV jest de novo czy dziedziczona; uwzględnić zmienną ekspresję i niepełną penetrację.',
      'Test the parents (FISH, MLPA, qPCR or microarray) — de novo or inherited; allow for variable expression and incomplete penetrance.', ['cnv2020']);
    add(`Ocena specjalistyczna (rozwój, neurologia, kardiologia itp.) zależnie od genów w regionie i fenotypu${dz}; nadzór wg GeneReviews i wytycznych dla tego zespołu.`,
      `Specialist assessment (development, neurology, cardiology etc.) according to the genes in the region and the phenotype${dz}; surveillance per GeneReviews and syndrome guidelines.`, ['genereviews', 'pubmed']);
    add('Delecja obejmująca geny recesywne: przy zgodnym fenotypie rozważyć badanie drugiego allelu (ujawnienie choroby AR).',
      'A deletion spanning recessive genes: with a matching phenotype consider testing the other allele (unmasking of an AR disorder).', ['cnv2020']);
    add('Poradnictwo prokreacyjne: 50% ryzyka przekazania CNV każdemu dziecku nosiciela; omówić diagnostykę prenatalną i PGT.',
      'Reproductive counselling: 50% risk of passing the CNV to each child of a carrier; discuss prenatal diagnosis and PGT.');
  } else if (sc === 'AD' || sc === 'AR_AFFECTED' || sc === 'XLR') {
    add(`Skierowanie do specjalisty lub ośrodka eksperckiego (sieć ERN) właściwego dla choroby${dz}; nadzór i leczenie wg wytycznych dla tej choroby — zob. GeneReviews i wytyczne w panelu „Publikacje”.`,
      `Referral to a specialist or expert centre (ERN) for the condition${dz}; surveillance and treatment per its guidelines — see GeneReviews and guidelines in the “Publications” panel.`, ['genereviews', 'pubmed']);
    if (sc === 'AD') {
      add('Badanie rodziców (celowane) — ustalenie pochodzenia wariantu; od tego zależy ryzyko dla rodzeństwa.',
        'Targeted testing of the parents — origin of the variant; the siblings’ risk depends on it.');
      add('Badania kaskadowe: poprosić probanta o poinformowanie krewnych I stopnia (można przekazać list do rodziny); dorośli krewni — badanie celowane po poradnictwie.',
        'Cascade testing: ask the proband to inform first-degree relatives (a family letter helps); adult relatives — targeted testing after counselling.');
      add('Małoletni: badanie predykcyjne, gdy choroba może ujawnić się w dzieciństwie, a wynik zmienia postępowanie (nadzór, profilaktyka); w innym razie odroczyć do pełnoletności.',
        'Minors: predictive testing when the condition can start in childhood and the result changes care (surveillance, prevention); otherwise defer to adulthood.', ['eshg2009', 'ashg2015']);
      add('Poradnictwo prokreacyjne: 50% ryzyka dla każdego dziecka nosiciela; omówić diagnostykę prenatalną i PGT.',
        'Reproductive counselling: 50% risk for each child of a carrier; discuss prenatal diagnosis and PGT.');
    } else if (sc === 'AR_AFFECTED') {
      add('Rodzice: potwierdzenie nosicielstwa (i układu trans przy dwóch wariantach).',
        'Parents: confirm carrier status (and the trans phase when there are two variants).');
      add('Rodzeństwo: badanie celowane, w pierwszej kolejności rodzeństwo z objawami; nosicielstwa u małoletnich nie bada się.',
        'Siblings: targeted testing, symptomatic siblings first; minors are not tested for carrier status.', ['eshg2009', 'ashg2015']);
      add('Poradnictwo prokreacyjne dla rodziców: 25% ryzyka choroby u każdego kolejnego dziecka; diagnostyka prenatalna i PGT.',
        'Reproductive counselling for the parents: 25% risk for each further child; prenatal diagnosis and PGT.');
    } else {
      add('Matka probanta: badanie nosicielstwa; dorosłe krewne ze strony matki — badanie nosicielstwa po poradnictwie (u małoletnich odroczyć, chyba że wynik zmienia opiekę).',
        'The proband’s mother: carrier testing; adult maternal female relatives — carrier testing after counselling (defer in minors unless it changes care).', ['eshg2009', 'ashg2015']);
      add('Poradnictwo prokreacyjne: nosicielka — 50% ryzyka choroby u synów i 50% nosicielstwa u córek.',
        'Reproductive counselling: a carrier woman — 50% risk for sons, 50% carrier risk for daughters.');
    }
  } else {
    add('Ustalić sposób dziedziczenia i znaczenie kliniczne wyniku (konsultacja z laboratorium); do tego czasu nie podejmować decyzji predykcyjnych u krewnych.',
      'Establish the inheritance pattern and clinical meaning (consult the laboratory); until then make no predictive decisions for relatives.', ['acmg2015']);
  }
  if (sc !== 'VUS') add('Poinformować o możliwej zmianie interpretacji w przyszłości; ustalić sposób ponownego kontaktu, a przy nowych objawach w rodzinie — ponowna wizyta.',
    'Explain that the interpretation may change; agree how to recontact, and a new visit if new symptoms appear in the family.', ['acmg2019']);

  const lab = labLines(pl(c?.rawText))?.recommendation || '';
  return { scenario: sc, items, labRecommendation: lab };
}
