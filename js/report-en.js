/**
 * GenCode® — English for the fixed, rule-generated Polish phrases (database notes, source statuses, risk labels).
 * Only phrases the app itself writes are listed; free text (the lab report, AI prose) is never machine-translated.
 * Order matters: longer / more specific patterns first. Text that is already English passes through unchanged.
 */
const STILL_POLISH = /[ąćęłńśźżĄĆĘŁŃŚŹŻ]|\b(?:i|w|z|na|nie|jest|oraz|się|do|od|przy|dla|lub|że|obu|kopii|zmian\p{L}*|genu|geny|wynik\p{L}*|badani\p{L}*|rodzic\p{L}*|choroby|ryzyk\p{L}*|obejmując\p{L}*|wiek|dorosły)\b/iu;

const RULES = [
  // must run before the generic "sprawdzono" rule
  [/Nie sprawdzono \(błąd połączenia\)/g, 'Not checked (connection error)'],
  [/\bnie sprawdzono\b/g, 'not checked'],
  // texts saved by earlier versions (until "Check databases" refreshes the case)
  [/(\d+) nakładając\S* się CNV w ClinVar; najbliższy: ([^(]+)\(wzajemne pokrycie (\d+)%\)/g, '$1 overlapping CNVs in ClinVar; closest: $2(reciprocal overlap $3%)'],
  [/^kolejne dziecko pary nosicieli \(oba geny\)$/, 'next child of a carrier couple (both genes)'],
  [/^kolejne dziecko pary nosicieli$/, 'next child of a carrier couple'],
  [/^każde dziecko nosiciela$/, 'each child of a carrier'],
  [/^synowie nosicielki$/, 'sons of a carrier mother'],
  [/^% ryzyka$/, '% risk'], [/^% synów$/, '% of sons'],
  // uncertainty / database notes
  [/Opis nie podaje genomu referencyjnego\./g, 'The report does not state the reference genome.'],
  [/Koordynaty pasują do genów z opisu \(([^)]*)\) w (GRCh3[78])/g, 'The coordinates match the genes named in the report ($1) in $2'],
  [/W (GRCh3[78]) ten sam zakres obejmuje:/g, 'In $1 the same range covers:'],
  [/Zalecane badanie rodziców w celu potwierdzenia nosicielstwa u obojga \(rzadko: jednorodzicielska disomia lub delecja na drugim allelu\)\./g, 'Parental testing is advised to confirm that both parents are carriers (rarely: uniparental disomy or a deletion on the other allele).'],
  [/Zalecane badanie rodziców \(II-1, II-2\) w celu potwierdzenia nosicielstwa u obojga \(rzadko: jednorodzicielska disomia lub delecja na drugim allelu\)\./g, 'Parental testing (II-1, II-2) is advised to confirm that both parents are carriers (rarely: uniparental disomy or a deletion on the other allele).'],
  [/Badanie partnera\/partnerki zalecane przy planowaniu rodziny \(nosicielstwo\)\./g, 'Partner testing is advised for family planning (carrier status).'],
  [/Wymagane badanie segregacji u rodziców \(II-1, II-2\) w celu potwierdzenia pochodzenia allelu vs\. mutacji de novo\./g, 'Parental segregation testing (II-1, II-2) is required to confirm inherited vs. de novo status.'],
  [/Wymagana weryfikacja z krwi obwodowej \(EDTA\) w celu odróżnienia zmiany konstytucyjnej od somatycznej\./g, 'Peripheral blood (EDTA) verification is required to distinguish germline from somatic origin.'],
  [/Zmiana liczby kopii \(CNV\) jest opisana bez pozycji genomowych, więc nie można jej porównać z ClinVar\. Dodaj koordynaty z wyniku laboratorium\./g, 'The copy-number change (CNV) is described without genomic positions, so it cannot be compared with ClinVar. Add the coordinates from the laboratory report.'],
  [/Ensembl VEP nie rozpoznał zapisu „([^”]*)” — sprawdź transkrypt i notację HGVS\./g, 'Ensembl VEP did not recognise “$1” — check the transcript and the HGVS notation.'],
  [/Zapis (\S+) znormalizowano do (\S+) \(zasady HGVS\)\./g, '$1 was normalised to $2 (HGVS rules).'],
  [/Zapis białkowy w wyniku \(([^)]*)\) różni się od przewidywanego dla (\S+) \(([^)]*)\) — sprawdź oryginał wyniku\./g, 'The protein notation in the report ($1) differs from the one predicted for $2 ($3) — check the original report.'],
  [/UWAGA: zapis (\S+) nie zgadza się z sekwencją referencyjną \(([^)]*)\)\./g, 'WARNING: $1 does not match the reference sequence ($2).'],
  [/Najczęściej to literówka lub błąd odczytu — porównaj z oryginałem wyniku;?/g, 'This is usually a typing or reading error — compare with the original report;'],
  [/zasada referencyjna to (\S+), a w zapisie podano (\S+)/g, 'the reference base is $1 but the notation gives $2'],
  [/Nie wiadomo, którego genu dotyczy (\S+) — sprawdź w wyniku\./g, 'It is not clear which gene $1 refers to — check the report.'],
  [/Dwa warianty w genie (\S+) opisane jako w trans \(złożona heterozygota\) — istotne dla chorób autosomalnie recesywnych\./g, 'Two variants in $1 described as in trans (compound heterozygote) — relevant for autosomal recessive diseases.'],
  [/Dwa warianty w genie (\S+) opisane jako w cis \(ten sam allel\) — drugi allel może być prawidłowy; dla chorób AR to zwykle nosicielstwo\./g, 'Two variants in $1 described as in cis (same allele) — the other allele may be normal; for AR diseases this is usually carrier status.'],
  [/Dwa warianty w genie (\S+), faza nieznana[^.]*\./g, 'Two variants in $1, phase unknown — parental testing establishes whether they are in trans.'],
  [/Silnik AI nie odpowiedział poprawnie \(([^)]*)\) — raport przygotowały reguły aplikacji i sprawdzenie baz na żywo, bez opisu AI\./g, 'The AI engine did not answer correctly ($1) — this report was prepared by the app rules and the live database check, without the AI write-up.'],
  [/Odpowiedź AI została ucięta \(limit długości\) — część opisu może być niepełna\./g, 'The AI answer was cut off (length limit) — part of the write-up may be incomplete.'],
  // database sentence (verdict banner, first reasoning card)
  [/UWAGA: zapis wariantu nie zgadza się z sekwencją referencyjną \(literówka lub błąd odczytu\) — interpretacja i badania rodziny wstrzymane do potwierdzenia w laboratorium\./g, 'WARNING: the variant notation does not match the reference sequence (typing or reading error) — interpretation and family testing are on hold until the laboratory confirms it.'],
  [/Dane z baz \(na żywo ([^)]*)\):/g, 'Database data (live $1):'],
  [/ — genom referencyjny wywnioskowany, opis go nie podaje/g, ' — reference genome inferred, not stated in the report'],
  [/ClinVar — (\d+) nakładając\S* się CNV, najbliższy (\S+): ([^(]+)\(pokrycie (\d+)%\)/g, 'ClinVar — $1 overlapping CNVs, closest $2: $3(overlap $4%)'],
  [/ClinVar — (\d+) nakładając\S* się CNV/g, 'ClinVar — $1 overlapping CNVs'],
  [/wśród (\d+) najbliższych: (\d+) \(prawdop\.\) patogennych, (\d+) niepewnych\/sprzecznych, (\d+) \(prawdop\.\) łagodnych/g, 'among the $1 closest: $2 (likely) pathogenic, $3 uncertain/conflicting, $4 (likely) benign'],
  [/ClinVar — nie znaleziono/g, 'ClinVar — not found'],
  // ClinGen dosage notes
  [/Zmiana pokrywa się z regionem ClinGen o udowodnionej wrażliwości na dawkę: ([^(]+)\(([^,]+), (HI|TS) (\d+), wzajemne pokrycie (\d+)%\)\./g, 'The change overlaps a ClinGen region with established dosage sensitivity: $1($2, $3 $4, reciprocal overlap $5%).'],
  [/Delecja obejmuje gen\(y\) z udowodnioną wrażliwością na dawkę \(ClinGen\):/g, 'The deletion includes gene(s) with established dosage sensitivity (ClinGen):'],
  [/Duplikacja obejmuje gen\(y\) z udowodnioną wrażliwością na dawkę \(ClinGen\):/g, 'The duplication includes gene(s) with established dosage sensitivity (ClinGen):'],
  [/Geny chorób AR w regionie \(ClinGen\): ([^—]+)— istotne przy delecji homozygotycznej lub drugim wariancie\./g, 'AR disease genes in the region (ClinGen): $1— relevant for a homozygous deletion or a second variant.'],
  [/ClinGen nie ocenił wrażliwości na dawkę żadnego genu w tym regionie/g, 'ClinGen has not assessed dosage sensitivity for any gene in this region'],
  [/wystarczające dowody/g, 'sufficient evidence'], [/pewne dowody/g, 'some evidence'], [/mało dowodów/g, 'little evidence'], [/brak dowodów/g, 'no evidence'],
  [/gen choroby AR/g, 'AR disease gene'], [/mało prawdopodobna/g, 'unlikely'],
  [/Opis wymienia kilka genów \(([^)]*)\) i nie wiadomo, którego dotyczy (\S+) — dane z baz pokazano dla (\S+)\./g, 'The report names several genes ($1) and it is not clear which one $2 refers to — database data are shown for $3.'],
  [/Sprawdź gen w wyniku lub dopisz go przed zapisem wariantu\.?/g, 'Check the gene in the report or add it before the variant.'],
  // ClinVar / gnomAD lines
  [/(\d+) nakładając\S* się CNV w ClinVar; wśród (\d+) najbliższych: (\d+) P\/LP, (\d+) VUS\/sprzeczne, (\d+) B\/LB \(najbliższy (\S+): ([^,]+), wzajemne pokrycie (\d+)%\)/g, '$1 overlapping CNVs in ClinVar; among the $2 closest: $3 P/LP, $4 VUS/conflicting, $5 B/LB (closest $6: $7, reciprocal overlap $8%)'],
  [/to wpisy innych osób, nie klasyfikacja tego wyniku/g, 'these are other people’s entries, not a classification of this result'],
  [/brak nakładających się CNV tego typu w ClinVar/g, 'no overlapping CNVs of this type in ClinVar'],
  [/nie znaleziono w ClinVar/g, 'not found in ClinVar'],
  [/CNV — nie sprawdzano/g, 'CNV — not checked'],
  [/błąd zapytania/g, 'query error'],
  [/nie sprawdzono w ClinVar/g, 'not checked in ClinVar'],
  [/do weryfikacji/g, 'to be verified'],
  // source statuses
  [/Sprawdzono na żywo/g, 'Checked live'],
  [/sprawdzono na żywo/g, 'checked live'],
  [/Sprawdzono\b/g, 'Checked'],
  [/sprawdzono\b/g, 'checked'],
  [/Brak kuracji dla genów tego wariantu/g, 'No curation for the genes of this variant'],
  [/Nie oceniano automatycznie — klasyfikacja z wyniku laboratorium/g, 'Not assessed automatically — classification from the laboratory report'],
  [/Zapis poprawny/g, 'Notation correct'],
  [/Poprawiony zapis \(było: ([^)]*)\)/g, 'Corrected notation (was: $1)'],
  [/Błędny zapis/g, 'Invalid notation'],
  [/Nie sprawdzono \(błąd połączenia\)/g, 'Not checked (connection error)'],
  [/Błąd połączenia/g, 'Connection error'],
  [/Błąd zapytania/g, 'Query error'],
  [/Nie rozpoznano wariantu/g, 'Variant not recognised'],
  [/brak wyniku/g, 'no result'],
  [/Brak nakładających się CNV/g, 'No overlapping CNVs'],
  [/(\d+) wyników/g, '$1 results'],
  [/pokrycie (\d+)%/g, 'overlap $1%'],
  [/Haploinsuficjencja:/g, 'Haploinsufficiency:'],
  [/nie oceniono/g, 'not assessed'],
  [/Predyktory in silico/g, 'In-silico predictors'],
  [/Bazy danych/g, 'Databases'],
  // pedigree / family-plan risk labels
  [/^Nosiciel obligatoryjny \(AR\)$/, 'Obligate carrier (AR)'],
  [/^Prawdopodobny nosiciel \(do potwierdzenia\)$/, 'Probable carrier (to be confirmed)'],
  [/^Prawdopodobna nosicielka — do potwierdzenia$/, 'Probable carrier — to be confirmed'],
  [/^Prawdopodobny nosiciel — do potwierdzenia$/, 'Probable carrier — to be confirmed'],
  [/^Jedno z rodziców zwykle nosicielem$/, 'One parent is usually a carrier'],
  [/^Jedno z rodziców może być nosicielem \(lub de novo\)$/, 'One parent may be a carrier (or de novo)'],
  [/^Najczęściej de novo — do ustalenia$/, 'Most often de novo — to be determined'],
  [/^Do ustalenia$/, 'To be determined'],
  [/^50% \/ Etap 2$/, '50% / Step 2'],
  [/^Probant \(KROK 1\)$/, 'Proband (STEP 1)'],
  [/^100% \(Nosicielka\)$/, '100% (carrier)'],
  [/^100% \(Nosiciel AR\)$/, '100% (AR carrier)'],
  [/^Nosiciel wariantu \(z wyniku\)/, 'Carries the variant (per report)'],
  [/^0% germinalnie$/, '0% germline'],
  // CNV wording in titles / labels
  [/homozygotyczn\p{L}* delecj\p{L}*/giu, 'homozygous deletion'],
  [/heterozygotyczn\p{L}* delecj\p{L}*/giu, 'heterozygous deletion'],
  [/homozygotyczn\p{L}* duplikacj\p{L}*/giu, 'homozygous duplication'],
  [/heterozygotyczn\p{L}* duplikacj\p{L}*/giu, 'heterozygous duplication'],
  [/(?<![\p{L}])delecj[aięą](?![\p{L}])/giu, 'deletion'],
  [/(?<![\p{L}])duplikacj[aięą](?![\p{L}])/giu, 'duplication'],
  [/\bobejmując\p{L}* geny\b/giu, 'covering the genes'],
  [/\bobejmując\p{L}* gen\b/giu, 'covering the gene'],
  [/^Analiza przypadku — /, 'Case analysis — '],
  [/\bw trans\b/g, 'in trans'], [/\bw cis\b/g, 'in cis'], [/faza nieznana/g, 'phase unknown'],
  [/Heterozygota/g, 'Heterozygous'], [/Homozygota/g, 'Homozygous'], [/Hemizygota/g, 'Hemizygous'],
  [/\bProbant(?:ka|\/ka)?\b/g, 'Proband'],
  [/heterozygota/g, 'heterozygous'],
  [/homozygota/g, 'homozygous'],
  [/hemizygota/g, 'hemizygous'],
  [/złożona heterozygous/g, 'compound heterozygous'],
  [/\(z opisu\)/g, '(from the report)'],
  [/Materiał: nie podano w wyniku/g, 'Sample: not stated in the report'],
  [/materiał nie podany/g, 'sample not stated']
];

// static section labels and small phrases that reach the page outside the dictionary
RULES.push(
  [/(\d+) nakładając\S* się(?![\p{L}])/gu, '$1 overlapping'],
  [/homozygoty: (\d+)/g, 'homozygotes: $1'],
  [/\(GRCh3([78]), wywnioskowane\)/g, '(GRCh3$1, inferred)'],
  [/\bwywnioskowane z opisu, niepotwierdzone\b/g, 'inferred from the text, unconfirmed'],
  [/\bwywnioskowane z opisu\b/g, 'inferred from the text'],
  [/ARCHITEKTURA DOMEN BIAŁKA 3D/g, '3D PROTEIN DOMAIN ARCHITECTURE'],
  [/MATERIAŁ I WALIDACJA KASKADOWA/g, 'SAMPLE & CASCADE VALIDATION'],
  [/^Przejdź do treści$/, 'Skip to content'],
  // scale labels on the overview cards (ui-enhancements.js draws them once, in the language of that moment)
  [/^Wspierający$/, 'Supporting'], [/^Bardzo silny$/, 'Very strong'], [/^Łagodny$/, 'Benign'], [/^Patogenny$/, 'Pathogenic'],
  [/^Germinalny$/, 'Germline'], [/^Somatyczny$/, 'Somatic'], [/^50% heterozygota$/, '50% heterozygous'],
  [/Zygotyczność \(z opisu\):/g, 'Zygosity (from the report):'],
  [/Laboratorium opisuje:/g, 'The laboratory reports:'],
  [/położenie:/g, 'position:'], [/zygotyczność\/pochodzenie:/g, 'zygosity/origin:'], [/materiał:/g, 'sample:'], [/klasyfikacja wg wyniku:/g, 'classification per report:'],
  [/Sposób dziedziczenia:/g, 'Inheritance:'],
  [/Wynik molekularny \(nie rozpoznanie\):/g, 'Molecular finding (not a diagnosis):'],
  [/krewn[ya] I stopnia/g, '1st-degree relative']
);

/** English for an app-generated Polish phrase (unchanged when no rule applies). */
export function toEn(text) {
  let t = String(text ?? '');
  if (!t) return t;
  for (const [re, rep] of RULES) t = t.replace(re, rep);
  return t;
}

/** Translated text only when the translation is complete; otherwise the original (no Polish–English mixture). */
export function toEnWhole(text) {
  const t = String(text ?? '');
  const en = toEn(t);
  return en !== t && STILL_POLISH.test(en) ? t : en;
}

/** Pick the English value of a {pl, en} field; when English is missing or still the Polish text, translate the fixed phrases. */
export function enOf(obj) {
  if (obj == null) return '';
  if (typeof obj !== 'object') return toEnWhole(obj);
  const en = obj.en, pl = obj.pl;
  return en && en !== pl ? en : toEnWhole(pl ?? en ?? '');
}

/**
 * In English mode, translate the app's fixed Polish phrases wherever they reach the page (also content rendered later).
 * The original laboratory text, form fields and scripts are never touched. Returns a function that stops it.
 */
export function startEnglishPass(isEnglish, root = document.body) {
  const SKIP = 'script,style,textarea,input,select,noscript,[contenteditable],#pro-original-text,#custom-case-textarea,#case-review';
  const fix = (node) => {
    if (!isEnglish()) return;
    if (node.nodeType === 3) {
      const el = node.parentElement;
      if (!el || el.closest(SKIP)) return;
      const t = node.textContent;
      if (!t || !/\p{L}{3}/u.test(t)) return; // no words, nothing to translate
      const en = toEn(t);
      if (en !== t && !STILL_POLISH.test(en)) node.textContent = en;
      return;
    }
    if (node.nodeType === 1 && !node.matches(SKIP)) node.childNodes.forEach(fix);
  };
  const obs = new MutationObserver((list) => {
    if (!isEnglish()) return;
    for (const m of list) {
      if (m.type === 'characterData') fix(m.target);
      else m.addedNodes.forEach(fix);
    }
  });
  obs.observe(root, { subtree: true, childList: true, characterData: true });
  fix(root);
  return { run: () => fix(root), stop: () => obs.disconnect() };
}
