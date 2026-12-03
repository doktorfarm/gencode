/**
 * GenCode® — independent review of the report by Claude Opus 5.5 (through the GenCode worker, key stays server-side).
 * Sends ONLY: database facts + the texts of the report + a few kinds of lines from the anonymised lab text (indication,
 * material, method, classification, the lab's recommendation and interpretation — so the reviewer does not take the referral's clinical picture for an AI invention).
 * No file, no personal data fields; the lines go through the personal-data removal again.
 */

import { OMIM_PROXY_URL } from './ai-config.js?v=202612031710';
import { proxyState } from './live-lookup.js?v=202612031710';
import { redactPersonalData } from './file-intake.js?v=202612031710';

const cut = (t, n = 1200) => (typeof t === 'string' ? t.slice(0, n) : t);
const pl = (x) => (x && typeof x === 'object' ? x.pl || x.en || '' : x || '');

const LAB_LINES = { indication: /^\s*(?:wskazani\p{L}*|objawy|wywiad|rozpoznanie kliniczne|cel badania|indication)(?=[\s:.(]|$)/iu, material: /^\s*(?:materiał|material|próbka)(?=[\s:.(]|$)/iu, method: /^\s*(?:metod\p{L}*|method)(?=[\s:.(]|$)/iu, classification: /^\s*(?:klasyfikacja|classification)(?=[\s:.(]|$)/iu, recommendation: /^\s*(?:zaleceni\p{L}*|zalecane|recommendation)(?=[\s:.(]|$)/iu, interpretation: /^\s*(?:interpretacja|interpretation|opis wyniku)(?=[\s:.(]|$)/iu };
// how many following lines a label without its own value may take (the interpretation is a paragraph)
const MORE = { interpretation: 6, recommendation: 3 };
const LONG = { interpretation: 700, recommendation: 400 };
// OCR leaves table rules in front of a label: "|Metoda", "[Wynik", "IMetoda" (a ruled "|" read as "I")
const unrule = (l) => l.replace(/^[\s|[\]]+/, '').replace(/^I(?=\p{Lu}\p{Ll})/u, '');
const isLabel = (l) => Object.values(LAB_LINES).some((re) => re.test(l)) || /^\s*[\p{L} /]{2,40}:/u.test(l);
/**
 * Lines of the laboratory report that state the indication, material, method, class, the lab's interpretation and
 * recommendation (null when none). A label printed alone ("interpretacja:") takes its value from the next lines.
 */
export function labLines(text) {
  const out = {};
  const lines = String(text || '').split(/\n+/).map(unrule);
  lines.forEach((line, i) => {
    // a line may carry two labels ("Materiał: krew. Metoda: NGS") — split at sentence ends
    for (const part of line.split(/(?<=\.)\s+(?=\p{Lu})/u)) {
      for (const [k, re] of Object.entries(LAB_LINES)) {
        if (out[k] || !re.test(part)) continue;
        let t = part.trim();
        const own = t.replace(re, '').replace(/^[^:]*:/, '').replace(/[\s:.\-–]+/g, '');
        const room = MORE[k] || 2;
        // nothing after the label (or a value cut off mid-word at the line end): continue on the next lines
        if (own.length < 3 || (room > 2 && own.length < 60)) {
          for (let j = i + 1, n = 0; j < lines.length && n < room; j++) {
            const nx = lines[j].trim();
            if (!nx) continue;
            if (isLabel(nx)) break;
            t += ' ' + nx;
            n++;
          }
        }
        out[k] = cut(redactPersonalData(t.replace(/\s+/g, ' ')).text, LONG[k] || 300);
      }
    }
  });
  return Object.keys(out).length ? out : null;
}

/** Which facts the reviewer may rely on — all of them come from the live database check. */
function buildFacts(c) {
  const sci = c.scienceAnalysis || {};
  const live = c.live || {};
  const v = c.variant || {};
  return {
    checkedAt: live.checkedAt || null,
    kind: live.kind || 'none',
    variants: (sci.variants || []).map((x) => ({
      gene: x.gene, hgvsc: x.hgvsc, hgvsp: x.hgvsp, transcript: x.transcript, genomicGRCh38: x.vcf, consequence: x.consequence,
      clinvar: x.clinvar ? { accession: x.clinvar.accession, classification: x.clinvar.classification, stars: x.clinvar.stars } : 'nie znaleziono w ClinVar',
      gnomadAF: x.gnomadAF || null, gnomadHomozygotes: x.hom,
      hgvsCheckVariantValidator: x.hgvsCheck ? { status: x.hgvsCheck.status, normalized: x.hgvsCheck.normalized, predictedProtein: x.hgvsCheck.protein, proteinInReport: x.hgvsCheck.labProtein, proteinMismatch: x.hgvsCheck.proteinMismatch, problem: x.hgvsCheck.reason } : null
    })),
    cnv: live.kind === 'cnv'
      ? {
          interval: `chr${live.cnv?.chr}:${live.cnv?.start}-${live.cnv?.end}`, assembly: live.assembly, assemblyInferred: !!live.assemblyInferred,
          genesInRegion: live.genes?.[live.assembly] || [],
          clinvarOverlapping: (live.clinvar?.rows || []).map((r) => ({ accession: r.accession, classification: r.classification, reciprocalOverlap: Math.round((r.overlap || 0) * 100) + '%' }))
        }
      : null,
    clinvarPrimary: sci.clinvar ? { id: sci.clinvar.variationId, significance: cut(sci.clinvar.significance, 300), review: cut(sci.clinvar.stars, 120) } : null,
    gnomadPrimary: sci.gnomad ? sci.gnomad.globalAF : null,
    predictors: sci.predictors ? { lof: !!sci.predictors.lof, rows: sci.predictors.rows } : null,
    clingen: sci.clingen ? {
      snapshot: sci.clingen.created,
      genes: Object.fromEntries(Object.entries(sci.clingen.genes || {}).slice(0, 10).map(([g, e]) => [g, { validity: (e.validity || []).slice(0, 4).map((v) => ({ disease: v.d, moi: v.moi, classification: v.cls })), dosage: e.dosage }])),
      regions: (sci.clingen.regions || []).slice(0, 5).map((r) => ({ id: r.id, name: r.name, hi: r.hi, ts: r.ts })),
      cnvNote: sci.clingenCnvNote || null
    } : null,
    omim: (sci.omim || []).map((r) => ({ gene: r.gene, geneMim: r.geneMim, diseases: (r.phenotypes || []).map((p) => ({ mim: p.mim, name: p.name, inheritance: p.inheritanceEn || p.inheritancePl || 'brak danych' })) })),
    inheritanceDecidedByApp: { text: pl(c.inheritanceMode), source: c.inheritanceSource || null },
    zygosityFromReport: v.germlineLikelihood || null,
    // what the (already anonymised) laboratory report itself says: indication / clinical picture, material, method, class
    fromLaboratoryReport: labLines(c.rawText?.pl),
    variantPhase: c.compoundHet || null,
    caveats: cut(pl(c.integrityAndProvenance?.uncertaintyNote), 1500)
  };
}

/** The texts under review (what the AI / rules wrote). */
function buildReport(c) {
  const v = c.variant || {};
  const pr = c.patientReport || {};
  return {
    writtenBy: c.analysisSource === 'ai' ? 'AI (Gemini)' : 'reguły aplikacji (offline)',
    title: cut(pl(c.title), 300),
    variantAsWritten: { gene: v.gene, hgvs_c: v.hgvs_c, hgvs_p: v.hgvs_p },
    classification: cut(pl(v.classification), 300),
    // what the report shows now; the AI's own original wording is added separately so a disagreement can be flagged
    inheritanceShown: cut(pl(c.inheritanceMode), 400),
    inheritanceOriginallyWrittenByAI: c.analysisSource === 'ai' ? cut(pl(c.inheritanceOriginal), 400) : undefined,
    clinicalConclusion: cut(pl(c.q2Analysis?.verdictBanner), 1500),
    reasoning: (c.q2Analysis?.cards || []).slice(0, 4).map((k) => ({ title: cut(pl(k.title), 200), points: (k.points?.pl || []).slice(0, 6).map((t) => cut(t, 600)) })),
    observedVsInferred: { observed: cut(pl(c.integrityAndProvenance?.observedFinding), 600), inferred: cut(pl(c.integrityAndProvenance?.inferredInterpretation), 600) },
    patient: {
      summary: cut(pl(pr.summary), 1500),
      heredity: cut(pl(pr.hereditaryExplanation), 1000),
      steps: (pr.simpleSteps?.pl || []).slice(0, 6).map((t) => cut(t, 400))
    },
    // "status" is the clinical picture (symptoms), not the genotype; the proband's genotype comes from the laboratory report
    familyPlan: (c.pedigreeMembers || []).slice(0, 10).map((m) => ({ id: m.id, who: cut(pl(m.name) || m.label, 80), proband: m.proband ? true : undefined, genotype: m.proband ? 'wariant potwierdzony w badaniu (wg wyniku)' : undefined, symptoms: m.phenotype, deceased: m.deceased ? true : undefined, condition: cut(pl(m.condition), 160) || undefined, test: cut(pl(m.testMethod), 200), risk: cut(m.riskByScenario?.pending?.risk, 200) }))
  };
}

/** Is the reviewer available (worker deployed, allowed for this page, ANTHROPIC_API_KEY set)? */
export async function reviewAvailable() {
  const h = await proxyState();
  return Boolean(h && h.review && h.allowed !== false);
}

const ROLES = ['kliniczny', 'laboratoryjny', 'pacjent'];
const SEV = { istotne_bledy: 2, uwagi: 1, zgodny: 0 };
const shape = (j) => ({
  verdict: j.verdict,
  summary: String(j.summary || ''),
  issues: (Array.isArray(j.issues) ? j.issues.slice(0, 20) : []).map((i) => ({ severity: i.severity, where: String(i.where || ''), claim: String(i.claim || ''), evidence: String(i.evidence || ''), fix: String(i.fix || '') })),
  cached: !!j.cached,
  usage: j.usage && !j.cached ? { input: +j.usage.input || 0, output: +j.usage.output || 0 } : { input: 0, output: 0 }
});
// Claude Opus 5.5: $4 / 1M input, $20 / 1M output (thinking tokens are billed as output)
const costUsd = (u) => (u.input * 4 + u.output * 20) / 1e6;

/** Panel of three Claude Opus 5.5 reviewers (clinical geneticist, laboratory, patient communication). */
export async function requestReview(c) {
  if (!(await reviewAvailable())) return { error: 'unavailable' };
  // the paid review needs the same access code as the AI analysis (saved after a successful AI run)
  let code = '';
  try { code = localStorage.getItem('gencode_ai_code_v1') || ''; } catch (e) { /* storage blocked */ }
  if (!code) return { error: 'no_code' };
  const body = JSON.stringify({ facts: buildFacts(c), report: buildReport(c), roles: ROLES });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 240000);
  try {
    const r = await fetch(`${OMIM_PROXY_URL.replace(/\/$/, '')}/review`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-access-code': code }, body, signal: ctl.signal });
    const j = await r.json().catch(() => ({ error: 'bad_json' }));
    if (!r.ok) return { error: j.error || `http_${r.status}` };
    const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
    if (!Array.isArray(j.panel)) return { ...shape(j), model: j.model || 'claude-opus-5-5', at }; // older worker: single reviewer
    const panel = j.panel.map((p) => (p.error ? { role: p.role, name: p.name, error: p.error, message: String(p.message || '').slice(0, 160) } : { role: p.role, name: p.name, ...shape(p) }));
    const ok = panel.filter((p) => !p.error);
    const worst = ok.reduce((w, p) => (SEV[p.verdict] > SEV[w] ? p.verdict : w), 'zgodny');
    return {
      panel,
      verdict: ok.length ? worst : 'blad',
      summary: ok.map((p) => `${p.name}: ${p.summary}`).join(' '),
      issues: ok.flatMap((p) => p.issues.map((i) => ({ ...i, role: p.name }))),
      model: j.model || 'claude-opus-5-5',
      cached: ok.length > 0 && ok.every((p) => p.cached),
      costUsd: Math.round(ok.reduce((sum, p) => sum + costUsd(p.usage), 0) * 1000) / 1000,
      at
    };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- review + correction before the report is shown (POST /revise) ---------------- */
const bi = (x) => (x && typeof x === 'object' ? { pl: cut(String(x.pl || ''), 1500), en: cut(String(x.en || ''), 1500) } : { pl: cut(String(x || ''), 1500), en: '' });
const biList = (x, n = 6) => ({ pl: (x?.pl || []).slice(0, n).map((t) => cut(String(t), 600)), en: (x?.en || []).slice(0, n).map((t) => cut(String(t), 600)) });

/** The texts that may be corrected, in both languages (the app's own parts — pedigree, risk numbers — are not sent for rewriting). */
export function buildReviseReport(c) {
  const v = c.variant || {};
  const pr = c.patientReport || {};
  const ip = c.integrityAndProvenance || {};
  return {
    writtenBy: c.analysisSource === 'ai' ? 'AI (Gemini)' : 'reguły aplikacji (offline)',
    variantAsWritten: { gene: v.gene, hgvs_c: v.hgvs_c, hgvs_p: v.hgvs_p },
    inheritanceShown: cut(pl(c.inheritanceMode), 400),
    title: bi(c.title),
    classification: bi(v.classification),
    clinicalConclusion: bi(c.q2Analysis?.verdictBanner),
    reasoning: (c.q2Analysis?.cards || []).slice(0, 4).map((k) => ({ title: bi(k.title), points: biList(k.points) })),
    observed: bi(ip.observedFinding),
    inferred: bi(ip.inferredInterpretation),
    patientSummary: bi(pr.summary),
    patientHeredity: bi(pr.hereditaryExplanation),
    patientSteps: biList(pr.simpleSteps),
    familyPlan: buildReport(c).familyPlan
  };
}

/** Is the review-and-correct step available on the worker? */
export async function reviseAvailable() {
  const h = await proxyState();
  return Boolean(h && h.revise && h.allowed !== false);
}

const okText = (x) => x && typeof x.pl === 'string' && x.pl.trim().length > 1;
const okList = (x) => x && Array.isArray(x.pl) && x.pl.some((t) => String(t).trim());
const DB_POINT = /^Dane z baz \(na żywo/;

/**
 * Puts the corrected texts into the case; keeps what was replaced (c.revision.original) so the doctor can compare.
 * Empty or missing fields keep the original text. Returns the case.
 */
export function applyRevision(c, res) {
  const r = res?.revised;
  if (!r) return c;
  const original = {};
  const put = (key, get, set, val, ok = okText) => {
    if (!ok(val)) return;
    const before = get();
    original[key] = before === undefined ? null : JSON.parse(JSON.stringify(before));
    set({ pl: val.pl, en: val.en || (before && before.en) || '' });
  };
  c.variant ||= {};
  c.q2Analysis ||= {};
  c.integrityAndProvenance ||= {};
  c.patientReport ||= {};
  put('title', () => c.title, (x) => { c.title = x; }, r.title);
  put('classification', () => c.variant.classification, (x) => { c.variant.classification = x; }, r.classification);
  put('verdictBanner', () => c.q2Analysis.verdictBanner, (x) => { c.q2Analysis.verdictBanner = x; }, r.clinicalConclusion);
  put('observed', () => c.integrityAndProvenance.observedFinding, (x) => { c.integrityAndProvenance.observedFinding = x; }, r.observed);
  put('inferred', () => c.integrityAndProvenance.inferredInterpretation, (x) => { c.integrityAndProvenance.inferredInterpretation = x; }, r.inferred);
  put('patientSummary', () => c.patientReport.summary, (x) => { c.patientReport.summary = x; }, r.patientSummary);
  put('patientHeredity', () => c.patientReport.hereditaryExplanation, (x) => { c.patientReport.hereditaryExplanation = x; }, r.patientHeredity);
  put('patientSteps', () => c.patientReport.simpleSteps, (x) => { c.patientReport.simpleSteps = x; }, r.patientSteps, okList);
  const cards = c.q2Analysis.cards || [];
  (Array.isArray(r.reasoning) ? r.reasoning : []).slice(0, Math.min(4, cards.length)).forEach((k, i) => {
    const card = cards[i];
    put(`card${i}.title`, () => card.title, (x) => { card.title = x; }, k?.title);
    if (okList(k?.points)) {
      // the live database sentence is the app's, never the model's: keep it first and unchanged
      const db = (card.points?.pl || []).find((t) => DB_POINT.test(t));
      const dbEn = (card.points?.en || []).find((t) => /^Database data \(live/.test(t));
      const pts = { pl: k.points.pl.filter((t) => !DB_POINT.test(t)), en: (k.points.en || []).filter((t) => !/^Database data \(live/.test(t)) };
      if (db) { pts.pl.unshift(db); if (dbEn) pts.en.unshift(dbEn); }
      put(`card${i}.points`, () => card.points, (x) => { card.points = x; }, pts, okList);
    }
  });
  c.revision = {
    verdict: res.verdict,
    summary: String(res.summary || ''),
    changes: (Array.isArray(res.changes) ? res.changes.slice(0, 30) : []).map((x) => ({ severity: x.severity, perspective: x.perspective, where: String(x.where || ''), before: String(x.before || ''), after: String(x.after || ''), reason: String(x.reason || '') })),
    model: res.model || 'claude-opus-5-5',
    cached: !!res.cached,
    costUsd: res.usage && !res.cached ? Math.round(costUsd({ input: +res.usage.input || 0, output: +res.usage.output || 0 }) * 1000) / 1000 : 0,
    at: new Date().toISOString().slice(0, 16).replace('T', ' '),
    original
  };
  return c;
}

/** Brings back the texts from before the correction (the doctor's choice). */
export function undoRevision(c) {
  const o = c.revision?.original;
  if (!o) return c;
  const set = { title: (x) => { c.title = x; }, classification: (x) => { c.variant.classification = x; }, verdictBanner: (x) => { c.q2Analysis.verdictBanner = x; }, observed: (x) => { c.integrityAndProvenance.observedFinding = x; }, inferred: (x) => { c.integrityAndProvenance.inferredInterpretation = x; }, patientSummary: (x) => { c.patientReport.summary = x; }, patientHeredity: (x) => { c.patientReport.hereditaryExplanation = x; }, patientSteps: (x) => { c.patientReport.simpleSteps = x; } };
  for (const [k, v] of Object.entries(o)) {
    const m = k.match(/^card(\d)\.(title|points)$/);
    if (m) { const card = c.q2Analysis?.cards?.[+m[1]]; if (card) card[m[2]] = v; } else set[k]?.(v);
  }
  c.revision = { ...c.revision, undone: true, original: null };
  return c;
}

/** Review + correction by Claude Opus 5.5. { ok, ...result } or { error }. */
export async function requestRevision(c, { timeoutMs = 240000 } = {}) {
  if (!(await reviseAvailable())) return { error: 'unavailable' };
  let code = '';
  try { code = localStorage.getItem('gencode_ai_code_v1') || ''; } catch (e) { /* storage blocked */ }
  if (!code) return { error: 'no_code' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${OMIM_PROXY_URL.replace(/\/$/, '')}/revise`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-access-code': code }, body: JSON.stringify({ facts: buildFacts(c), report: buildReviseReport(c) }), signal: ctl.signal });
    const j = await r.json().catch(() => ({ error: 'bad_json' }));
    if (!r.ok) return { error: j.error || `http_${r.status}` };
    if (!j.revised) return { error: 'bad_output' };
    return { ok: true, ...j };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}
