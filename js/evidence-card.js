/**
 * GenCode® — karta „Podsumowanie dowodów”: źródło każdej informacji (baza / wynik / AI / wywnioskowane),
 * przyciski (udostępnij, drukuj, sprawdź w bazach, tłumaczenie AI, panel recenzentów) i wynik recenzji.
 */
import { CASES_DATA } from '../data/cases.js?v=202612031742';
import { escapeHtml } from './sanitize.js?v=202612031742';
import { toEnWhole as toEn } from './report-en.js?v=202612031742';
import { aiProxyEnabled, translateCaseToEnglish, collectUntranslated } from './analyzer.js?v=202612031742';
import { requestReview, reviewAvailable, undoRevision } from './review.js?v=202612031742';

const AI_CODE_KEY = 'gencode_ai_code_v1';

/** One card at the top: variant, ClinVar, gnomAD, predictors, OMIM, inheritance, ACMG — each with where it came from. */
export function renderEvidenceSummary(app) {
  if (app._reviewOK === undefined) {
    app._reviewOK = null;
    reviewAvailable().then((ok) => { app._reviewOK = ok; if (ok) app.renderEvidenceSummary(); }).catch(() => { app._reviewOK = false; });
  }
  const box = document.getElementById('gc-evidence');
  const c = app.activeCase;
  if (!box) return;
  if (!c || CASES_DATA[c.id]) { box.hidden = true; box.innerHTML = ''; return; } // demo cases keep their own layout
  const pl = app.lang === 'pl';
  const esc = escapeHtml;
  const TAGS = {
    db: [pl ? 'z bazy' : 'database', 'db'],
    lab: [pl ? 'z wyniku' : 'from report', 'lab'],
    ai: ['AI', 'ai'],
    inferred: [pl ? 'wywnioskowane' : 'inferred', 'inf'],
    none: [pl ? 'brak danych' : 'no data', 'none']
  };
  const tag = (k) => `<span class="gc-src gc-src-${TAGS[k][1]}">${TAGS[k][0]}</span>`;
  const v = c.variant || {};
  const sci = c.scienceAnalysis || {};
  const live = c.live || {};
  const checked = live.kind === 'small' || live.kind === 'cnv';
  const fromText = c.analysisSource === 'ai' ? 'ai' : 'lab';
  const rows = [];
  const row = (label, html, k) => rows.push(`<div class="gc-ev-row"><div class="gc-ev-k">${label}</div><div class="gc-ev-v">${html}</div><div class="gc-ev-s">${tag(k)}</div></div>`);

  // HGVS check (VariantValidator)
  const vvBadge = (h) => {
    if (!h) return '';
    if (h.status === 'valid') return `<div class="gc-vv gc-vv-ok">✓ ${pl ? 'zapis zgodny z sekwencją referencyjną' : 'matches reference'} (${esc(h.source || 'VariantValidator')})${h.protein ? ` • ${esc(String(h.protein).split(':').pop())}` : ''}</div>`;
    if (h.status === 'corrected') return `<div class="gc-vv gc-vv-warn">⚠ ${pl ? 'zapis znormalizowany' : 'normalised'}: ${esc(h.input.split(':').pop())} → <b>${esc(h.normalized.split(':').pop())}</b>${h.protein ? ` • ${esc(h.protein.split(':').pop())}` : ''}</div>`;
    if (h.status === 'invalid') return `<div class="gc-vv gc-vv-bad">✗ ${pl ? 'błędny zapis — nie zgadza się z sekwencją referencyjną' : 'invalid notation'}: ${esc(h.reason)} (${esc(h.source || 'VariantValidator')}). ${pl ? 'Porównaj z oryginałem wyniku (literówka / OCR); dane z baz mogą dotyczyć innego wariantu.' : 'Check the original report.'}</div>`;
    return `<div class="gc-ev-muted">${pl ? 'VariantValidator: nie sprawdzono' : 'VariantValidator: not checked'}</div>`;
  };
  const vvP = (h) => (h && h.proteinMismatch ? `<div class="gc-vv gc-vv-warn">⚠ ${pl ? 'białko w wyniku' : 'protein in report'} ${esc(h.labProtein)} ≠ ${pl ? 'przewidywane' : 'predicted'} ${esc(h.protein.split(':').pop())}</div>` : '');
  const vvList = Array.isArray(sci.variants) ? sci.variants : [];

  // Variant
  const placeholder = (x) => !x || x === '—' || /^Gen \/ Locus$|nieodczytany|Wariant z opisu/i.test(x);
  const varTxt = [v.gene, v.hgvs_c, v.hgvs_p].filter((x) => !placeholder(x)).join(' ') || (pl ? 'nie znaleziono wariantu w opisie' : 'no variant found in the text');
  // the transcript field comes from the AI, which sometimes adds a genome build the report never gave;
  // the build shown is the one in the position field (set by the live check: given or inferred)
  const noBuild = (x) => String(x || '').replace(/\s*[(\[]\s*(GRCh3[78]|hg19|hg38)\s*[)\]]/gi, '').trim();
  const digits = (x) => String(x || '').replace(/[^0-9]/g, '');
  const trTxt = v.transcript && v.transcript !== '—' ? noBuild(v.transcript) : '';
  const posTxt = v.genomic_grch38 && v.genomic_grch38 !== '—' ? v.genomic_grch38 : '';
  const sameSpot = trTxt && posTxt && digits(trTxt) && digits(posTxt).startsWith(digits(trTxt).slice(0, 14));
  const where = [sameSpot ? '' : trTxt, posTxt].filter(Boolean).join(' • ');
  row(pl ? 'Wariant' : 'Variant', `<b>${esc(varTxt || '—')}</b>${v.germlineLikelihood ? ` <span class="gc-ev-muted">• ${esc(v.germlineLikelihood)}</span>` : ''}${where ? `<div class="gc-ev-muted">${esc(where)}${checked && live.vep ? ` ${tag('db')}` : ''}</div>` : ''}${vvBadge(vvList[0]?.hgvsCheck)}${vvP(vvList[0]?.hgvsCheck)}`, vvList[0]?.hgvsCheck?.status === 'invalid' ? 'none' : fromText);

  // ClinVar
  const cv = sci.clinvar || {};
  const cvUrl = /^https:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar\/variation\/\d+\/$/.test(cv.url || '') ? cv.url : '';
  const cvId = cv.variationId && cv.variationId !== '—' ? (cvUrl ? `<a href="${cvUrl}" target="_blank" rel="noopener">${esc(cv.variationId)}</a>` : esc(cv.variationId)) : '';
  const stars = (String(cv.stars || '').match(/★+/) || [''])[0];
  // matched by genomic position (ClinVar writes the same change differently): say so and show ClinVar's notation
  const byPos = live.clinvar?.matchedBy === 'position'
    ? `<div class="gc-ev-muted">${pl ? 'dopasowano po pozycji genomowej (GRCh38) — w ClinVar zapisany jako' : 'matched by genomic position (GRCh38) — ClinVar notation'}: ${esc(String(live.clinvar.clinvarNotation || '').replace(/^[^(]*\(([^)]+)\):/, '$1:'))}</div>`
    : '';
  // CNV: overlapping ClinVar entries are other people's results — distribution, no bold class, no stars
  if (checked && live.kind === 'cnv') {
    const [main, note] = String(app.lang === 'en' ? toEn(cv.significance || '—') : cv.significance || '—').split(' — ');
    row('ClinVar', `${esc(main)}${note ? `<div class="gc-ev-muted">${esc(note)}</div>` : ''}`, 'db');
  } else
  row('ClinVar', checked ? `<b>${esc(String(cv.significance || '—').split(' — ')[0])}</b> ${stars ? `<span class="gc-ev-stars">${stars}</span>` : ''} ${cvId}${byPos}` : `<span class="gc-ev-muted">${esc(cv.significance || (pl ? 'nie sprawdzono' : 'not checked'))}</span>`, checked && cvId ? 'db' : checked ? 'db' : 'none');

  // further variants (each checked on its own)
  const vs = Array.isArray(sci.variants) ? sci.variants : [];
  if (vs.length > 1) {
    for (const x of vs.slice(1)) {
      const xUrl = /^https:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar\/variation\/\d+\/$/.test(x.clinvar?.url || '') ? x.clinvar.url : '';
      const xId = x.clinvar ? (xUrl ? `<a href="${xUrl}" target="_blank" rel="noopener">${esc(x.clinvar.accession)}</a>` : esc(x.clinvar.accession)) : '';
      row(
        `${pl ? 'Wariant' : 'Variant'} ${x.n}`,
        `<b>${esc([x.gene, x.hgvsc, x.hgvsp].filter(Boolean).join(' '))}</b>${x.error ? ` <span class="gc-ev-muted">(${pl ? 'nie rozpoznano w VEP' : 'not recognised by VEP'})</span>` : ''}` +
          `<div>ClinVar: ${x.clinvar ? `<b>${esc(x.clinvar.classification)}</b> ${'★'.repeat(x.clinvar.stars || 0)} ${xId}` : `<span class="gc-ev-muted">${pl ? 'nie znaleziono' : 'not found'}</span>`}` +
          `${x.gnomadAF ? ` · gnomAD: <b>${esc(x.gnomadAF)}</b>${x.hom ? ` (${pl ? 'homozygoty' : 'homozygotes'}: ${x.hom})` : ''}` : ''}</div>` +
          (x.ambiguous ? `<div class="gc-ev-warn">${pl ? 'gen niejasny — sprawdź w wyniku' : 'gene unclear — check the report'}</div>` : '') +
          vvBadge(x.hgvsCheck) + vvP(x.hgvsCheck),
        x.clinvar || x.vcf ? 'db' : fromText
      );
    }
  }
  if (c.compoundHet) {
    const ch = c.compoundHet;
    const phaseTxt = ch.phase === 'trans' ? (pl ? 'w trans — złożona heterozygota (z opisu)' : 'in trans — compound heterozygous (from report)')
      : ch.phase === 'cis' ? (pl ? 'w cis — ten sam allel (z opisu)' : 'in cis — same allele (from report)')
      : (pl ? 'faza nieznana — cis czy trans rozstrzyga badanie rodziców' : 'phase unknown — test the parents');
    row(pl ? 'Układ wariantów' : 'Phase', `<b>${esc(ch.gene)}: ${esc(ch.variants.join(' + '))}</b><div class="${ch.phase === 'unknown' ? 'gc-ev-warn' : 'gc-ev-muted'}">${phaseTxt}</div>`, ch.phase === 'unknown' ? 'none' : 'lab');
  }

  // gnomAD
  const gn = sci.gnomad || {};
  if (live.kind !== 'cnv') row('gnomAD v4', checked && gn.globalAF ? `<b>${esc(gn.globalAF)}</b>` : `<span class="gc-ev-muted">${pl ? 'nie sprawdzono' : 'not checked'}</span>`, checked && live.gnomad ? 'db' : 'none');

  // Predictors
  const pr = sci.predictors;
  if (pr && Array.isArray(pr.rows) && pr.rows.length) {
    const pick = pr.rows.filter((r) => /REVEL|AlphaMissense|SpliceAI|CADD/.test(r.name)).slice(0, 4);
    row(pl ? 'Predyktory' : 'Predictors', pick.map((r) => `${esc(r.name.replace(' (phred)', '').replace(' (maks. Δ)', ''))} <b>${esc(r.value)}</b>${r.code ? ` <span class="gc-pred-${r.code === 'PP3' ? 'pp3' : 'bp4'}">${esc(r.code)}</span>` : ''}`).join(' · ') + (pr.lof ? `<div class="gc-ev-muted">${pl ? 'wariant LoF — predyktory missense nie dotyczą' : 'LoF variant — missense predictors do not apply'}</div>` : ''), 'db');
  }

  // OMIM
  if (Array.isArray(sci.omim) && sci.omim.length) {
    const seen = new Set();
    const items = [];
    for (const r of sci.omim) for (const ph of r.phenotypes || []) {
      if (seen.has(ph.mim)) continue;
      seen.add(ph.mim);
      items.push(`${/^\d{6}$/.test(ph.mim) ? `<a href="https://omim.org/entry/${ph.mim}" target="_blank" rel="noopener">#${ph.mim}</a>` : ''} ${esc(ph.name)}${ph.inheritancePl ? ` <span class="gc-ev-muted">(${esc(pl ? ph.inheritancePl : ph.inheritanceEn)})</span>` : ''}`);
    }
    if (items.length || checked) row('OMIM', items.length ? items.slice(0, 4).join('<br>') + (items.length > 4 ? `<div class="gc-ev-muted">+${items.length - 4} ${pl ? 'więcej w Poziomie 3' : 'more in Level 3'}</div>` : '') : `<span class="gc-ev-muted">${pl ? 'brak chorób przypisanych do genu' : 'no linked diseases'}</span>`, 'db');
  }

  // ClinGen (expert-panel curations: gene-disease validity, dosage sensitivity)
  const cgx = sci.clingen;
  if (cgx && (Object.keys(cgx.genes || {}).length || (cgx.regions || []).length || sci.clingenCnvNote)) {
    const HI = { 3: pl ? 'wystarczające' : 'sufficient', 2: pl ? 'pewne' : 'some', 1: pl ? 'mało' : 'little', 0: pl ? 'brak' : 'none', 30: 'AR', 40: pl ? 'mało prawdopodobna' : 'unlikely' };
    const clsCol = (k) => (/Definitive|Strong/.test(k) ? 'gc-cg-strong' : /Moderate/.test(k) ? 'gc-cg-mod' : 'gc-cg-weak');
    const lines = [];
    const isCnv = live.kind === 'cnv';
    // CNV: region + conclusion first, then only genes that matter for dosage (max 5)
    if (isCnv) {
      for (const r of (cgx.regions || []).slice(0, 2)) lines.push(`<b>${esc(r.name)}</b> <span class="gc-ev-muted">(${esc(r.id)}${r.overlap != null ? `, ${pl ? 'pokrycie' : 'overlap'} ${r.overlap}%` : ''}) HI: ${esc(HI[r.hi] ?? '—')} • TS: ${esc(HI[r.ts] ?? '—')}</span>`);
      if (sci.clingenCnvNote) lines.push(`<span class="gc-ev-muted">${esc(sci.clingenCnvNote)}</span>`);
    }
    const geneEntries = Object.entries(cgx.genes || {}).filter(([, e]) => !isCnv || (e.dosage && [2, 3, 30].includes(e.dosage.hi)) || (e.dosage && [2, 3].includes(e.dosage.ts))).slice(0, isCnv ? 5 : 10);
    for (const [g, e] of geneEntries) {
      const vals = (e.validity || []).slice(0, 4).map((v) => `${esc(v.d)} <span class="gc-ev-muted">(${esc(v.moi)})</span> <span class="gc-cg ${clsCol(v.cls)}">${esc(v.cls)}</span>`);
      const dose = e.dosage && live.kind === 'cnv' ? ` <span class="gc-ev-muted">HI: ${esc(HI[e.dosage.hi] ?? '—')} • TS: ${esc(HI[e.dosage.ts] ?? '—')}</span>` : '';
      if (vals.length || dose) lines.push(`<b>${esc(g)}</b>: ${vals.join('; ') || (pl ? 'brak kuracji związku z chorobą' : 'no validity curation')}${dose}`);
    }
    if (!isCnv) {
      for (const r of (cgx.regions || []).slice(0, 3)) lines.push(`<b>${esc(r.name)}</b> <span class="gc-ev-muted">(${esc(r.id)}) HI: ${esc(HI[r.hi] ?? '—')} • TS: ${esc(HI[r.ts] ?? '—')}</span>`);
    }
    row('ClinGen', `${lines.join('<br>') || '—'}<div class="gc-ev-muted">${pl ? 'kopia danych z' : 'snapshot'} ${esc(cgx.created || '')} • <a href="https://search.clinicalgenome.org" target="_blank" rel="noopener">clinicalgenome.org</a></div>`, 'db');
  }

  // Inheritance
  const src = c.inheritanceSource;
  const inhKind = src === 'omim' || src === 'omim-mixed' || src === 'ai+omim' || src === 'clingen' ? 'db' : src === 'ai' || (!src && c.analysisSource === 'ai') ? 'ai' : 'inferred';
  const conflict = c.inheritanceConflict ? `<div class="gc-ev-warn">${pl ? `Uwaga: AI podała ${esc(c.inheritanceConflict.ai)}, a bazy: ${esc(c.inheritanceConflict.omim)} — przyjęto dane z baz, sprawdź opis AI.` : `AI said ${esc(c.inheritanceConflict.ai)}, OMIM says ${esc(c.inheritanceConflict.omim)} — OMIM used.`}</div>` : '';
  row(pl ? 'Dziedziczenie' : 'Inheritance', `<b>${esc(c.inheritanceMode?.[app.lang] || c.inheritanceMode?.pl || '—')}</b>${inhKind === 'inferred' ? `<div class="gc-ev-muted">${pl ? 'wywnioskowane ze słów w opisie — sprawdź w wyniku lub OMIM' : 'guessed from words in the text — verify'}</div>` : ''}${conflict}`, src === 'ai+omim' ? 'ai' : inhKind);

  // ACMG
  const cls = v.classification?.[app.lang] || v.classification?.pl || '';
  const unclassified = !cls || /niesklasyfik|not classified/i.test(cls);
  row('ACMG', unclassified ? `<span class="gc-ev-muted">${pl ? 'przyjmij klasyfikację z wyniku laboratorium (GenCode jej nie liczy)' : 'take the classification from the lab report'}</span>` : esc(cls), unclassified ? 'none' : fromText);

  // Independent review (Claude Opus 5.5)
  const rv = c.review;
  let reviewHtml = '';
  if (rv && !rv.error) {
    const VV = { zgodny: [pl ? 'zgodny z bazami' : 'consistent', 'ok'], uwagi: [pl ? 'są uwagi' : 'issues', 'warn'], istotne_bledy: [pl ? 'istotne błędy' : 'serious errors', 'bad'] };
    const S = { wysoka: 'bad', srednia: 'warn', niska: 'low' };
    const order = { wysoka: 0, srednia: 1, niska: 2 };
    const issuesHtml = (list) => (list.length ? `<ul class="gc-rev-list">${[...list].sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3)).map((i) => `<li class="gc-rv-${S[i.severity] || 'low'}"><b>${esc(i.where)}</b>: ${esc(i.claim)}<div class="gc-ev-muted">${pl ? 'Fakty' : 'Facts'}: ${esc(i.evidence)}</div><div>${pl ? 'Poprawka' : 'Fix'}: ${esc(i.fix)}</div></li>`).join('')}</ul>` : '');
    const verdictChip = (v) => { const x = VV[v] || [esc(v || '—'), 'warn']; return `<span class="gc-rev-verdict gc-rv-${x[1]}">${x[0]}</span>`; };
    const meta = `<span class="gc-ev-muted">${esc(rv.at || '')}${rv.cached ? (pl ? ' • z pamięci (bez opłaty)' : ' • cached (free)') : rv.costUsd ? ` • ${pl ? 'koszt ok.' : 'cost approx.'} ${rv.costUsd.toFixed(2)} USD` : ''}${rv.stale ? (pl ? ' • nieaktualna — bazy sprawdzono ponownie' : ' • stale') : ''}</span>`;
    const ERR = { no_credits: pl ? 'brak środków na koncie Anthropic — doładuj w console.anthropic.com → Billing' : 'no Anthropic credits', bad_key: pl ? 'nieprawidłowy klucz Anthropic' : 'invalid Anthropic key', rate_limited: pl ? 'limit zapytań — spróbuj za chwilę' : 'rate limited', overloaded: pl ? 'Anthropic chwilowo przeciążony — spróbuj za chwilę' : 'overloaded' };
    const body = Array.isArray(rv.panel)
      ? rv.panel.map((p) => `<details class="gc-rev-role" ${p.verdict && p.verdict !== 'zgodny' ? 'open' : ''}><summary><b>${esc(p.name)}</b> ${p.error ? `<span class="gc-ev-warn">${esc(ERR[p.error] || `${pl ? 'błąd' : 'error'} (${p.error})`)}</span>` : `${verdictChip(p.verdict)} <span class="gc-ev-muted">${p.issues.length} ${pl ? 'uwag' : 'issues'}</span>`}</summary>${p.error ? '' : `<div>${esc(p.summary)}</div>${issuesHtml(p.issues)}`}</details>`).join('')
      : `<div>${esc(rv.summary)}</div>${issuesHtml(rv.issues || [])}`;
    reviewHtml = `<div class="gc-rev">
      <div class="gc-rev-head"><b>${Array.isArray(rv.panel) ? (pl ? 'Panel recenzentów' : 'Review panel') : (pl ? 'Recenzja' : 'Review')}: Claude Opus 5.5</b> ${verdictChip(rv.verdict)} ${meta}</div>
      ${body}
      <div class="gc-ev-muted">${pl ? 'Recenzja AI porównuje raport z danymi z baz; nie zastępuje oceny lekarza.' : 'AI review against database facts; not a clinical opinion.'}</div>
    </div>`;
  } else if (rv && rv.error) {
    const RE = {
      no_code: pl ? 'recenzja wymaga kodu dostępu AI — wpisz go w oknie „Dodaj wynik badania” i wykonaj analizę AI' : 'the review needs the AI access code',
      bad_code: pl ? 'nieprawidłowy kod dostępu' : 'invalid access code',
      review_limit: pl ? 'dzienny limit recenzji wykorzystany — spróbuj jutro' : 'daily review limit reached',
      code_check_not_configured: pl ? 'worker recenzji nie ma skonfigurowanego sprawdzania kodu (instrukcja: worker/README.md)' : 'review worker: code check not configured'
    };
    reviewHtml = `<div class="gc-rev"><span class="gc-ev-warn">${pl ? 'Recenzja nie powiodła się' : 'Review failed'}: ${esc(RE[rv.error] || rv.error)}.</span></div>`;
  }
  const canReview = app._reviewOK === true && !CASES_DATA[c.id];

  // Review + correction before the report was shown (Claude Opus 5.5): done quietly — the report simply shows the
  // corrected text; what was changed (and the way back) is kept in the report record below, for whoever wants to check
  const rz = c.revision;
  let revisionHtml = '';
  if (rz && !rz.error) {
    const PERS = { kliniczny: pl ? 'genetyk kliniczny' : 'clinical geneticist', laboratoryjny: pl ? 'diagnosta laboratoryjny' : 'laboratory', pacjent: pl ? 'komunikacja z pacjentem' : 'patient communication' };
    const S = { wysoka: 'bad', srednia: 'warn', niska: 'low' };
    const n = rz.changes.length;
    const list = n ? `<ul class="gc-rev-list">${rz.changes.map((x) => `<li class="gc-rv-${S[x.severity] || 'low'}"><b>${esc(x.where)}</b> <span class="gc-ev-muted">(${esc(PERS[x.perspective] || x.perspective || '')})</span><div class="gc-rz-before">${pl ? 'Było' : 'Before'}: ${esc(x.before)}</div><div class="gc-rz-after">${pl ? 'Jest' : 'Now'}: ${esc(x.after)}</div><div class="gc-ev-muted">${pl ? 'Dlaczego' : 'Why'}: ${esc(x.reason)}</div></li>`).join('')}</ul>` : '';
    const cost = rz.cached ? (pl ? ' • z pamięci (bez opłaty)' : ' • cached (free)') : rz.costUsd ? ` • ${pl ? 'koszt ok.' : 'cost approx.'} ${rz.costUsd.toFixed(2)} USD` : '';
    revisionHtml = `<details class="gc-rev gc-rz">
      <summary class="gc-rev-head"><b>${rz.undone ? (pl ? 'Korekta cofnięta — pokazany tekst sprzed korekty' : 'Correction undone — original text shown') : n ? (pl ? `✓ Sprawdzone i poprawione przed pokazaniem: ${n} ${n === 1 ? 'poprawka' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'poprawki' : 'poprawek'}` : `✓ Reviewed and corrected before showing: ${n} change(s)`) : (pl ? '✓ Sprawdzone przed pokazaniem: bez poprawek' : '✓ Reviewed before showing: no changes')}</b> <span class="gc-ev-muted">Claude Opus 5.5 • ${esc(rz.at || '')}${cost}</span></summary>
      ${rz.summary ? `<div>${pl ? 'Przed korektą' : 'Before correction'}: ${esc(rz.summary)}</div>` : ''}
      ${list}
      ${rz.original && n ? `<button type="button" class="btn-outline-pill" data-ev="undo-revision">↩ ${pl ? 'Pokaż tekst sprzed korekty' : 'Show the text before correction'}</button>` : ''}
      <div class="gc-ev-muted">${pl ? 'Korekta AI porównuje raport z danymi z baz i z tekstem wyniku; nie zastępuje oceny lekarza.' : 'AI correction against database facts and the report text; not a clinical opinion.'}</div>
    </details>`;
  } else if (rz && rz.error) {
    const RZ = { unavailable: pl ? 'worker nie obsługuje jeszcze korekty (wdróż nową wersję gencode-omim)' : 'the worker does not support correction yet', no_code: pl ? 'brak kodu AI' : 'no AI code', bad_code: pl ? 'nieprawidłowy kod dostępu' : 'invalid access code', review_limit: pl ? 'dzienny limit recenzji wykorzystany' : 'daily review limit reached', timeout: pl ? 'przekroczony czas' : 'timeout', network: pl ? 'brak połączenia' : 'no connection', no_credits: pl ? 'brak środków na koncie Anthropic' : 'no Anthropic credits', overloaded: pl ? 'Anthropic chwilowo przeciążony' : 'overloaded' };
    revisionHtml = `<div class="gc-rev"><span class="gc-ev-warn">${pl ? 'Korekta przed pokazaniem nie powiodła się' : 'Correction before showing failed'} (${esc(RZ[rz.error] || rz.error)}) — ${pl ? 'pokazany raport bez korekty.' : 'the report is shown uncorrected.'}</span></div>`;
  }

  const when = live.checkedAt ? `${pl ? 'Bazy sprawdzone na żywo' : 'Databases checked live'}: ${esc(live.checkedAt)}` : (pl ? 'Nie sprawdzono w bazach' : 'Not checked in databases');
  box.innerHTML = `
    <div class="gc-ev-head">
      <h2 id="gc-evidence-title">${pl ? 'Podsumowanie dowodów' : 'Evidence summary'}</h2>
      <span class="gc-ev-when">${when}</span>
    </div>
    <div class="gc-ev-legend">${tag('db')} ${pl ? 'baza danych (na żywo)' : 'live database'} · ${tag('lab')} ${pl ? 'tekst wyniku' : 'report text'} · ${tag('ai')} ${pl ? 'napisane przez AI' : 'written by AI'} · ${tag('inferred')} ${pl ? 'wywnioskowane z opisu' : 'inferred from the text'}</div>${!pl && c.analysisSource === 'ai' && Object.keys(collectUntranslated(c)).length ? `<div class="gc-ev-warn">The narrative of this report (patient text, information sheet, reasoning) was written by the AI in Polish and is shown as written; database data, labels and the family plan are in English.</div>` : ''}
    <div class="gc-ev-rows">${rows.join('')}</div>
    ${reviewHtml}
    <div class="gc-ev-actions">
      ${canReview ? `<button type="button" class="btn-outline-pill" data-ev="review" title="${pl ? 'Trzech recenzentów AI (płatne, ok. 0,10–0,30 USD za przypadek; powtórka tego samego raportu bez opłaty)' : 'Three AI reviewers (paid, ~0.10–0.30 USD per case)'}">🔍 ${rv && !rv.error ? (pl ? 'Powtórz recenzję (panel Opus)' : 'Review again (Opus panel)') : (pl ? 'Panel recenzentów: Claude Opus 5.5' : 'Review panel: Claude Opus 5.5')}</button>` : ''}
      <button type="button" class="btn-outline-pill" data-ev="details">${pl ? 'Szczegóły dowodów (Poziom 3) ↓' : 'Evidence details (Level 3) ↓'}</button>
      ${!CASES_DATA[c.id] && c.analysisSource === 'ai' && aiProxyEnabled() && Object.keys(collectUntranslated(c)).length ? `<button type="button" class="btn-outline-pill" data-ev="translate" title="${pl ? 'Tłumaczenie tekstów AI na angielski (zużywa 1 analizę z dziennego limitu)' : 'AI translation of the Polish texts (uses 1 analysis from the daily limit)'}">🌐 ${pl ? 'Przetłumacz na angielski (AI)' : 'Translate to English (AI)'}</button>` : ''}
      ${CASES_DATA[c.id] || app.role !== 'clinician' ? '' : `<button type="button" class="btn-outline-pill" data-ev="share">🔗 ${pl ? 'Udostępnij pacjentowi' : 'Share with patient'}</button>`}
      <button type="button" class="btn-outline-pill" data-ev="print">🖨️ ${pl ? 'Drukuj / PDF' : 'Print / PDF'}</button>
      ${CASES_DATA[c.id] ? '' : `<button type="button" class="btn-outline-pill" data-ev="recheck">🔄 ${pl ? 'Sprawdź w bazach' : 'Check databases'}</button>`}
    </div>
    ${CASES_DATA[c.id] ? '' : provenanceHtml(c, pl, revisionHtml)}`;
  box.hidden = false;
  box.querySelector('[data-ev="details"]')?.addEventListener('click', () => {
    app.setLevel3Expanded(true);
    document.getElementById('level3-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  box.querySelector('[data-ev="recheck"]')?.addEventListener('click', () => document.getElementById('btn-live-check')?.click());
  box.querySelector('[data-ev="share"]')?.addEventListener('click', () => document.getElementById('btn-share-patient')?.click());
  box.querySelector('[data-ev="print"]')?.addEventListener('click', () => document.getElementById('btn-print-report')?.click());
  box.querySelector('[data-ev="translate"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    let code = '';
    try { code = localStorage.getItem(AI_CODE_KEY) || ''; } catch (err) { /* storage blocked */ }
    if (!code) { btn.textContent = pl ? 'Brak zapisanego kodu AI — wykonaj najpierw analizę AI' : 'No saved AI code — run an AI analysis first'; return; }
    btn.disabled = true;
    btn.textContent = pl ? 'Tłumaczenie… (do 2–3 min)' : 'Translating… (up to 2–3 min)';
    try {
      await translateCaseToEnglish(c, code);
      c.meta = { ...(c.meta || {}), translatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') };
      if (app.onCaseAnalyzed && !CASES_DATA[c.id]) app.onCaseAnalyzed(c); // save + re-render
      else app.renderActiveCase();
      // show the result at once: switch the report to English (PL / EN switch in the top bar goes back)
      app.setLanguage('en');
      const head = document.getElementById('gc-evidence');
      if (head) head.insertAdjacentHTML('afterbegin', '<div class="gc-ev-ok" role="status">✓ The report has been translated into English. Use PL / EN in the top bar to switch languages.</div>');
    } catch (err) {
      btn.disabled = false;
      btn.textContent = `${pl ? 'Tłumaczenie nie powiodło się' : 'Translation failed'} (${err.code || 'error'})`;
    }
  });
  box.querySelector('[data-ev="undo-revision"]')?.addEventListener('click', () => {
    undoRevision(c);
    if (app.onCaseAnalyzed && !CASES_DATA[c.id]) app.onCaseAnalyzed(c); // save + re-render
    else app.renderActiveCase();
  });
  box.querySelector('[data-ev="review"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    // paid per use: the cost is confirmed at the moment of the decision, not shown on the card all the time
    if (!window.confirm(pl ? 'Panel trzech recenzentów AI (Claude Opus) kosztuje ok. 0,10–0,30 USD za przypadek (powtórka tego samego raportu jest bezpłatna). Uruchomić recenzję?' : 'The three-reviewer AI panel (Claude Opus) costs about USD 0.10–0.30 per case (repeating the same report is free). Run the review?')) return;
    btn.disabled = true;
    btn.textContent = pl ? 'Recenzja w toku… (do 1–2 min)' : 'Reviewing… (up to 1–2 min)';
    c.review = await requestReview(c);
    if (app.onCaseAnalyzed && !CASES_DATA[c.id]) app.onCaseAnalyzed(c); // save + re-render
    else app.renderEvidenceSummary();
  });
}

/**
 * „Metryczka raportu”: which app version made the report, who wrote each part (AI / app rules / fallback),
 * what was filled in, which databases answered and when, translation and review. Built from c.meta and c.live.
 */
export function provenanceHtml(c, pl, revisionHtml = '') {
  const e = escapeHtml;
  const m = c.meta || {};
  const live = c.live || {};
  const yes = pl ? 'tak' : 'yes';
  const no = pl ? 'nie' : 'no';
  const ok = (v) => `<span class="gc-meta-ok">✓</span> ${v}`;
  const bad = (v) => `<span class="gc-meta-bad">✗</span> ${v}`;
  const na = (v) => `<span class="gc-meta-na">–</span> ${v}`;
  const GAP = { q2Analysis: pl ? 'uzasadnienie (Poziom 2)' : 'reasoning (Level 2)', pedigreeMembers: pl ? 'rodowód' : 'pedigree', patientReport: pl ? 'tekst dla pacjenta' : 'patient text' };
  const FALLBACK = { no_credits: pl ? 'brak środków na koncie Gemini' : 'no Gemini credits', upstream: pl ? 'błąd silnika AI' : 'AI engine error', bad_output: pl ? 'nieczytelna odpowiedź' : 'unreadable answer', truncated: pl ? 'ucięta odpowiedź' : 'cut-off answer', empty_output: pl ? 'pusta odpowiedź' : 'empty answer', busy: pl ? 'model przeciążony' : 'model overloaded', network: pl ? 'brak połączenia' : 'no connection', limit: pl ? 'limit dzienny' : 'daily limit', timeout: pl ? 'przekroczony czas' : 'timeout', blocked: pl ? 'odpowiedź zablokowana' : 'answer blocked' };
  const rows = [];
  const add = (k, v) => rows.push(`<dt>${k}</dt><dd>${v}</dd>`);

  // origin
  add(pl ? 'Wersja aplikacji' : 'App version', m.appVersion ? `${e(m.appVersion)}${m.dbCheckVersion && m.dbCheckVersion !== m.appVersion ? ` · ${pl ? 'bazy sprawdzone wersją' : 'databases checked with'} ${e(m.dbCheckVersion)}` : ''}` : (pl ? 'nieznana (przypadek sprzed metryczki)' : 'unknown (case made before this record)'));
  if (m.createdAt) add(pl ? 'Utworzono' : 'Created', `${e(m.createdAt)} UTC`);
  const src = c.analysisSource === 'ai'
    ? `${pl ? 'AI' : 'AI'}${m.aiModel ? ` (${e(m.aiModel)})` : ''}`
    : m.path === 'ai-fallback'
      ? `${pl ? 'reguły aplikacji — AI nie odpowiedziało poprawnie' : 'app rules — the AI did not answer correctly'} (${e(FALLBACK[m.aiFallback] || m.aiFallback || '?')})`
      : (pl ? 'reguły aplikacji (analiza lokalna, bez AI)' : 'app rules (local analysis, no AI)');
  add(pl ? 'Tekst raportu' : 'Report text', src);
  if (c.analysisSource === 'ai') {
    const gaps = (m.aiIncomplete || c.aiIncomplete || []).filter((g) => g !== 'pedigreeMembers');
    add(pl ? 'Odpowiedź AI' : 'AI answer', [
      m.aiTruncated ? bad(pl ? 'ucięta (limit długości)' : 'cut off (length limit)') : ok(pl ? 'pełna' : 'complete'),
      gaps.length ? `${pl ? 'uzupełnione regułami' : 'filled by rules'}: ${gaps.map((g) => GAP[g] || g).join(', ')}` : ''
    ].filter(Boolean).join(' · '));
  }
  add(pl ? 'Rodowód i plan rodziny' : 'Pedigree & family plan', pl ? 'reguły aplikacji + dane z baz' : 'app rules + database data');
  if (m.input) add(pl ? 'Wejście' : 'Input', { text: pl ? 'tekst (wklejony lub z PDF)' : 'text (pasted or from PDF)', 'photo-ocr': pl ? 'zdjęcie → tekst (OCR w przeglądarce)' : 'photo → text (OCR in the browser)', image: pl ? 'zdjęcie' : 'photo' }[m.input] || e(m.input));

  // databases
  if (live.checkedAt) {
    const db = [];
    if (live.kind === 'small') {
      db.push(live.vep ? ok('Ensembl VEP') : bad(`Ensembl VEP${live.vepError ? ` (${e(String(live.vepError).slice(0, 60))})` : ''}`));
      const hc = live.hgvsCheck?.status;
      const partial = live.hgvsCheck?.partial;
      db.push(hc === 'invalid' ? bad(pl ? 'zapis wariantu: błędny' : 'variant notation: invalid')
        : (hc === 'valid' || hc === 'corrected') && !partial ? ok(`VariantValidator${hc === 'corrected' ? (pl ? ' (zapis poprawiony)' : ' (notation corrected)') : ''}`)
        : (hc === 'valid' || hc === 'corrected') ? na(pl ? 'VariantValidator nie odpowiedział — zapis sprawdzony przez Ensembl VEP' : 'VariantValidator did not answer — notation checked by Ensembl VEP')
        : na(pl ? 'VariantValidator: brak odpowiedzi' : 'VariantValidator: no answer'));
      db.push(live.clinvarError ? bad(`ClinVar (${pl ? 'błąd' : 'error'})`) : live.clinvar ? ok(`ClinVar ${e(live.clinvar.accession || '')} — ${live.clinvar.matchedBy === 'position' ? (pl ? 'dopasowanie po pozycji genomowej' : 'matched by genomic position') : (pl ? 'dopasowanie po zapisie HGVS' : 'matched by HGVS notation')}`) : na(pl ? 'ClinVar: nie znaleziono' : 'ClinVar: not found'));
      db.push(live.gnomadError ? bad('gnomAD') : live.gnomad ? ok(`gnomAD${live.gnomad.found ? '' : (pl ? ' (brak w bazie)' : ' (absent)')}`) : na('gnomAD'));
    } else if (live.kind === 'cnv') {
      db.push(ok(`Ensembl (${e(live.assembly || '')}${live.assemblyInferred ? (pl ? ', wywnioskowany' : ', inferred') : ''})`));
      db.push(live.clinvarError ? bad('ClinVar CNV') : ok(`ClinVar CNV (${live.clinvar?.count ?? 0})`));
      db.push(na(pl ? 'gnomAD-SV: nie sprawdzany' : 'gnomAD-SV: not checked'));
    } else if (live.kind === 'error') {
      db.push(bad(`${pl ? 'błąd połączenia' : 'connection error'} (${e(String(live.error || '').slice(0, 60))})`));
    } else {
      db.push(na(pl ? 'brak wariantu do sprawdzenia' : 'no variant to check'));
    }
    db.push(live.omimError ? bad('OMIM / Monarch') : Array.isArray(live.omim) && live.omim.length ? ok('OMIM / Monarch') : na('OMIM'));
    db.push(live.clingen ? ok(`ClinGen (${pl ? 'kopia z' : 'snapshot'} ${e(live.clingen.created || '—')})`) : na('ClinGen'));
    add(`${pl ? 'Bazy' : 'Databases'} (${e(live.checkedAt)} UTC)`, db.join('<br>'));
  } else {
    add(pl ? 'Bazy' : 'Databases', na(pl ? 'nie sprawdzono' : 'not checked'));
  }

  // afterwards
  const translated = c.analysisSource === 'ai' ? (m.translatedAt ? ok(`AI (${e(m.translatedAt)} UTC)`) : na(pl ? 'nieprzetłumaczony tekst AI' : 'AI text not translated')) : ok(pl ? 'reguły aplikacji' : 'app rules');
  add(pl ? 'Wersja angielska' : 'English version', translated);
  add(pl ? 'Korekta przed pokazaniem' : 'Correction before showing', c.revision ? (c.revision.error ? bad(e(c.revision.error)) : `${ok(`Claude Opus 5.5 (${e(c.revision.at || '')} UTC)`)} · ${c.revision.changes.length} ${pl ? 'zmian' : 'changes'}${c.revision.undone ? (pl ? ' · cofnięta' : ' · undone') : ''}`) : no);
  add(pl ? 'Recenzja AI' : 'AI review', c.review && !c.review.error ? `${e(c.review.at || '')}${c.review.stale ? ` (${pl ? 'nieaktualna' : 'stale'})` : ''}` : no);
  return `<details class="gc-meta"><summary>🧾 ${pl ? 'Metryczka raportu — skąd pochodzi każda część' : 'Report record — where each part comes from'}</summary><dl>${rows.join('')}</dl>${revisionHtml}</details>`;
}
