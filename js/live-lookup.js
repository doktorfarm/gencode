/**
 * GenCode® — live database lookup (runs in the browser, no API keys).
 *
 * Small variants (gene + c. notation):
 *   Ensembl VEP (GRCh38, MANE)  → genomic position, consequence, MANE transcript, p. notation, rsID, ClinVar VCV
 *   NCBI ClinVar (E-utilities)  → current germline classification, review status (stars), conditions
 *   gnomAD v4 GraphQL           → allele count / number / homozygotes (exomes + genomes)
 * Copy-number variants (coordinates in the text):
 *   Ensembl overlap on GRCh38 AND GRCh37 → which assembly matches the genes named in the report
 *   NCBI ClinVar                         → overlapping copy-number records with reciprocal overlap
 *
 * Every value shown to the user comes from one of these responses; anything not found is reported as
 * "not found" — nothing is guessed. ACMG classification is NOT computed here.
 */

import { OMIM_PROXY_URL } from './ai-config.js?v=202612031742';
import { toEn } from './report-en.js?v=202612031742';

const ENS38 = 'https://rest.ensembl.org';
const ENS37 = 'https://grch37.rest.ensembl.org';
const EUTILS_DIRECT = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
let EUTILS = EUTILS_DIRECT;

/* Optional GenCode worker (OMIM clinical synopsis + NCBI with API key). Checked once per page load. */
let proxyPromise = null;
export function proxyState() {
  if (!OMIM_PROXY_URL) return Promise.resolve(null);
  if (!proxyPromise) {
    proxyPromise = getJson(`${OMIM_PROXY_URL.replace(/\/$/, '')}/health`, {}, 4000)
      .then((h) => {
        // use the worker only if it answers this page (allowed !== false); otherwise keep direct NCBI calls
        if (h && typeof h.omim === 'boolean' && h.allowed !== false) {
          EUTILS = `${OMIM_PROXY_URL.replace(/\/$/, '')}/ncbi`; // NCBI through the worker (higher rate limit with its key)
          return h;
        }
        return null;
      })
      .catch(() => null);
  }
  return proxyPromise;
}
const GNOMAD = 'https://gnomad.broadinstitute.org/api';
const MONARCH = 'https://api-v3.monarchinitiative.org/v3/api';
const VARIANT_VALIDATOR = 'https://rest.variantvalidator.org/VariantValidator/variantvalidator';

async function getJson(url, opts = {}, timeoutMs = 15000, attempt = 0) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (r.status === 429 && attempt < 4) {
      clearTimeout(timer);
      await new Promise((res) => setTimeout(res, 700 * (attempt + 1)));
      return getJson(url, opts, timeoutMs, attempt + 1);
    }
    if (!r.ok && r.status !== 400) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const STARS = (status = '') => {
  const s = status.toLowerCase();
  if (s.includes('practice guideline')) return 4;
  if (s.includes('expert panel')) return 3;
  if (s.includes('multiple submitters, no conflicts')) return 2;
  if (s.includes('single submitter') || s.includes('conflicting')) return 1;
  return 0;
};

/* ---------------- parsing what the case gives us ---------------- */
/**
 * Genomic interval of a CNV in the formats labs (and the AI) use:
 *   arr[GRCh37] 12p12.2p12.1(21007962_21392730)x0      (ISCN microarray, copy number → del/dup)
 *   seq[GRCh37] del(12)(p12.2p12.1) chr12:g.21007962_21392730del
 *   chr12:g.21007962_21392730del / NC_000012.11:g.21007962_21392730del
 *   chr. 12: 21007962–21392730 / chr12:21,007,962-21,392,730 / 12:21007962-21392730
 * Positions must be ≥ 1000 bp apart (so c./p. ranges are never taken for a CNV).
 */
const NC_CHR = { '000023': 'X', '000024': 'Y' };
function parseCoords(text) {
  const num = (x) => +String(x).replace(/[^\d]/g, '');
  const ok = (r) => r && r.end - r.start >= 1000 && r.end - r.start < 3e8 ? r : null;
  let m = text.match(/arr\s*\[\s*(GRCh3[78]|hg1[89])\s*\]\s*(\d{1,2}|X|Y)[pq][\d.]*(?:[pq][\d.]*)?\s*\(\s*([\d,]+)\s*[_\-–]\s*([\d,]+)\s*\)\s*x\s*(\d)/i);
  if (m) {
    const asm = /37|19/.test(m[1]) ? 'GRCh37' : 'GRCh38';
    const r = ok({ chr: m[2].toUpperCase(), start: num(m[3]), end: num(m[4]), copies: +m[5], asm });
    if (r) return r;
  }
  m = text.match(/NC_0+(\d{1,2}|00002[34])\.(\d+)\s*:\s*g\.\s*([\d,]+)_([\d,]+)/i);
  if (m) {
    const chr = NC_CHR[m[1].padStart(6, '0')] || String(+m[1]);
    const r = ok({ chr, start: num(m[3]), end: num(m[4]) });
    if (r) return r;
  }
  m = text.match(/chr\.?\s*(\d{1,2}|X|Y)\s*:?\s*g\.\s*([\d,]+)_([\d,]+)/i);
  if (m) {
    const r = ok({ chr: m[1].toUpperCase(), start: num(m[2]), end: num(m[3]) });
    if (r) return r;
  }
  m = text.match(/chr\.?\s*(\d{1,2}|X|Y)\s*:\s*([\d\s.,]+?)\s*[–\-_]\s*([\d\s.,]*\d)/i);
  if (m) {
    const r = ok({ chr: m[1].toUpperCase(), start: num(m[2]), end: num(m[3]) });
    if (r) return r;
  }
  m = text.match(/(?<![\w.])(\d{1,2}|X|Y)\s*:\s*(\d[\d,]{5,})\s*[–\-_]\s*(\d[\d,]{5,})/);
  if (m) return ok({ chr: m[1].toUpperCase(), start: num(m[2]), end: num(m[3]) });
  return null;
}

function parseTarget(c) {
  const v = c.variant || {};
  const genes = String(v.gene || '')
    .split(/\s*\/\s*|\s*,\s*/)
    .map((g) => g.trim().toUpperCase())
    .filter((g) => /^[A-Z][A-Z0-9-]{1,14}$/.test(g) && !['GEN', 'LOCUS', 'GENE', 'BRAK', 'KARIOTYP'].includes(g));
  const pick = (x) => (x && typeof x === 'object' ? x.pl || x.en : x);
  const blob = [v.hgvs_c, v.hgvs_p, v.genomic_grch38, v.transcript, v.rsid, pick(v.consequence), c.rawText?.pl, c.rawText?.en]
    .filter(Boolean)
    .join(' \n ');
  const raw = [c.rawText?.pl, c.rawText?.en].filter(Boolean).join(' \n ');
  const norm = (x) => x.replace(/(del|dup)[ACGT]+$/i, '$1');
  // every c. notation in the report (a change type is required, so prose ranges like "c.100–200" are ignored)
  const found = [];
  const addC = (x, at) => { const n = norm(x); if (!found.some((f) => f.n.toLowerCase() === n.toLowerCase())) found.push({ raw: x, n, at }); };
  for (const m of raw.matchAll(/c\.[0-9_+*\-]+(?:del|dup|ins|[ACGTacgt]>[ACGTacgt])[A-Za-z0-9]*/g)) addC(m[0], m.index);
  const fieldC = (String(v.hgvs_c || '').match(/c\.[0-9_+*\-]+[A-Za-z0-9>_]*/) || [])[0];
  if (fieldC && !found.some((f) => f.n.toLowerCase() === norm(fieldC).toLowerCase())) found.unshift({ raw: fieldC, n: norm(fieldC), at: raw.toLowerCase().indexOf(fieldC.toLowerCase()) });
  if (!found.length) {
    const bc = (blob.match(/c\.[0-9_+*\-]+(?:del|dup|ins|[ACGT]>[ACGT])[A-Za-z0-9]*/) || [])[0];
    if (bc) found.push({ raw: bc, n: norm(bc), at: -1 });
  }
  // gene / transcript written right before one c. notation (panel reports list many)
  const contextAt = (at) => {
    let g0 = genes.length === 1 ? genes[0] : '';
    let nm0 = '';
    if (at < 0) return { gene: g0, nm: (String(v.transcript || '').match(/\bNM_\d+(?:\.\d+)?/) || [])[0] || '' };
    const before = raw.slice(Math.max(0, at - 160), at);
    let best = -1;
    for (const g of genes) {
      const re = new RegExp(`(^|[^A-Z0-9])${g.replace(/[-]/g, '\\-')}(?![A-Z0-9])`, 'gi');
      let m;
      while ((m = re.exec(before))) if (m.index > best) { best = m.index; g0 = g; }
    }
    // a gene from an earlier list / sentence ("Panel: BRCA1, BRCA2. Wynik: … c.x") is not tied to the variant
    if (g0 && best >= 0) {
      const between = before.slice(best + 1 + g0.length);
      // "BRCA2: c.…" / "BRCA2 NM_…: c.…" — a colon right after the gene or its transcript still ties them together
      const btw = between.replace(/NM_\d+\.\d+/g, 'NM').replace(/[cp]\.\S+/g, 'x').replace(/^\s*(?:\(?\s*NM\s*\)?)?\s*:?\s*/, '');
      if (/[.;:]\s|,|\n/.test(btw)) g0 = genes.length === 1 ? genes[0] : '';
    }
    const nms = [...before.matchAll(/\bNM_\d+(?:\.\d+)?/g)];
    if (nms.length) nm0 = nms[nms.length - 1][0];
    if (nm0 && nms[nms.length - 1].index < best) nm0 = '';
    return { gene: g0, nm: nm0 };
  };
  const starts = found.map((f) => f.at).filter((a) => a >= 0).sort((a, b) => a - b);
  const labPAt = (at) => {
    if (at < 0) return '';
    const next = starts.find((a) => a > at);
    const seg = raw.slice(at, Math.min(at + 90, next ?? Infinity));
    return (seg.match(/p\.\(?[A-Z][a-z]{2}\d+[A-Za-z*=]*\d*\)?/) || [''])[0];
  };
  const variants = found.slice(0, 4).map((f) => ({ hgvsC: f.n, ...contextAt(f.at), labP: labPAt(f.at) || (found.length === 1 ? String(v.hgvs_p || '') : '') }));
  // a later variant with no gene of its own inherits the previous one ("CFTR c.1521_1523del oraz c.350G>A")
  for (let i = 1; i < variants.length; i++) if (!variants[i].gene && !variants[i].nm && variants[i - 1].gene && found[i].at > found[i - 1].at && found[i].at - found[i - 1].at < 120) variants[i].gene = variants[i - 1].gene;
  const hgvsNorm = variants[0]?.hgvsC;
  let gene = variants[0]?.gene || '';
  let nm = variants[0]?.nm || '';
  if (!nm && genes.length <= 1) nm = (blob.match(/\bNM_\d+(?:\.\d+)?/) || [])[0] || '';
  const coord = parseCoords(blob);
  const isDup = /duplikacj|duplication|copy number gain|\bdup\b/i.test(blob) && !/delecj|deletion/i.test(blob);
  // only the laboratory's own text may state the assembly (fields written by an earlier live check must not)
  const asmHint = /GRCh37|hg19/i.test(raw) ? 'GRCh37' : /GRCh38|hg38/i.test(raw) ? 'GRCh38' : coord?.asm || null;
  return {
    genes,
    gene,
    hgvsC: hgvsNorm,
    nm,
    variants,
    cnv: coord ? { chr: coord.chr, start: coord.start, end: coord.end, isDup: coord.copies !== undefined ? coord.copies > 2 : isDup } : null,
    asmHint,
    cnvWords: !coord && /delecj|duplikacj|deletion|duplication|CNV|copy number|\bdel\(|\bdup\(/i.test(blob)
  };
}

/* ---------------- ClinVar ---------------- */
/** NCBI E-utilities call; if the GenCode worker refuses (403/5xx), fall back to NCBI directly for the rest of the session. */
async function eutils(path) {
  try {
    return await getJson(`${EUTILS}/${path}`);
  } catch (e) {
    if (EUTILS === EUTILS_DIRECT) throw e;
    EUTILS = EUTILS_DIRECT;
    return getJson(`${EUTILS}/${path}`);
  }
}

async function clinvarSummaries(ids) {
  if (!ids.length) return [];
  const j = await eutils(`esummary.fcgi?db=clinvar&retmode=json&id=${ids.join(',')}`);
  return (j.result?.uids || []).map((id) => j.result[id]).filter(Boolean);
}
async function clinvarSearch(term, retmax = 5) {
  const j = await eutils(`esearch.fcgi?db=clinvar&retmode=json&retmax=${retmax}&term=${encodeURIComponent(term)}`);
  return { count: +(j.esearchresult?.count || 0), ids: j.esearchresult?.idlist || [] };
}
const clinvarRecord = (x) => {
  const g = x.germline_classification || {};
  return {
    accession: x.accession,
    title: x.title,
    classification: g.description || '—',
    reviewStatus: g.review_status || '',
    stars: STARS(g.review_status),
    lastEvaluated: (g.last_evaluated || '').slice(0, 10).replace(/\//g, '-'),
    conditions: (g.trait_set || []).map((t) => t.trait_name).filter((n) => n && !/not provided|not specified/i.test(n)).slice(0, 4),
    url: x.accession ? `https://www.ncbi.nlm.nih.gov/clinvar/variation/${String(x.accession).replace(/^VCV0*/, '')}/` : ''
  };
};

/** ClinVar canonical SPDI "NC_000001.11:8358216:DEL:INS" (0-based) → VCF-like "1-8358217-DEL-INS" (GRCh38). */
function spdiToVcf(spdi) {
  const m = /^NC_0000(\d\d)\.\d+:(\d+):([ACGTN]*):([ACGTN]*)$/.exec(spdi || '');
  if (!m) return null;
  const chr = { 23: 'X', 24: 'Y' }[+m[1]] || String(+m[1]);
  if (!m[3] || !m[4]) return null; // pure insertion/deletion without context: not comparable this way
  return `${chr}-${+m[2] + 1}-${m[3]}-${m[4]}`;
}

/**
 * A plain deletion/insertion SPDI (empty INS or DEL, already left-justified by ClinVar) against our left-normalised VCF:
 * true / false; null when the SPDI has context on both sides (then it is normalised with the sequence instead).
 */
function spdiPlainMatch(spdi, vcf) {
  const s = /^NC_0000(\d\d)\.\d+:(\d+):([ACGTN]*):([ACGTN]*)$/.exec(spdi || '');
  const v = /^(\w+)-(\d+)-([ACGTN]+)-([ACGTN]+)$/.exec(vcf || '');
  if (!s || !v) return false;
  if (s[3] && s[4]) return null;
  const chr = { 23: 'X', 24: 'Y' }[+s[1]] || String(+s[1]);
  if (chr !== v[1] || +s[2] !== +v[2]) return false;
  return s[4] === '' ? v[4].length === 1 && v[3].slice(1) === s[3] : v[3].length === 1 && v[4].slice(1) === s[4];
}

/** Deletion / duplication / insertion described by a left-normalised VCF string: chr, deleted range and length. */
function indelSpan(vcf) {
  const m = /^(\w+)-(\d+)-([ACGTN]+)-([ACGTN]+)$/.exec(vcf || '');
  if (!m) return null;
  const [, chr, p, ref, alt] = m;
  if (ref.length === alt.length) return null;
  const pos = +p;
  if (ref.length > alt.length) return { chr, kind: 'del', start: pos + alt.length, end: pos + ref.length - 1, len: ref.length - alt.length, seq: ref.slice(alt.length) };
  return { chr, kind: 'ins', start: pos, end: pos + 1, len: alt.length - ref.length, seq: alt.slice(ref.length) };
}
/**
 * Same indel in a ClinVar record: same chromosome, same type, same length, and positions within the stretch where the
 * change can slide (a repeat of the deleted/inserted sequence). ClinVar's own GRCh38 location is used.
 */
function sameIndel(x, span) {
  const loc = (x.variation_set?.[0]?.variation_loc || []).find((l) => l.assembly_name === 'GRCh38');
  if (!loc || String(loc.chr) !== String(span.chr)) return false;
  const vt = String(x.variation_set?.[0]?.variant_type || x.obj_type || '').toLowerCase();
  const title = String(x.title || '');
  const isDel = /deletion/.test(vt) || /del(?![a-z])/i.test(title) || /\[\d+\]/.test(title);
  const isDup = /duplication|insertion/.test(vt) || /dup|ins/i.test(title);
  if (span.kind === 'del' && !isDel) return false;
  if (span.kind === 'ins' && !isDup) return false;
  const start = +loc.start, stop = +loc.stop;
  // repeat notation c.NNN(SEQ)[k]: ClinVar's location is the deleted unit — length must match the unit
  const rep = /c\.\d+([ACGT]+)\[(\d+)\]/i.exec(title);
  const lenCv = span.kind === 'del' ? (rep ? rep[1].length : stop - start + 1) : (rep ? rep[1].length : span.len);
  if (lenCv !== span.len) return false;
  return Math.abs(start - span.start) <= Math.max(span.len * 3, 10);
}

/* ---------------- VCF left-normalisation (VEP shifts indels 3', gnomAD/ClinVar store them 5') ---------------- */
async function leftNormalize(vcf) {
  const m = /^(\w+)-(\d+)-([ACGTN]+)-([ACGTN]+)$/.exec(vcf || '');
  if (!m) return vcf;
  let [, chr, pos, ref, alt] = m;
  pos = +pos;
  if (ref.length === alt.length) return vcf; // SNV/MNV: nothing to shift
  const W = 200;
  const from = Math.max(1, pos - W);
  const j = await getJson(`${ENS38}/sequence/region/human/${chr}:${from}..${pos + ref.length}:1?content-type=application/json`);
  const seq = (j.seq || '').toUpperCase();
  const at = (p) => seq[p - from]; // 1-based genomic position -> base
  for (let guard = 0; guard < W; guard++) {
    if (ref.length && alt.length && ref.at(-1) === alt.at(-1)) {
      ref = ref.slice(0, -1);
      alt = alt.slice(0, -1);
    } else if (!ref.length || !alt.length) {
      pos -= 1;
      const b = at(pos);
      if (!b) break;
      ref = b + ref;
      alt = b + alt;
    } else break;
  }
  while (ref.length > 1 && alt.length > 1 && ref[0] === alt[0]) {
    ref = ref.slice(1);
    alt = alt.slice(1);
    pos += 1;
  }
  return `${chr}-${pos}-${ref}-${alt}`;
}

/* ---------------- in-silico predictors (Ensembl VEP plugins, no key) ----------------
 * Thresholds: REVEL / CADD — ClinGen SVI calibration (Pejaver et al., AJHG 2022);
 * SpliceAI — ClinGen SVI splicing (Walker et al., AJHG 2023); AlphaMissense — model's own classes.
 * Shown as evidence only (PP3/BP4 strength suggestion), never as a classification.
 */
function shapePredictors(tc) {
  if (!tc) return null;
  const out = {};
  const am = tc.alphamissense;
  if (am && typeof am.am_pathogenicity === 'number') out.alphaMissense = { score: am.am_pathogenicity, cls: am.am_class };
  if (typeof tc.revel === 'number') out.revel = tc.revel;
  if (typeof tc.cadd_phred === 'number') out.cadd = tc.cadd_phred;
  if (tc.spliceai && typeof tc.spliceai === 'object') {
    const ds = ['DS_AG', 'DS_AL', 'DS_DG', 'DS_DL'].map((k) => +tc.spliceai[k] || 0);
    out.spliceAI = Math.max(...ds);
  }
  if (tc.sift_prediction) out.sift = { pred: tc.sift_prediction, score: tc.sift_score };
  if (tc.polyphen_prediction) out.polyphen = { pred: tc.polyphen_prediction, score: tc.polyphen_score };
  return Object.keys(out).length ? out : null;
}
function predictorEvidence(p) {
  const rows = [];
  const lvl = (code, strength) => ({ code, strength });
  if (p.revel !== undefined) {
    const r = p.revel;
    const e = r >= 0.932 ? lvl('PP3', 'silne') : r >= 0.773 ? lvl('PP3', 'umiarkowane') : r >= 0.644 ? lvl('PP3', 'wspierające')
      : r <= 0.016 ? lvl('BP4', 'silne') : r <= 0.183 ? lvl('BP4', 'umiarkowane') : r <= 0.29 ? lvl('BP4', 'wspierające') : null;
    rows.push({ name: 'REVEL', value: r.toFixed(3), evidence: e });
  }
  if (p.cadd !== undefined) {
    const c = p.cadd;
    const e = c >= 28.1 ? lvl('PP3', 'umiarkowane') : c >= 25.3 ? lvl('PP3', 'wspierające') : c <= 17.3 ? lvl('BP4', 'umiarkowane') : c <= 22.7 ? lvl('BP4', 'wspierające') : null;
    rows.push({ name: 'CADD (phred)', value: c.toFixed(1), evidence: e });
  }
  if (p.alphaMissense) {
    const a = p.alphaMissense;
    rows.push({ name: 'AlphaMissense', value: `${a.score.toFixed(3)} (${String(a.cls || '').replace('_', ' ')})`, evidence: null });
  }
  if (p.spliceAI !== undefined) {
    const d = p.spliceAI;
    rows.push({ name: 'SpliceAI (maks. Δ)', value: d.toFixed(2), evidence: d >= 0.2 ? lvl('PP3', 'wspierające (splicing)') : d <= 0.1 ? lvl('BP4', 'wspierające (splicing)') : null });
  }
  if (p.sift) rows.push({ name: 'SIFT', value: `${p.sift.pred}${p.sift.score !== undefined ? ` (${p.sift.score})` : ''}`, evidence: null });
  if (p.polyphen) rows.push({ name: 'PolyPhen-2', value: `${p.polyphen.pred}${p.polyphen.score !== undefined ? ` (${p.polyphen.score})` : ''}`, evidence: null });
  return rows;
}

const pOf = (t) => String(t || '').replace(/^.*?p\./, 'p.').replace(/[()]/g, '').replace(/\*/g, 'Ter').replace(/fsTer\d+$/, 'fs').replace(/fs\d*$/, 'fs').trim();
const proteinDiffers = (lab, predicted) => Boolean(lab && predicted && /^p\./.test(lab) && pOf(lab) !== pOf(predicted));

/** VariantValidator when it answered; otherwise Ensembl VEP's own reference check (fast, always available). */
function combineChecks(vv, out, labProtein = '') {
  const vepMismatch = /does not match reference allele/i.test(out.vepError || '');
  if (vv && vv.status !== 'error') return vv;
  if (vepMismatch) {
    const m = String(out.vepError).match(/\((\w+)\) does not match reference allele given by HGVS notation .*?\((\w+)\)/);
    return { status: 'invalid', input: out.query, reason: m ? `zasada referencyjna to ${m[1]}, a w zapisie podano ${m[2]}` : 'zasada referencyjna nie zgadza się z zapisem', source: 'Ensembl VEP' };
  }
  if (out.vep) {
    const c = (out.vep.hgvsc || '').split(':')[1];
    const protein = out.vep.hgvsp || '';
    const changed = c && c.replace(/(del|dup)[ACGT]+$/i, '$1') !== String(out.query.split(':')[1] || '').replace(/(del|dup)[ACGT]+$/i, '$1');
    return { status: changed ? 'corrected' : 'valid', input: out.query, normalized: `${out.vep.transcript || out.query.split(':')[0]}:${c || out.query.split(':')[1]}`, protein, labProtein, proteinMismatch: proteinDiffers(labProtein, protein), partial: true, source: 'Ensembl VEP (VariantValidator nie odpowiedział)' };
  }
  return vv || { status: 'error', input: out.query, reason: 'brak odpowiedzi' };
}

const labProteinFor = (t) => (t.labP && /^p\./.test(t.labP) ? t.labP : '');

/* ---------------- HGVS check (VariantValidator, no key) ----------------
 * Confirms that the c. notation exists on the transcript and matches the reference sequence, normalises it
 * (3' rule, redundant bases) and predicts the protein change. A reference mismatch usually means a typo / OCR error.
 */
async function validateHgvs(query, labProtein) {
  const url = `${VARIANT_VALIDATOR}/GRCh38/${encodeURIComponent(query)}/mane_select?content-type=application/json`;
  try {
    const j = await getJson(url, {}, 12000); // the public server is sometimes very slow — VEP covers the basics
    const entry = Object.entries(j || {}).find(([k, v]) => v && typeof v === 'object' && v.hgvs_transcript_variant);
    const warnAll = Object.values(j || {}).flatMap((v) => (v && Array.isArray(v.validation_warnings) ? v.validation_warnings : []));
    const meaningful = warnAll.filter((w) => !/^Lovd/i.test(w) && !/InvalidReferenceError: HGVS variant nomenclature does not allow the use of a gene symbol/.test(w));
    if (!entry) {
      const mismatch = meaningful.find((w) => /ReferenceMismatch|does not agree with reference/i.test(w));
      return { status: 'invalid', input: query, reason: (mismatch || meaningful[0] || 'nie rozpoznano zapisu').replace(/^\w+Error:\s*/, '').slice(0, 300) };
    }
    const v = entry[1];
    const normalized = v.hgvs_transcript_variant;
    const protein = v.hgvs_predicted_protein_consequence?.tlr || '';
    const corrected = meaningful.some((w) => /automapped|Removing redundant|normali[sz]ed/i.test(w)) || normalized.split(':')[1] !== query.split(':')[1];
    // does the protein change written in the report agree with the predicted one?
    const proteinMismatch = proteinDiffers(labProtein, protein);
    return {
      status: corrected ? 'corrected' : 'valid',
      input: query,
      normalized,
      gene: v.gene_symbol || '',
      protein,
      labProtein: labProtein || '',
      proteinMismatch,
      notes: meaningful.filter((w) => !/^VariantSyntaxError: Removing redundant/.test(w)).map((w) => w.replace(/^\w+Error:\s*/, '').slice(0, 200)).slice(0, 3)
    };
  } catch (e) {
    return { status: 'error', input: query, reason: String(e.message || e) };
  }
}

/* ---------------- small variant ---------------- */
async function lookupSmallVariant(t, progress, geneOverride) {
  const gene = geneOverride || t.gene || t.genes[0];
  const out = { kind: 'small', query: `${(!geneOverride && t.nm) || gene}:${t.hgvsC}` };
  progress('Ensembl VEP + VariantValidator');
  const vvPromise = validateHgvs(out.query, labProteinFor(t));
  const vepUrl = `${ENS38}/vep/human/hgvs/${encodeURIComponent(out.query)}?content-type=application/json&vcf_string=1&af_gnomade=1&af_gnomadg=1&mane=1&hgvs=1&pick=1&AlphaMissense=1&REVEL=1&CADD=1&SpliceAI=1`;
  let vep;
  try {
    vep = await getJson(vepUrl, {}, 20000);
  } catch (e) {
    out.vepError = String(e.message || e);
  }
  if (Array.isArray(vep) && vep[0]) {
    const r = vep[0];
    const tc = (r.transcript_consequences || [])[0] || {};
    const allele = tc.variant_allele;
    const colo = (r.colocated_variants || []).filter((cv) => cv.id);
    const withFreq = colo.find((cv) => cv.frequencies && allele && cv.frequencies[allele]);
    const rs = colo.find((cv) => /^rs/.test(cv.id));
    const vcvs = [...new Set(colo.flatMap((cv) => cv.var_synonyms?.ClinVar || []).filter((s) => /^VCV/.test(s)))];
    out.vep = {
      assembly: r.assembly_name,
      vcf: r.vcf_string,
      consequence: r.most_severe_consequence,
      impact: tc.impact,
      transcript: tc.mane_select || tc.transcript_id,
      hgvsc: tc.hgvsc,
      hgvsp: tc.hgvsp ? decodeURIComponent(tc.hgvsp.split(':')[1] || '') : '',
      rsid: rs?.id || '',
      vcvs,
      gene: tc.gene_symbol || '',
      freqVep: withFreq ? { exome: withFreq.frequencies[allele].gnomade, genome: withFreq.frequencies[allele].gnomadg } : null,
      predictors: shapePredictors(tc)
    };
  } else if (vep && vep.error) {
    out.vepError = vep.error;
  }

  // ClinVar: candidates = every VCV co-located per VEP (an rsID can cover several alleles/haplotypes)
  // + a gene/notation search. Only a record whose own HGVS equals the variant is accepted.
  progress('ClinVar');
  try {
    out.hgvsCheck = combineChecks(await vvPromise, out, labProteinFor(t));
    const cForms = [...new Set([t.hgvsC, (out.vep?.hgvsc || '').split(':')[1], out.hgvsCheck?.normalized ? out.hgvsCheck.normalized.split(':')[1] : ''].filter(Boolean).map((x) => x.replace(/(del|dup)[ACGT]+$/i, '$1')))];
    const ids = new Set((out.vep?.vcvs || []).map((a) => String(+a.replace(/^VCV/, ''))).slice(0, 25));
    const gene0 = out.vep?.gene || gene;
    if (gene0) for (const id of (await clinvarSearch(`${gene0}[gene] AND "${cForms[0]}"`, 20)).ids) ids.add(id);
    // indels: also the records lying at the same genomic place (ClinVar may write the same change differently —
    // another transcript, a 3' shift inside a repeat, or repeat notation such as c.4307TCCACC[1])
    let span = null;
    if (out.vep?.vcf && out.vep.assembly === 'GRCh38') {
      try { out.vep.vcf = await leftNormalize(out.vep.vcf); } catch (e) { /* keep VEP's representation */ }
      span = indelSpan(out.vep.vcf);
      if (span) for (const id of (await clinvarSearch(`${span.chr}[chr] AND ${span.start - span.len - 2}:${span.end + span.len + 2}[chrpos38]`, 40)).ids) ids.add(id);
    }
    const raw = await clinvarSummaries([...ids].slice(0, 60));
    const recs = raw.map(clinvarRecord);
    const isExact = (title = '') => cForms.some((cf) => title.includes(`):${cf} `) || title.endsWith(`):${cf}`));
    out.clinvar = recs.find((r) => isExact(r.title)) || null;
    if (!out.clinvar && span) {
      // nearby records of the same type/length, then an exact check: both changes normalised the same way must be equal
      for (let i = 0; i < raw.length && !out.clinvar; i++) {
        if (!sameIndel(raw[i], span)) continue;
        const spdi = raw[i].variation_set?.[0]?.canonical_spdi;
        let same = spdiPlainMatch(spdi, out.vep.vcf);
        if (same === null) {
          const vcfCv = spdiToVcf(spdi);
          if (!vcfCv) continue;
          try { same = (await leftNormalize(vcfCv)) === out.vep.vcf; } catch (e) { same = false; }
        }
        if (same) out.clinvar = { ...recs[i], matchedBy: 'position', clinvarNotation: recs[i].title };
      }
    }
    out.clinvarCandidates = recs.length;
  } catch (e) {
    out.clinvarError = String(e.message || e);
  }

  // gnomAD v4 (GRCh38 VCF string from VEP)
  if (out.vep?.vcf && out.vep.assembly === 'GRCh38') {
    progress('gnomAD');
    try {
      try {
        out.vep.vcf = await leftNormalize(out.vep.vcf);
      } catch (e) {
        /* keep VEP's representation */
      }
      const q = `{variant(variantId:"${out.vep.vcf}",dataset:gnomad_r4){variant_id rsids exome{ac an homozygote_count} genome{ac an homozygote_count}}}`;
      const j = await getJson(GNOMAD, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) });
      const gv = j.data?.variant;
      if (gv) {
        const ac = (gv.exome?.ac || 0) + (gv.genome?.ac || 0);
        const an = (gv.exome?.an || 0) + (gv.genome?.an || 0);
        const hom = (gv.exome?.homozygote_count || 0) + (gv.genome?.homozygote_count || 0);
        out.gnomad = { found: true, id: gv.variant_id, ac, an, hom, af: an ? ac / an : 0 };
        if (!out.vep.rsid && Array.isArray(gv.rsids) && gv.rsids[0]) out.vep.rsid = gv.rsids[0];
      } else {
        out.gnomad = { found: false, id: out.vep.vcf };
      }
    } catch (e) {
      out.gnomadError = String(e.message || e);
    }
  }
  if (!out.hgvsCheck) out.hgvsCheck = combineChecks(await vvPromise, out, labProteinFor(t));
  return out;
}

/* ---------------- copy-number variant ---------------- */
async function genesInRegion(base, cnv) {
  const url = `${base}/overlap/region/human/${cnv.chr}:${cnv.start}-${cnv.end}?feature=gene;biotype=protein_coding;content-type=application/json`;
  const j = await getJson(url, {}, 35000); // large regions can take ~15-20 s
  return Array.isArray(j) ? [...new Set(j.map((g) => g.external_name).filter(Boolean))] : [];
}
const recip = (a1, a2, b1, b2) => {
  const ov = Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
  return ov ? Math.min(ov / (a2 - a1), ov / (b2 - b1)) : 0;
};

async function lookupCnv(t, progress) {
  const { cnv } = t;
  const out = { kind: 'cnv', cnv: { ...cnv, sizeKb: Math.round((cnv.end - cnv.start) / 1000) } };
  progress('Ensembl (GRCh38 / GRCh37)');
  const [g38, g37] = await Promise.all([genesInRegion(ENS38, cnv).catch(() => null), genesInRegion(ENS37, cnv).catch(() => null)]);
  out.genes = { GRCh38: g38, GRCh37: g37 };
  // A report gene "matches" an assembly when it overlaps there (SLCO1B3 also appears as the read-through SLCO1B3-SLCO1B7)
  const score = (list) =>
    list ? t.genes.reduce((n, g) => n + (list.includes(g) ? 1 : list.some((x) => x.split('-').includes(g)) ? 0.5 : 0), 0) : -1;
  const s38 = score(g38);
  const s37 = score(g37);
  out.assembly = t.asmHint || (s37 > s38 ? 'GRCh37' : 'GRCh38');
  out.assemblyInferred = !t.asmHint;
  out.assemblyNote =
    t.genes.length && s37 !== s38
      ? `Koordynaty pasują do genów z opisu (${t.genes.join(', ')}) w ${s37 > s38 ? 'GRCh37' : 'GRCh38'}`
      : '';

  progress('ClinVar (CNV)');
  try {
    const pos = out.assembly === 'GRCh37' ? 'chrpos37' : 'chrpos38';
    const type = cnv.isDup ? '"copy number gain"[Type of variation]' : '"copy number loss"[Type of variation]';
    const { count, ids } = await clinvarSearch(`${cnv.chr}[chr] AND ${cnv.start}:${cnv.end}[${pos}] AND ${type}`, 20);
    const sums = await clinvarSummaries(ids);
    const rows = sums
      .map((x) => {
        const loc = (x.variation_set?.[0]?.variation_loc || []).find((l) => l.assembly_name === out.assembly);
        const r = clinvarRecord(x);
        r.overlap = loc ? recip(cnv.start, cnv.end, +loc.start, +loc.stop) : 0;
        return r;
      })
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 5);
    out.clinvar = { count, rows };
  } catch (e) {
    out.clinvarError = String(e.message || e);
  }
  return out;
}

/* ---------------- OMIM (gene → disease, inheritance) — no API key ----------------
 * Ensembl phenotype/gene (source "MIM morbid")  → OMIM phenotypes with #MIM numbers
 * NCBI Entrez db=omim                            → the gene's own *MIM number
 * Monarch Initiative (OMIM → MONDO → HPO)        → mode of inheritance per disease
 */
const INHERITANCE_PL = {
  'Autosomal recessive inheritance': 'autosomalne recesywne (AR)',
  'Autosomal dominant inheritance': 'autosomalne dominujące (AD)',
  'X-linked recessive inheritance': 'sprzężone z X recesywne (XLR)',
  'X-linked dominant inheritance': 'sprzężone z X dominujące (XLD)',
  'X-linked inheritance': 'sprzężone z X (XL)',
  'Y-linked inheritance': 'sprzężone z Y',
  'Digenic inheritance': 'digeniczne',
  'Mitochondrial inheritance': 'mitochondrialne',
  'Multifactorial inheritance': 'wieloczynnikowe',
  'Somatic mutation': 'mutacja somatyczna',
  'Semidominant inheritance': 'semidominujące',
  'Oligogenic inheritance': 'oligogeniczne',
  'Autosomal recessive': 'autosomalne recesywne (AR)',
  'Autosomal dominant': 'autosomalne dominujące (AD)',
  'X-linked recessive': 'sprzężone z X recesywne (XLR)',
  'X-linked dominant': 'sprzężone z X dominujące (XLD)',
  'X-linked': 'sprzężone z X (XL)',
  'Digenic recessive': 'digeniczne recesywne',
  'Digenic dominant': 'digeniczne dominujące',
  'Isolated cases': 'przypadki sporadyczne',
  'Somatic mosaicism': 'mozaikowatość somatyczna'
};
async function omimInheritance(mim, retry = 2) {
  try {
    const s = await getJson(`${MONARCH}/search?q=OMIM:${mim}&limit=1`);
    const mondo = s.items?.[0]?.id;
    if (!mondo) return null;
    const e = await getJson(`${MONARCH}/entity/${mondo}`);
    const name = e.inheritance?.name;
    return name ? { en: name, pl: INHERITANCE_PL[name] || name, mondo } : { en: '', pl: '', mondo };
  } catch (err) {
    if (retry > 0) {
      await new Promise((res) => setTimeout(res, 900 * (3 - retry)));
      return omimInheritance(mim, retry - 1);
    }
    return null;
  }
}
async function lookupOmim(genes, progress) {
  progress('OMIM');
  const out = [];
  for (const gene of genes.slice(0, 4)) {
    const row = { gene, geneMim: '', phenotypes: [] };
    try {
      const ph = await getJson(`${ENS38}/phenotype/gene/homo_sapiens/${encodeURIComponent(gene)}?content-type=application/json`);
      const seen = new Set();
      for (const x of Array.isArray(ph) ? ph : []) {
        const mim = x.attributes?.external_id;
        if (!/MIM morbid/i.test(x.source || '') || !/^\d{6}$/.test(mim || '') || seen.has(mim)) continue;
        seen.add(mim);
        row.phenotypes.push({ mim, name: x.description || '' });
      }
    } catch (e) {
      row.error = String(e.message || e);
    }
    try {
      const g = await clinvarSearchDb('omim', `${gene}[gene symbol]`);
      row.geneMim = g[0] || '';
    } catch (e) {
      /* gene MIM optional */
    }
    row.phenotypes = row.phenotypes.slice(0, 6);
    out.push(row);
  }
  // inheritance, at most 8 diseases in total
  const mims = [...new Set(out.flatMap((r) => r.phenotypes.map((p) => p.mim)))].slice(0, 8);
  const inh = {};
  for (const m of mims) inh[m] = await omimInheritance(m); // one at a time: Monarch drops bursts
  for (const r of out) for (const p of r.phenotypes) p.inheritance = inh[p.mim] || null;
  return out;
}
/** Clinical synopsis + OMIM's own inheritance through the GenCode worker (OMIM API key stays on the server). */
async function addOmimSynopsis(omim, progress) {
  const mims = [...new Set(omim.flatMap((r) => r.phenotypes.map((p) => p.mim)))].slice(0, 20);
  if (!mims.length) return;
  progress('OMIM — opis kliniczny');
  try {
    const list = await getJson(`${OMIM_PROXY_URL.replace(/\/$/, '')}/omim?mim=${mims.join(',')}`, {}, 12000);
    if (!Array.isArray(list)) return;
    const byMim = Object.fromEntries(list.map((e) => [e.mim, e]));
    for (const r of omim) {
      for (const p of r.phenotypes) {
        const e = byMim[p.mim];
        if (!e) continue;
        p.synopsis = (e.synopsis || []).slice(0, 25).map((s) => ({ section: String(s.section).slice(0, 80), items: (s.items || []).slice(0, 15).map((i) => String(i).slice(0, 200)) }));
        p.onset = (e.onset || []).slice(0, 3);
        if (e.inheritance?.length) {
          const en = e.inheritance.join('; ');
          p.inheritance = { en, pl: e.inheritance.map((x) => INHERITANCE_PL[`${x} inheritance`] || INHERITANCE_PL[x] || x).join('; '), source: 'OMIM' };
        }
      }
    }
  } catch (e) {
    /* synopsis is optional */
  }
}

async function clinvarSearchDb(db, term) {
  const j = await eutils(`esearch.fcgi?db=${db}&retmode=json&retmax=3&term=${encodeURIComponent(term)}`);
  return j.esearchresult?.idlist || [];
}

/* ---------------- ClinGen (snapshot in data/clingen.json, built by tools/build-clingen.py; CC0) ---------------- */
let clingenPromise = null;
function loadClinGen() {
  if (!clingenPromise) {
    const url = new URL('../data/clingen.json', import.meta.url);
    clingenPromise = (url.protocol === 'file:'
      ? import('node:fs/promises').then((fs) => fs.readFile(url, 'utf8')).then(JSON.parse)
      : fetch(url.href).then((r) => (r.ok ? r.json() : null))
    ).catch(() => null);
  }
  return clingenPromise;
}
const CG_VALID = new Set(['Definitive', 'Strong', 'Moderate']);
const HI_PL = { 3: 'wystarczające dowody', 2: 'pewne dowody', 1: 'mało dowodów', 0: 'brak dowodów', 30: 'gen choroby AR', 40: 'mało prawdopodobna' };
async function lookupClinGen(res, t) {
  const cg = await loadClinGen();
  if (!cg) return null;
  const overlap = (l, chr, a, b) => l && String(l[0]) === String(chr) && l[1] <= b && l[2] >= a;
  let genes = [];
  if (res.kind === 'small') genes = [res, ...(res.others || [])].map((r) => r.vep?.gene).filter(Boolean);
  else if (res.kind === 'cnv') genes = (res.genes?.[res.assembly] || []).filter((g) => /^[A-Z][A-Z0-9-]+$/.test(g));
  else genes = t.genes || [];
  genes = [...new Set(genes)].slice(0, 40);
  const out = { created: cg.created, genes: {} };
  for (const g of genes) {
    const val = (cg.validity[g] || []).map((v) => ({ ...v, valid: CG_VALID.has(v.cls) }));
    const dos = cg.dosage[g] || null;
    if (val.length || dos) out.genes[g] = { validity: val, dosage: dos ? { hi: dos.hi, ts: dos.ts, date: dos.date } : null };
  }
  if (res.kind === 'cnv' && res.cnv) {
    const key = res.assembly === 'GRCh37' ? 'GRCh37' : 'GRCh38';
    // clinically relevant first: proven dosage sensitivity (3, 2, 1), AR (30), then population/benign regions (40, 0)
    const RANK = { 3: 0, 2: 1, 1: 2, 30: 3, 0: 5, 40: 6 };
    const score = (r) => Math.min(RANK[res.cnv.isDup ? r.ts : r.hi] ?? 4, RANK[r.hi] ?? 4);
    const recip = (r) => {
      const ov = Math.max(0, Math.min(r.loc[2], res.cnv.end) - Math.max(r.loc[1], res.cnv.start));
      return Math.min(ov / (res.cnv.end - res.cnv.start || 1), ov / (r.loc[2] - r.loc[1] || 1));
    };
    out.regions = (cg.regions[key] || [])
      .filter((r) => overlap(r.loc, res.cnv.chr, res.cnv.start, res.cnv.end))
      .map((r) => ({ ...r, overlap: Math.round(recip(r) * 100) }))
      .sort((a, b) => score(a) - score(b) || b.overlap - a.overlap)
      .slice(0, 10);
    out.cnvGenesWithoutDosage = genes.filter((g) => !cg.dosage[g]);
  }
  return out;
}

/* ---------------- public API ---------------- */
export async function liveLookup(c, onProgress = () => {}) {
  const t = parseTarget(c);
  const proxy = await proxyState();
  const checkedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
  try {
    let res;
    if (t.hgvsC && (t.genes.length || t.nm || t.variants?.some((x) => x.nm))) {
      const one = async (vt, tag) => {
        const say = (s) => onProgress(tag ? `${s} — ${tag}` : s);
        if (vt.gene || vt.nm || vt.genes.length === 1) return lookupSmallVariant(vt, say);
        // several genes, none clearly tied to the variant: accept only an exact ClinVar hit
        const tries = [];
        for (const g of vt.genes.slice(0, 6)) {
          const r = await lookupSmallVariant(vt, (s) => say(`${s} (${g})`), g);
          tries.push(r);
          if (r.clinvar) break;
        }
        const r = tries.find((x) => x.clinvar) || tries[0];
        r.geneAmbiguous = !tries.some((x) => x.clinvar);
        r.genesTried = vt.genes.slice(0, 6);
        return r;
      };
      const list = t.variants?.length ? t.variants : [{ hgvsC: t.hgvsC, gene: t.gene, nm: t.nm }];
      const results = [];
      for (let i = 0; i < list.length; i++) {
        results.push(await one({ ...t, ...list[i] }, list.length > 1 ? `wariant ${i + 1}/${list.length}` : ''));
      }
      res = results[0];
      if (results.length > 1) res.others = results.slice(1);
    }
    else if (t.cnv && t.cnv.end > t.cnv.start) res = await lookupCnv(t, onProgress);
    else res = { kind: 'none', cnvWithoutCoords: t.cnvWords, note: 'Brak notacji c. ani koordynat — nie było czego sprawdzić w bazach.' };
    // OMIM for the genes involved: VEP gene (small), report genes in the region (CNV), else genes named in the text
    let omimGenes = [];
    if (res.kind === 'small') {
      // only the gene(s) the variants were resolved to — never the whole panel list
      omimGenes = [res, ...(res.others || [])].map((r) => r.vep?.gene || r.query?.split(':')[0]).filter((g) => g && !/^NM_/.test(g));
      if (!omimGenes.length && t.gene) omimGenes = [t.gene];
    } else if (res.kind === 'cnv') {
      const inRegion = res.genes?.[res.assembly] || [];
      omimGenes = t.genes.filter((g) => inRegion.some((x) => x === g || x.split('-').includes(g)));
      if (!omimGenes.length) omimGenes = inRegion.filter((g) => /^[A-Z][A-Z0-9]+$/.test(g)).slice(0, 4);
    } else omimGenes = t.genes;
    if (omimGenes.length) {
      try {
        res.omim = await lookupOmim([...new Set(omimGenes)], onProgress);
        if (proxy?.omim) await addOmimSynopsis(res.omim, onProgress);
      } catch (e) {
        res.omimError = String(e.message || e);
      }
    }
    try {
      res.clingen = await lookupClinGen(res, t);
    } catch (e) {
      res.clingen = null;
    }
    return { checkedAt, ...res };
  } catch (e) {
    return { checkedAt, kind: 'error', error: String(e.message || e) };
  }
}

const fmtAf = (af) => (af === 0 ? '0' : af < 0.0001 ? af.toExponential(2) : af.toPrecision(3));
const both = (pl, en = pl) => ({ pl, en });
/** Notes written by an earlier database check (re-checking replaces them instead of adding a second copy). */
const dropOldDbNotes = (t) => String(t || '')
  // a sentence ends at ". " or at the end — gene names may contain dots (RP11-125O5.2)
  .replace(/Opis nie podaje genomu referencyjnego\.[^]*?obejmuje: .*?\.(?=\s|$)\s*/g, '')
  .replace(/The report does not state the reference genome\.[^]*?covers: .*?\.(?=\s|$)\s*/g, '')
  // leftovers of the earlier, wrongly cut copies (" 2, SLCO1B1.")
  .replace(/(?:^|\s)\d+, (?:[A-Z][A-Z0-9.-]*(?:, )?)+\.(?=\s|$)/g, '')
  .trim();
/** Polish number agreement: 1 nakładająca się, 2–4 nakładające się, 5+ nakładających się */
const plOverlap = (n) => (n === 1 ? 'nakładająca się' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'nakładające się' : 'nakładających się');

/* ---------------- mode of inheritance: OMIM first, then what the analysis inferred ---------------- */
const INH = {
  AR: { pl: 'Autosomalne recesywne (AR)', en: 'Autosomal recessive (AR)', risk: '25', unit: '% ryzyka', unitEn: '% risk', sub: 'kolejne dziecko pary nosicieli', subEn: 'next child of a carrier couple', gauge: '25%', dash: '95 302' },
  DIGENIC: { pl: 'Digeniczne recesywne', en: 'Digenic recessive', risk: '25', unit: '% ryzyka', unitEn: '% risk', sub: 'kolejne dziecko pary nosicieli (oba geny)', subEn: 'next child of a carrier couple (both genes)', gauge: '25%', dash: '95 302' },
  AD: { pl: 'Autosomalne dominujące (AD)', en: 'Autosomal dominant (AD)', risk: '50', unit: '% ryzyka', unitEn: '% risk', sub: 'każde dziecko nosiciela', subEn: 'each child of a carrier', gauge: '50%', dash: '145 302' },
  XLR: { pl: 'Sprzężone z X recesywne (XLR)', en: 'X-linked recessive (XLR)', risk: '50', unit: '% synów', unitEn: '% of sons', sub: 'synowie nosicielki', subEn: 'sons of a carrier mother', gauge: '50%', dash: '145 302' },
  XLD: { pl: 'Sprzężone z X dominujące (XLD)', en: 'X-linked dominant (XLD)', risk: '50', unit: '% ryzyka', unitEn: '% risk', sub: 'dzieci chorej matki', subEn: 'children of an affected mother', gauge: '50%', dash: '145 302' },
  MITO: { pl: 'Mitochondrialne (matczyne)', en: 'Mitochondrial (maternal)', risk: '—', unit: '', sub: 'zależne od heteroplazmii', subEn: 'depends on heteroplasmy', gauge: '—', dash: '0 302' }
};
function inhClass(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (t.includes('digenic')) return 'DIGENIC';
  if (t.includes('x-linked recessive')) return 'XLR';
  if (t.includes('x-linked dominant')) return 'XLD';
  if (t.includes('x-linked')) return 'XLR';
  if (t.includes('autosomal recessive')) return 'AR';
  if (t.includes('autosomal dominant') || t.includes('semidominant')) return 'AD';
  if (t.includes('mitochondrial')) return 'MITO';
  return null;
}
/** Replace the inheritance sentence in every generated text, so the report never says two different things. */
const INH_LEAD = /(Model dziedziczenia[^:]*:|model dziedziczenia:|Mechanizm dziedziczenia:|Sposób dziedziczenia w tym przypadku to:)\s*[^.]*(?:\([^)]*\))?[^.]*\./gi;
function swapInheritanceTexts(c, label) {
  const sw = (t) => (typeof t === 'string' ? t.replace(INH_LEAD, (m, lead) => `${lead} ${label}.`) : t);
  if (c.q2Analysis?.verdictBanner) c.q2Analysis.verdictBanner.pl = sw(c.q2Analysis.verdictBanner.pl);
  if (c.integrityAndProvenance?.inferredInterpretation) c.integrityAndProvenance.inferredInterpretation.pl = sw(c.integrityAndProvenance.inferredInterpretation.pl);
  if (c.patientReport?.hereditaryExplanation) c.patientReport.hereditaryExplanation.pl = sw(c.patientReport.hereditaryExplanation.pl);
  for (const card of c.q2Analysis?.cards || []) if (Array.isArray(card.points?.pl)) card.points.pl = card.points.pl.map(sw);
}

/* ---------------- report texts after the database check ---------------- */
function deepReplace(node, from, to, depth = 0) {
  if (depth > 8 || node == null) return node;
  if (typeof node === 'string') return node.split(from).join(to);
  if (Array.isArray(node)) return node.map((x) => deepReplace(x, from, to, depth + 1));
  if (typeof node === 'object') {
    for (const k of Object.keys(node)) node[k] = deepReplace(node[k], from, to, depth + 1);
    return node;
  }
  return node;
}
const tidy = (t) => (typeof t === 'string' ? t.replace(/\s+\)/g, ')').replace(/\(\s+/g, '(').replace(/\s{2,}/g, ' ') : t);

/* ---------------- offline report: texts by clinical scenario (replaces generic templates) ---------------- */
/** Class tier from a classification text: 'P' (pathogenic / likely), 'VUS', 'B' (benign / likely), 'CONFLICT' or ''. */
export function classTier(t) {
  const s = String(t || '');
  if (!s || /niesklasyfikowan|not classified/i.test(s)) return '';
  if (/conflict|sprzeczn/i.test(s)) return 'CONFLICT';
  if (/\bVUS\b|niepewn\p{L}* znaczeni|uncertain|\bklas[aąy]\s*3\b|\bclass\s*3\b/iu.test(s)) return 'VUS';
  if (/łagodn|benign|\bklas[aąy]\s*[12]\b|\bclass\s*[12]\b/iu.test(s)) return 'B';
  if (/patogen|chorobotw|pathogenic|\bklas[aąy]\s*[45]\b|\bclass\s*[45]\b/iu.test(s)) return 'P';
  return '';
}
/** The laboratory's own class: the classification field, else the "Klasyfikacja …" line of the report text. */
export function labTier(c) {
  const own = classTier(c.variant?.classification?.pl);
  if (own) return own;
  const line = String(c.rawText?.pl || '').match(/klasyfikacja[^\n]*/i)?.[0] || '';
  return classTier(line);
}
const TIER_PL = { P: 'patogenny / prawdopodobnie patogenny', VUS: 'o niepewnym znaczeniu (VUS)', B: 'łagodny / prawdopodobnie łagodny' };
const TIER_EN = { P: 'pathogenic / likely pathogenic', VUS: 'of uncertain significance (VUS)', B: 'benign / likely benign' };

/** Genes of recessive diseases inside a deletion (ClinGen), at most 8. */
function cnvArGenes(c) {
  if (c.live?.cnv?.isDup || c.scienceAnalysis?.cnvIsDup) return [];
  // dosage score 30 (autosomal recessive) or a valid AR gene–disease curation
  return Object.entries(c.scienceAnalysis?.clingen?.genes || {}).filter(([, e]) => e?.dosage?.hi === 30 || (e?.validity || []).some((v) => v.valid && v.moi === 'AR')).map(([g]) => g).slice(0, 8);
}

function scenarioOf(c, live) {
  if (c.hgvsInvalid) return 'INVALID';
  // a VUS is not used for predictive testing or risk numbers, whatever the inheritance
  if (live.kind === 'small' && labTier(c) === 'VUS') return 'VUS';
  const k = c.inheritanceClass;
  const z = String(c.variant?.germlineLikelihood || '').toLowerCase();
  const ch = c.compoundHet;
  if (live.kind === 'cnv' && k === 'AD') return 'CNV_AD';
  if ((k === 'AR' || k === 'DIGENIC') && c.carrierOnly) return 'AR_CARRIER';
  if ((k === 'AR' || k === 'DIGENIC') && (/homo/.test(z) || (ch && ch.phase !== 'cis'))) return 'AR_AFFECTED';
  if (k === 'AD') return 'AD';
  if (k === 'XLR') return 'XLR';
  return 'UNKNOWN';
}
/**
 * Family plan entries for the proband's siblings and children (added when missing, texts set for the scenario).
 * Generic entries — the real number of relatives is unknown; the clinical geneticist adjusts the plan.
 */
function addRelatives(c, sc, live) {
  const ms = (c.pedigreeMembers = Array.isArray(c.pedigreeMembers) ? c.pedigreeMembers : []);
  const p = ms.find((m) => m.proband);
  if (!p) return;
  const gen = String(p.gen || String(p.id || '').split('-')[0] || 'III');
  const ROM = ['I', 'II', 'III', 'IV', 'V', 'VI'];
  const next = ROM[ROM.indexOf(gen) + 1] || 'IV';
  const what = live.kind === 'cnv' ? 'tej CNV (MLPA / qPCR / FISH / mikromacierz)' : `${(c.scienceAnalysis?.variants || []).map((x) => `${x.gene} ${x.hgvsc}`).join(' i ') || 'wariantu'}`;
  const T = {
    AD: {
      sibs: ['Zależy od wyniku rodziców: 50%, jeśli nosicielem jest rodzic; niskie przy de novo', 'Depends on the parents: 50% if a parent carries it; low if de novo',
        `Badanie celowane ${what} po wyniku rodziców i poradnictwie genetycznym`, 'Targeted testing after the parents’ result and genetic counselling'],
      kids: ['50% (każde dziecko)', '50% (each child)', `Badanie celowane ${what} po poradnictwie; u małoletnich zwykle gdy wynik zmienia opiekę`, 'Targeted testing after counselling; in minors usually when the result changes care']
    },
    CNV_AD: {
      sibs: ['Zależy od wyniku rodziców (najczęściej de novo)', 'Depends on the parents (most often de novo)', `Badanie ${what} po wyniku rodziców`, 'Testing after the parents’ result'],
      kids: ['50% (każde dziecko)', '50% (each child)', `Poradnictwo przy planowaniu rodziny; badanie ${what}`, 'Counselling for family planning; testing']
    },
    AR_AFFECTED: {
      sibs: ['25% chorzy, 50% nosiciele (gdy rodzice są nosicielami)', '25% affected, 50% carriers (if both parents carry it)', `Badanie celowane ${what} — rodzeństwo z objawami w pierwszej kolejności`, 'Targeted testing — symptomatic siblings first'],
      kids: ['Nosiciele (zwykle zdrowi), chyba że partner też jest nosicielem', 'Carriers (usually healthy) unless the partner is also a carrier', 'Badanie nosicielstwa u partnera przy planowaniu rodziny; u dzieci nosicielstwa nie bada się do pełnoletności', 'Partner carrier testing for family planning; children are not tested for carrier status until adulthood']
    },
    VUS: {
      sibs: ['Nie dotyczy — wariant o niepewnym znaczeniu nie służy do oceny ryzyka', 'Not applicable — a variant of uncertain significance is not used to estimate risk',
        `Badanie ${what} tylko u krewnych z objawami (badanie segregacji); u pozostałych ocena kliniczna wg wywiadu`, 'Testing only in affected relatives (segregation study); clinical assessment for the others as advised'],
      kids: ['Nie dotyczy — wariant o niepewnym znaczeniu nie służy do oceny ryzyka', 'Not applicable — a variant of uncertain significance is not used to estimate risk',
        'Bez badań predykcyjnych w kierunku tego wariantu; ocena kliniczna wg zaleceń lekarza', 'No predictive testing for this variant; clinical assessment as advised by the doctor']
    },
    AR_CARRIER: {
      sibs: ['50% nosiciele', '50% carriers', `Badanie nosicielstwa ${what} (opcjonalnie, u dorosłych, przy planowaniu rodziny)`, 'Carrier testing (optional, adults, for family planning)'],
      kids: ['50% nosiciele; choroba tylko gdy partner też jest nosicielem', '50% carriers; disease only if the partner is also a carrier', 'Badanie nosicielstwa u partnera; u dzieci nosicielstwa nie bada się do pełnoletności', 'Partner carrier testing; children are not tested for carrier status until adulthood']
    }
  }[sc];
  if (sc === 'VUS' && p.phenotype === 'affected') {
    // the proband is ill: close relatives need clinical screening for that disease whatever the variant shows
    const scr = 'Ocena kliniczna (badania przesiewowe właściwe dla choroby probanta) niezależnie od wyniku genetycznego; badanie wariantu tylko przy objawach (segregacja)';
    const scrEn = 'Clinical screening for the proband’s disease regardless of the genetic result; variant testing only if symptomatic (segregation)';
    T.sibs = [T.sibs[0], T.sibs[1], scr, scrEn];
    T.kids = [T.kids[0], T.kids[1], `${scr}; bez badań predykcyjnych u dzieci`, `${scrEn}; no predictive testing of children`];
  }
  const setTexts = (m, t) => {
    if (!t) return;
    m.riskByScenario = { ...(m.riskByScenario || {}), pending: { risk: t[0], riskEn: t[1], actionPl: t[2], actionEn: t[3] } };
    m.testMethod = both(t[2], t[3]);
    m.condition = both('Do ustalenia — badanie wg planu', 'To be determined — test as planned');
    m.phenotype = 'unknown';
  };
  let sib = ms.find((m) => m.role === 'sibs');
  let kid = ms.find((m) => m.role === 'children');
  if (!T) return; // unknown / INVALID: no relatives' risks
  if (!sib) {
    sib = { id: `${gen}-${ms.filter((m) => String(m.id).startsWith(gen + '-')).length + 1}`, gen, label: '', role: 'sibs', sex: 'U', deceased: false, proband: false, x: (+p.x || 580) + 190, y: +p.y || 410, priority: 'step3',
      name: both('Rodzeństwo probanta', 'Proband’s siblings'), age: both('rodzeństwo', 'siblings'), subLabel: both('krewni I stopnia', '1st-degree relatives'),
      clinicalRationale: both('Ryzyko zależy od pochodzenia wariantu (wynik badania rodziców).', 'The risk depends on where the variant came from (parents’ result).') };
    sib.label = sib.id;
    ms.push(sib);
  }
  if (!kid) {
    kid = { id: `${next}-1`, gen: next, label: `${next}-1`, role: 'children', sex: 'U', deceased: false, proband: false, x: +p.x || 580, y: (+p.y || 410) + 180, priority: 'step3',
      name: both('Dzieci probanta (jeśli są)', 'Proband’s children (if any)'), age: both('potomstwo', 'children'), subLabel: both('krewni I stopnia', '1st-degree relatives'),
      clinicalRationale: both('Ryzyko odziedziczenia zależy od sposobu dziedziczenia.', 'The risk of inheriting depends on the inheritance pattern.') };
    ms.push(kid);
  }
  setTexts(sib, T.sibs);
  setTexts(kid, T.kids);
}

// family history: "nagły zgon ojca w wieku 45 lat", "ojciec zmarł nagle", "śmierć matki"
const DEAD_FATHER = /(?:(?:nagł\p{L}*\s+)?(?:zgon\p{L}*|śmier\p{L}*)\s+ojca|ojciec\s+(?:\p{L}+\s+){0,2}zmarł\p{L}*)[^.\n]{0,40}/iu;
const DEAD_MOTHER = /(?:(?:nagł\p{L}*\s+)?(?:zgon\p{L}*|śmier\p{L}*)\s+matki|matka\s+(?:\p{L}+\s+){0,2}zmarł\p{L}*)[^.\n]{0,40}/iu;

// the patient's own clinical picture (not the disease named in the lab's interpretation)
const CLINICAL_HISTORY = /(?:objawy|wskazanie(?: do badania)?|wywiad|rozpoznanie kliniczne|u pacjent\p{L}* (?:stwierdzono|rozpoznano|występuj)|zachorował\p{L}*|leczon\p{L}* (?:z powodu|na)|po (?:mastektomii|operacji|leczeniu))\s*[:\-]?/iu;

function rewriteForScenario(c, live, opts = {}) {
  const sc = scenarioOf(c, live);
  c.scenario = sc;
  const raw = `${c.rawText?.pl || ''}`.toLowerCase();
  const v = c.variant || {};
  const gene = v.gene && !/Gen \/ Locus/.test(v.gene) ? v.gene : '';
  const ch = c.compoundHet;
  const varList = (c.scienceAnalysis?.variants || []).map((x) => `${x.gene} ${x.hgvsc}`);
  const what = live.kind === 'cnv' ? (c.cnvLabel || 'zmiana liczby kopii (CNV)') : varList.join(' i ') || `${gene} ${v.hgvs_c || ''}`.trim();
  // patient-facing wording: no coordinates / assembly jargon, gene not repeated
  const cGene = (c.scienceAnalysis?.variants || []).map((x) => x.hgvsc).join(' i ') || v.hgvs_c || '';
  const cnvGenes = live.kind === 'cnv' ? String(gene || '').split(' / ').filter(Boolean) : [];
  const whatPatient = live.kind === 'cnv' ? `ubytek fragmentu DNA${cnvGenes.length ? ` obejmujący ${cnvGenes.length > 1 ? 'geny' : 'gen'} ${cnvGenes.join(' i ')}` : ''}` : cGene;
  const many = (c.scienceAnalysis?.variants || []).length > 1;
  const cvCls = (c.scienceAnalysis?.variants || []).map((x) => x.clinvar?.classification).filter(Boolean)[0] || '';
  const cvPl0 = /pathogenic/i.test(cvCls) && !/likely|conflict/i.test(cvCls) ? 'chorobotwórcz' : /likely pathogenic/i.test(cvCls) ? 'prawdopodobnie chorobotwórcz' : /benign/i.test(cvCls) ? 'łagodn' : /uncertain/i.test(cvCls) ? 'o niepewnym znaczeniu' : '';
  const cvPl = !cvPl0 || /znaczeniu/.test(cvPl0) ? cvPl0 : cvPl0 + (many ? 'e' : 'a');
  // one gene or several (a deletion over two genes, a panel): the patient text must agree in number
  const manyGenes = cnvGenes.length > 1 || /\s\/\s/.test(String(gene || ''));
  const withGene = manyGenes ? 'z tymi genami' : 'z tym genem';
  // "healthy / no symptoms / carrier screening" — a disease named for a relative ("mukowiscydoza u kuzyna") does not undo it,
  // only the patient's own illness or a list of symptoms does
  const healthy = /\bzdrow|bez objaw|nosicielstw/.test(raw) && !/objawy\s*:|\b(?:jest|będąc\p{L}*)\s+chor|\bchoruje\b|\bchor[aey]\s+na\b|u\s+(?:pacjent\p{L}*|osoby badanej)\s+(?:stwierdzono|rozpoznano)/u.test(raw);
  const probAff = !healthy && CLINICAL_HISTORY.test(raw);
  const P = {}; // patient texts
  const F = {}; // family plan: parents, sibs, proband
  let counsel = '';
  switch (sc) {
    case 'INVALID':
      P.summary = `Zapisu zmiany (${what}) z wyniku nie udało się potwierdzić — nie zgadza się z sekwencją genu. To najczęściej pomyłka przy przepisywaniu lub odczycie. Zanim cokolwiek zostanie zinterpretowane, lekarz genetyk sprawdzi oryginalny wynik z laboratorium.`;
      P.heredity = 'Dopóki zapis zmiany nie zostanie potwierdzony, nie da się ocenić, czy i jak może być dziedziczona.';
      P.steps = ['Krok 1: Pokaż oryginalny wynik badania lekarzowi genetykowi albo poproś laboratorium o potwierdzenie zapisu zmiany.', 'Krok 2: Do czasu wyjaśnienia nie wykonuj badań u krewnych w kierunku tej zmiany.', 'Krok 3: Po potwierdzeniu poprawnego zapisu raport zostanie przygotowany ponownie.'];
      F.parents = { test: 'Wstrzymane — najpierw potwierdzenie poprawnego zapisu wariantu w laboratorium', risk: 'Do ustalenia' };
      F.proband = { test: 'Potwierdzenie zapisu wariantu w laboratorium (oryginał wyniku)' };
      counsel = 'Zapis wariantu nie zgadza się z sekwencją referencyjną — przed jakąkolwiek interpretacją i badaniami w rodzinie należy potwierdzić wynik w laboratorium.';
      break;
    case 'VUS':
      P.summary = `Wykryto zmianę w genie ${gene} (${whatPatient}), którą laboratorium oceniło jako zmianę o niepewnym znaczeniu. Dziś nie wiadomo, czy ma ona związek z chorobą — taki wynik ani nie potwierdza, ani nie wyklucza genetycznej przyczyny objawów. Znaczenie wyniku omówi lekarz genetyk.`;
      P.heredity = 'Zmianę można przekazać dziecku (1 na 2), ale dopóki jej znaczenie jest niepewne, nie wiadomo, czy wiąże się z ryzykiem choroby. Dlatego nie wylicza się na jej podstawie ryzyka dla krewnych.';
      P.steps = ['Krok 1: Omów wynik z lekarzem genetykiem — opieka nad Tobą opiera się na objawach i wywiadzie, nie na tej zmianie.', 'Krok 2: Krewni z objawami mogą zostać zaproszeni do badania tej zmiany — pomaga to ustalić jej znaczenie (badanie segregacji).', probAff ? 'Krok 3: Ponieważ masz objawy choroby, bliscy krewni (rodzeństwo, dzieci) mogą potrzebować badań kontrolnych niezależnie od tej zmiany — zaleci je lekarz. W kierunku samej zmiany nie bada się krewnych bez objawów.' : 'Krok 3: Krewnych bez objawów nie bada się w kierunku tej zmiany; o ich badaniach kontrolnych decyduje lekarz na podstawie wywiadu rodzinnego.', 'Krok 4: Ocena zmiany może się zmienić wraz z nowymi danymi — warto co kilka lat zapytać laboratorium lub poradnię o ponowną interpretację.'];
      F.parents = { test: `Badanie ${what} u rodziców tylko przy objawach lub na zalecenie lekarza genetyka (pochodzenie wariantu, segregacja z chorobą)`, risk: 'Nie dotyczy — znaczenie wariantu niepewne' };
      F.proband = { phenotype: healthy ? 'unaffected' : CLINICAL_HISTORY.test(raw) ? 'affected' : 'unknown', test: 'Poradnictwo genetyczne; opieka wg obrazu klinicznego (nie na podstawie VUS); ponowna interpretacja wariantu w przyszłości' };
      counsel = 'VUS: wynik nie służy do decyzji klinicznych ani do badań predykcyjnych u krewnych. Badanie segregacji tylko u krewnych z objawami; ponowna interpretacja co kilka lat; opieka nad probantem i przesiew kliniczny w rodzinie wg fenotypu i wywiadu.';
      break;
    case 'AR_CARRIER':
      P.summary = `Wykryto jedną zmianę w genie ${gene} (${whatPatient})${cvPl ? `, opisywaną w bazach danych jako ${cvPl}` : ''}. Choroba związana ${withGene} rozwija się dopiero wtedy, gdy zmienione są obie kopie genu. Z jedną zmianą jest się zwykle zdrowym nosicielem.`;
      P.heredity = 'To dziedziczenie recesywne: dziecko choruje tylko wtedy, gdy dostanie zmienioną kopię genu od obojga rodziców. Jeśli partner lub partnerka też jest nosicielem, ryzyko choroby u każdego dziecka wynosi 1 na 4 (25%).';
      P.steps = ['Krok 1: Omów wynik z lekarzem genetykiem — dowiesz się, co nosicielstwo oznacza dla Ciebie i planowania rodziny.', 'Krok 2: Jeśli planujesz dzieci, rozważ badanie nosicielstwa u partnera lub partnerki.', 'Krok 3: Twoje rodzeństwo może być nosicielem (najczęściej 1 na 2) — może wykonać badanie tej samej zmiany, jeśli chce.'];
      F.parents = { test: `Badanie celowane ${what} — ustalenie, od którego rodzica pochodzi (opcjonalnie)`, risk: 'Jedno z rodziców zwykle nosicielem' };
      F.proband = { phenotype: healthy ? 'unaffected' : 'unknown', test: 'Nosiciel — poradnictwo genetyczne, badanie partnera przy planowaniu rodziny' };
      counsel = `Heterozygota w genie choroby AR: zwykle bezobjawowe nosicielstwo. Znaczenie: ryzyko dla potomstwa (25%, jeśli partner jest nosicielem) — zalecane badanie partnera; rodzeństwo ma ok. 50% szans na nosicielstwo.`;
      break;
    case 'AR_AFFECTED': {
      const two = ch && ch.variants?.length >= 2;
      P.summary = live.kind === 'cnv'
        ? `Wykryto ${whatPatient} w obu kopiach chromosomu.`
        : two
          ? `Wykryto dwie zmiany w genie ${gene} (${whatPatient})${cvPl ? `, opisywane w bazach danych jako ${cvPl}` : ''}. ${ch.phase === 'trans' ? 'Według opisu laboratorium leżą one na różnych kopiach genu (jedna od każdego z rodziców)' : 'Nie wiadomo jeszcze, czy leżą na różnych kopiach genu — to wyjaśni badanie rodziców'}.`
          : `Wykryto zmianę w obu kopiach genu ${gene} (${whatPatient})${cvPl ? `, opisywaną w bazach danych jako ${cvPl}` : ''}.`;
      P.summary += ` Takie połączenie może tłumaczyć objawy choroby związanej ${withGene} — znaczenie dla Ciebie omówi lekarz genetyk.`;
      P.heredity = `To dziedziczenie recesywne: chorują osoby, które mają zmianę w obu kopiach genu (jedną od mamy, drugą od taty). Rodzice są wtedy zwykle zdrowymi nosicielami — potwierdzi to ich badanie. Jeśli tak jest, każde kolejne dziecko tych samych rodziców ma 1 na 4 (25%) szans na chorobę.${live.kind === 'cnv' && c.inheritanceClass === 'DIGENIC' ? ' Choroba wymaga utraty obu genów; ten ubytek obejmuje oba geny naraz, więc w rodzinie dziedziczy się jak jedna zmiana recesywna.' : ''}`;
      P.steps = [
        'Krok 1: Omów wynik z lekarzem genetykiem i lekarzem prowadzącym leczenie.',
        `Krok 2: Badanie rodziców${two ? ' w kierunku obu zmian' : ''} pokaże, czy każde z nich przekazało jedną zmianę — od tego zależy ryzyko u kolejnych dzieci.`,
        'Krok 3: Rodzeństwo może być chore lub być nosicielem — lekarz genetyk zaplanuje dla niego badania.'
      ];
      F.parents = {
        test: two
          ? `Badanie celowane obu wariantów (${ch.variants.join(' oraz ')}) — potwierdzenie fazy (trans): każdy rodzic powinien mieć jeden`
          : live.kind === 'cnv'
            ? 'Badanie rodziców w kierunku tej delecji (MLPA / qPCR) — potwierdzenie nosicielstwa'
            : `Badanie celowane ${what} — potwierdzenie nosicielstwa`,
        risk: 'Prawdopodobny nosiciel (do potwierdzenia)'
      };
      F.proband = { phenotype: healthy ? 'unknown' : 'affected', test: 'Wynik do omówienia z lekarzem genetykiem i lekarzem prowadzącym' };
      counsel = two
        ? `Dwa warianty w ${ch.gene} (${ch.phase === 'trans' ? 'w trans wg opisu' : 'faza nieznana'}): badanie rodziców w kierunku obu wariantów potwierdza fazę. Przy potwierdzonej fazie trans rodzice są nosicielami, ryzyko dla kolejnego dziecka 25%, zdrowe rodzeństwo ma 2/3 szans na nosicielstwo.`
        : 'Homozygota w genie choroby AR: rodzice są zwykle nosicielami (należy potwierdzić; rzadko jednorodzicielska disomia lub delecja), ryzyko dla kolejnego dziecka 25%, zdrowe rodzeństwo ma 2/3 szans na nosicielstwo.';
      break;
    }
    case 'AD':
      P.summary = `Wykryto zmianę w genie ${gene} (${whatPatient})${cvPl ? `, opisywaną w bazach danych jako ${cvPl}` : ''}. Taka zmiana może zwiększać ryzyko choroby związanej ${withGene} — nie oznacza, że choroba na pewno wystąpi. Znaczenie dla Ciebie omówi lekarz genetyk.`;
      P.heredity = 'To dziedziczenie dominujące: każde dziecko osoby ze zmianą ma 1 na 2 (50%) szans, że ją odziedziczy. Zmiana mogła zostać przekazana przez jednego z rodziców albo powstać po raz pierwszy u Ciebie.';
      P.steps = ['Krok 1: Omów wynik z lekarzem genetykiem — ustali z Tobą plan opieki i ewentualnych badań kontrolnych.', 'Krok 2: Najpierw zwykle bada się rodziców w kierunku tej konkretnej zmiany; rodzeństwo i dzieci mogą wykonać badanie po poradnictwie genetycznym.', 'Krok 3: U dzieci badania wykonuje się zwykle dopiero wtedy, gdy wynik zmieniałby opiekę medyczną w dzieciństwie — zdecyduje o tym lekarz genetyk.'];
      F.parents = { test: `Badanie celowane ${what} — ustalenie, od którego rodzica pochodzi (lub czy powstała de novo)`, risk: 'Jedno z rodziców może być nosicielem (lub de novo)' };
      // "affected" only when the text describes the patient's own symptoms or history — a lab report naming the disease is not enough
      F.proband = { phenotype: healthy ? 'unaffected' : CLINICAL_HISTORY.test(raw) ? 'affected' : 'unknown', test: 'Poradnictwo genetyczne; plan opieki wg zaleceń dla tego genu' };
      counsel = 'AD: każde dziecko nosiciela ma 50% ryzyka odziedziczenia zmiany. Ryzyko dla rodzeństwa zależy od wyniku rodziców: 50%, jeśli zmianę ma jedno z rodziców; niskie, jeśli żadne (de novo) — z zastrzeżeniem mozaikowatości germinalnej. Brak objawów u rodzica nie wyklucza nosicielstwa (niepełna penetracja, zmienna ekspresja). O badaniu małoletnich decyduje lekarz genetyk wg aktualnych zaleceń dla tego genu.';
      {
        // the same gene may also cause an AR disease (BRCA2 → Fanconi anemia D1): reproductive relevance
        const arOther = (c.scienceAnalysis?.clingen?.genes?.[gene]?.validity || []).find((x) => x.valid && x.moi === 'AR');
        if (arOther) {
          P.heredity += ` Ten sam gen przy zmianach w obu kopiach (od obojga rodziców) powoduje inną, rzadką chorobę (${arOther.d}) — ma to znaczenie przy planowaniu rodziny, jeśli partner również ma zmianę w tym genie.`;
          counsel += ` Uwaga rozrodcza: ${gene} wywołuje też chorobę AR (${arOther.d}, ClinGen ${arOther.cls}) — przy nosicielstwie u obojga partnerów ryzyko 25% dla dziecka; rozważyć badanie partnera.`;
        }
      }
      break;
    case 'CNV_AD':
      P.summary = `Wykryto ubytek fragmentu chromosomu${/\d+[pq][\d.]+/.test(c.cnvLabel || '') ? ` (region ${(c.cnvLabel.match(/\d+[pq][\d.]+/) || [''])[0]})` : ''}. Ten region jest opisany przez ekspertów ClinGen jako ważny dla zdrowia, gdy brakuje jednej jego kopii. Może to tłumaczyć objawy — szczegóły omówi lekarz genetyk.`;
      P.heredity = 'Taka zmiana często powstaje po raz pierwszy u dziecka (nie jest dziedziczona), ale czasem przekazuje ją jeden z rodziców. Osoba z tą zmianą ma 1 na 2 (50%) szans, że przekaże ją swojemu dziecku. Objawy u osób z tą samą zmianą mogą się bardzo różnić — od łagodnych do poważnych; ryzyko dla rodzeństwa zależy od wyniku badania rodziców.';
      P.steps = ['Krok 1: Omów wynik z lekarzem genetykiem — zaplanuje dalsze badania i opiekę specjalistów.', 'Krok 2: Badanie rodziców (MLPA, FISH lub mikromacierz) pokaże, czy zmiana jest dziedziczona, czy powstała po raz pierwszy.', 'Krok 3: Od wyniku badania rodziców zależy ryzyko dla rodzeństwa i kolejnych dzieci.'];
      F.parents = { test: 'Badanie rodziców (MLPA / FISH / mikromacierz) — czy CNV jest dziedziczona, czy de novo', risk: 'Najczęściej de novo — do ustalenia' };
      F.proband = { phenotype: /wada|objaw|opóźn|chor|tetralog/.test(raw) ? 'affected' : 'unknown', test: 'Poradnictwo genetyczne i opieka specjalistów zgodnie z zespołem' };
      counsel = 'CNV z udowodnioną haploinsuficjencją (ClinGen): często de novo; badanie rodziców (MLPA/FISH/mikromacierz) określa ryzyko powtórzenia — przy de novo niskie (ryzyko mozaikowatości germinalnej), przy dziedziczeniu 50%.';
      if (cnvArGenes(c).length) counsel += ` Delecja może odsłonić chorobę recesywną, jeśli na drugim allelu jest wariant w genie AR z regionu (ClinGen: ${cnvArGenes(c).join(', ')}) — przy nietypowym obrazie klinicznym rozważyć badanie tych genów.`;
      break;
    default:
      return;
  }
  // English: the same rules, written in English (not a machine translation of the Polish text)
  const E = {}; // patient texts
  const FE = {}; // family plan
  let counselEn = '';
  {
    const cvEn0 = /pathogenic/i.test(cvCls) && !/likely|conflict/i.test(cvCls) ? 'disease-causing' : /likely pathogenic/i.test(cvCls) ? 'likely disease-causing' : /benign/i.test(cvCls) ? 'harmless' : /uncertain/i.test(cvCls) ? 'of uncertain significance' : '';
    const asDb = cvEn0 ? `, listed in medical databases as ${cvEn0}` : '';
    const whatEn = live.kind === 'cnv' ? `a missing piece of DNA${cnvGenes.length ? ` covering the ${cnvGenes.length > 1 ? 'genes' : 'gene'} ${cnvGenes.join(' and ')}` : ''}` : cGene;
    const withGeneEn = manyGenes ? 'these genes' : 'this gene';
    const two = ch && ch.variants?.length >= 2;
    switch (sc) {
      case 'INVALID':
        E.summary = `The variant as written in the report (${what}) could not be confirmed — it does not match the gene sequence. This is usually a typing or reading error. Before anything is interpreted, a clinical geneticist will check the original laboratory report.`;
        E.heredity = 'Until the variant notation is confirmed, it is not possible to say whether or how it can be inherited.';
        E.steps = ['Step 1: Show the original test report to a clinical geneticist or ask the laboratory to confirm the variant notation.', 'Step 2: Until this is clarified, relatives should not be tested for this variant.', 'Step 3: Once the correct notation is confirmed, the report will be prepared again.'];
        FE.parents = { test: 'On hold — first the laboratory confirms the variant notation', risk: 'To be determined' };
        FE.proband = { test: 'Laboratory confirmation of the variant notation (original report)' };
        counselEn = 'The variant notation does not match the reference sequence — confirm the result with the laboratory before any interpretation or family testing.';
        break;
      case 'VUS':
        E.summary = `A change was found in the ${gene} gene (${whatEn}), which the laboratory classified as a change of uncertain significance. Today it is not known whether it is linked to disease — such a result neither confirms nor rules out a genetic cause of symptoms. A clinical geneticist will discuss what it means.`;
        E.heredity = 'The change can be passed on to a child (1 in 2), but while its significance is uncertain it is not known whether it carries any risk of disease. For this reason no risk for relatives is calculated from it.';
        E.steps = ['Step 1: Discuss the result with a clinical geneticist — your care is based on your symptoms and history, not on this change.', 'Step 2: Relatives with symptoms may be invited to be tested for this change — this helps to establish its significance (segregation study).', probAff ? 'Step 3: Because you have symptoms of the disease, close relatives (brothers, sisters, children) may need check-ups regardless of this change — the doctor will advise them. Relatives without symptoms are not tested for the change itself.' : 'Step 3: Relatives without symptoms are not tested for this change; the doctor decides on their check-ups based on the family history.', 'Step 4: The assessment of the change may change with new data — it is worth asking the laboratory or clinic for a re-interpretation every few years.'];
        FE.parents = { test: `Testing the parents for ${what} only if symptomatic or on the clinical geneticist’s advice (origin of the variant, segregation with the disease)`, risk: 'Not applicable — significance uncertain' };
        FE.proband = { test: 'Genetic counselling; care based on the clinical picture (not on the VUS); re-interpretation of the variant in the future' };
        counselEn = 'VUS: the result is not used for clinical decisions or predictive testing of relatives. Segregation testing only in affected relatives; re-interpretation every few years; care of the proband and clinical screening of the family by phenotype and history.';
        break;
      case 'AR_CARRIER':
        E.summary = `One change was found in the ${gene} gene (${whatEn})${asDb}. The disease linked to ${withGeneEn} develops only when both copies of the gene are changed. With one change, a person is usually a healthy carrier.`;
        E.heredity = 'This is recessive inheritance: a child is affected only if it receives a changed copy of the gene from both parents. If your partner is also a carrier, each child has a 1 in 4 (25%) chance of the disease.';
        E.steps = ['Step 1: Discuss the result with a clinical geneticist — you will learn what being a carrier means for you and for family planning.', 'Step 2: If you are planning children, consider carrier testing for your partner.', 'Step 3: Your brothers and sisters may be carriers (most often 1 in 2) — they can be tested for the same change if they wish.'];
        FE.parents = { test: `Targeted test for ${what} — which parent it came from (optional)`, risk: 'One parent is usually a carrier' };
        FE.proband = { test: 'Carrier — genetic counselling, partner testing when planning a family' };
        counselEn = 'Heterozygote in an AR disease gene: usually an asymptomatic carrier. Relevance: risk for offspring (25% if the partner is a carrier) — partner testing advised; siblings have about a 50% chance of being carriers.';
        break;
      case 'AR_AFFECTED':
        E.summary = live.kind === 'cnv'
          ? `${whatEn.charAt(0).toUpperCase() + whatEn.slice(1)} was found in both copies of the chromosome.`
          : two
            ? `Two changes were found in the ${gene} gene (${whatEn})${asDb}. ${ch.phase === 'trans' ? 'According to the laboratory they lie on different copies of the gene (one from each parent)' : 'It is not yet known whether they lie on different copies of the gene — testing the parents will show this'}.`
            : `A change was found in both copies of the ${gene} gene (${whatEn})${asDb}.`;
        E.summary += ` This combination may explain the symptoms of the disease linked to ${withGeneEn} — a clinical geneticist will discuss what it means for you.`;
        E.heredity = `This is recessive inheritance: people are affected when both copies of the gene are changed (one from the mother, one from the father). The parents are then usually healthy carriers — testing them will confirm this. If so, each further child of the same parents has a 1 in 4 (25%) chance of the disease.${live.kind === 'cnv' && c.inheritanceClass === 'DIGENIC' ? ' The disease needs both genes to be lost; this deletion removes both at once, so in the family it is inherited like a single recessive change.' : ''}`;
        E.steps = [
          'Step 1: Discuss the result with a clinical geneticist and the doctor treating you.',
          `Step 2: Testing the parents${two ? ' for both changes' : ''} will show whether each of them passed on one change — the risk for further children depends on this.`,
          'Step 3: Brothers and sisters may be affected or be carriers — the clinical geneticist will plan their testing.'
        ];
        FE.parents = {
          test: two
            ? `Targeted test for both variants (${ch.variants.join(' and ')}) — confirms the phase (trans): each parent should carry one`
            : live.kind === 'cnv' ? 'Parental testing for this deletion (MLPA / qPCR) — confirms carrier status' : `Targeted test for ${what} — confirms carrier status`,
          risk: 'Probable carrier (to be confirmed)'
        };
        FE.proband = { test: 'Result to be discussed with a clinical geneticist and the treating doctor' };
        counselEn = two
          ? `Two variants in ${ch.gene} (${ch.phase === 'trans' ? 'in trans per report' : 'phase unknown'}): testing the parents for both variants confirms the phase. With confirmed trans phase the parents are carriers, the risk for a further child is 25%, and a healthy sibling has a 2/3 chance of being a carrier.`
          : 'Homozygote in an AR disease gene: the parents are usually carriers (to be confirmed; rarely uniparental disomy or a deletion), the risk for a further child is 25%, and a healthy sibling has a 2/3 chance of being a carrier.';
        break;
      case 'AD': {
        E.summary = `A change was found in the ${gene} gene (${whatEn})${asDb}. Such a change may increase the risk of the disease linked to ${withGeneEn} — it does not mean that the disease will certainly develop. A clinical geneticist will discuss what it means for you.`;
        E.heredity = 'This is dominant inheritance: each child of a person with the change has a 1 in 2 (50%) chance of inheriting it. The change may have been passed on by one parent or may have arisen for the first time in you.';
        E.steps = ['Step 1: Discuss the result with a clinical geneticist — together you will plan care and any check-ups.', 'Step 2: Usually the parents are tested first for this specific change; brothers and sisters and children can be tested after genetic counselling.', 'Step 3: Children are usually tested only when the result would change their medical care in childhood — the clinical geneticist will decide.'];
        FE.parents = { test: `Targeted test for ${what} — which parent it came from (or whether it arose de novo)`, risk: 'One parent may be a carrier (or de novo)' };
        FE.proband = { test: 'Genetic counselling; care plan per the recommendations for this gene' };
        counselEn = 'AD: each child of a carrier has a 50% risk of inheriting the change. The risk for siblings depends on the parents\' results: 50% if one parent carries the change; low if neither does (de novo), with a germline mosaicism caveat. No symptoms in a parent do not exclude carrier status (incomplete penetrance, variable expression). Testing of minors is decided by the clinical geneticist according to current recommendations for this gene.';
        const arOther = (c.scienceAnalysis?.clingen?.genes?.[gene]?.validity || []).find((x) => x.valid && x.moi === 'AR');
        if (arOther) {
          E.heredity += ` The same gene, when both copies are changed (one from each parent), causes a different, rare disease (${arOther.d}) — this matters for family planning if your partner also has a change in this gene.`;
          counselEn += ` Reproductive note: ${gene} also causes an AR disease (${arOther.d}, ClinGen ${arOther.cls}) — if both partners are carriers the risk for a child is 25%; consider partner testing.`;
        }
        break;
      }
      case 'CNV_AD':
        E.summary = `A missing piece of a chromosome was found${/\d+[pq][\d.]+/.test(c.cnvLabel || '') ? ` (region ${(c.cnvLabel.match(/\d+[pq][\d.]+/) || [''])[0]})` : ''}. ClinGen experts describe this region as important for health when one copy is missing. It may explain the symptoms — a clinical geneticist will discuss the details.`;
        E.heredity = 'Such a change often arises for the first time in a child (it is not inherited), but sometimes one parent passes it on. A person with this change has a 1 in 2 (50%) chance of passing it on to each child. Symptoms in people with the same change can vary a lot, from mild to severe; the risk for brothers and sisters depends on the parents’ result.';
        E.steps = ['Step 1: Discuss the result with a clinical geneticist — they will plan further tests and specialist care.', 'Step 2: Testing the parents (MLPA, FISH or microarray) will show whether the change is inherited or arose for the first time.', 'Step 3: The risk for brothers, sisters and further children depends on the parents’ result.'];
        FE.parents = { test: 'Parental testing (MLPA / FISH / microarray) — inherited or de novo CNV', risk: 'Most often de novo — to be determined' };
        FE.proband = { test: 'Genetic counselling and specialist care for the syndrome' };
        counselEn = 'CNV with established haploinsufficiency (ClinGen): often de novo; parental testing (MLPA/FISH/microarray) sets the recurrence risk — low if de novo (germline mosaicism risk), 50% if inherited.';
        if (cnvArGenes(c).length) counselEn += ` The deletion may unmask a recessive disease if the other allele carries a variant in an AR gene of the region (ClinGen: ${cnvArGenes(c).join(', ')}) — with an atypical clinical picture consider testing these genes.`;
        break;
    }
  }
  // several variants: title and observation list all of them
  if (live.kind === 'small' && varList.length > 1) {
    const all = varList.join(' + ');
    if (c.title?.pl) c.title.pl = `Analiza przypadku — ${all}${ch ? ` (${ch.phase === 'trans' ? 'w trans' : ch.phase === 'cis' ? 'w cis' : 'faza nieznana'})` : ''}`;
    const obs = c.integrityAndProvenance?.observedFinding;
    if (obs?.pl) obs.pl = `Wyodrębniono z wyniku ${varList.length} warianty: ${(c.scienceAnalysis?.variants || []).map((x) => `${x.gene} ${x.transcript ? x.transcript + ':' : ''}${x.hgvsc}${x.hgvsp ? ' ' + x.hgvsp : ''}`).join('; ')}${ch ? `; faza: ${ch.phase === 'trans' ? 'w trans (wg opisu laboratorium)' : ch.phase === 'cis' ? 'w cis (wg opisu)' : 'nieznana'}` : ''}. Genom referencyjny: GRCh38.`;
  }
  // write back
  const pr = (c.patientReport = c.patientReport || {});
  // the AI's summary and next steps are kept (narrative); the inheritance / risk explanation is always the rules' one
  // a VUS: the patient wording is always the rules' one (no "harmless" or "causes the disease" from the AI)
  const own = !opts.keepNarrative || sc === 'VUS';
  if (own || !pr.summary?.pl) pr.summary = { pl: P.summary, en: E.summary || P.summary };
  pr.hereditaryExplanation = { pl: P.heredity, en: E.heredity || P.heredity };
  if (own || !pr.simpleSteps?.pl?.length) pr.simpleSteps = { pl: P.steps, en: E.steps || P.steps };
  if (sc === 'VUS') {
    const t = (c.dashboardTelemetry = c.dashboardTelemetry || {});
    t.cond2 = { title: both('Ryzyko powtórzenia', 'Recurrence risk'), sub: both('nie wylicza się dla VUS', 'not calculated for a VUS'), val: '—', unit: '', activeTick: 1 };
    t.gauge = { ...(t.gauge || {}), val: '—', unit: both('VUS — nie dotyczy', 'VUS — not applicable'), dashArray: '0 302' };
  }
  // the laboratory's class differs from ClinVar (with review stars): say so to the doctor and the patient
  {
    const lab = labTier(c);
    const x0 = (c.scienceAnalysis?.variants || []).find((x) => x.clinvar?.classification);
    const cv = classTier(x0?.clinvar?.classification);
    const DOC = 'Rozbieżność klasyfikacji:';
    const PAT = 'Uwaga: laboratorium oceniło';
    const strip = (o, mark) => { if (o?.pl) o.pl = o.pl.replace(new RegExp(`\\s*${mark}[^]*$`), ''); if (o?.en) o.en = o.en.replace(/\s*(?:Classification discrepancy:|Note: the laboratory classified)[^]*$/, ''); };
    strip(c.q2Analysis?.verdictBanner, DOC);
    strip(pr.summary, PAT);
    if (lab && cv && cv !== 'CONFLICT' && lab !== cv && (x0.clinvar.stars || 0) >= 1) {
      const st = '★'.repeat(x0.clinvar.stars);
      const vb = c.q2Analysis?.verdictBanner;
      if (vb) {
        const conds = (x0.clinvar.conditions || c.live?.clinvar?.conditions || []).slice(0, 3).join('; ');
        vb.pl = `${vb.pl || ''} ${DOC} laboratorium — ${TIER_PL[lab]}; ClinVar — ${x0.clinvar.classification} (${st}${conds ? `; dotyczy: ${conds}` : ''}). Sprawdź, czy ocena ClinVar odnosi się do fenotypu pacjenta. Zalecana ponowna ocena wariantu z laboratorium przed decyzjami klinicznymi i badaniami krewnych.`.trim();
        vb.en = `${vb.en || ''} Classification discrepancy: laboratory — ${TIER_EN[lab]}; ClinVar — ${x0.clinvar.classification} (${st}${conds ? `; for: ${conds}` : ''}). Check whether the ClinVar assessment refers to the patient’s phenotype. Ask the laboratory to re-assess the variant before clinical decisions and family testing.`.trim();
      }
      pr.summary.pl = `${pr.summary.pl} ${PAT} tę zmianę jako ${TIER_PL[lab].split(' (')[0]}, a w międzynarodowej bazie danych ClinVar jest ona opisana jako ${TIER_PL[cv].split(' (')[0]}. Lekarz genetyk wyjaśni tę różnicę, w razie potrzeby razem z laboratorium.`;
      pr.summary.en = `${pr.summary.en || ''} Note: the laboratory classified this change as ${TIER_EN[lab].split(' (')[0]}, while the international ClinVar database lists it as ${TIER_EN[cv].split(' (')[0]}. A clinical geneticist will explain the difference, together with the laboratory if needed.`;
      c.classificationDiscordance = { lab, clinvar: cv, stars: x0.clinvar.stars };
      if (sc === 'VUS' && Array.isArray(pr.simpleSteps?.pl)) {
        // the re-assessment is needed now, not "in a few years"; the advice holds until then
        pr.simpleSteps.pl = pr.simpleSteps.pl.map((t) => (/^Krok 4:/.test(t) ? 'Krok 4: Ponieważ w bazie ClinVar ta zmiana jest opisana inaczej, lekarz może już teraz poprosić laboratorium o ponowną ocenę — od niej mogą zależeć zalecenia dla Ciebie i krewnych. Powyższe kroki obowiązują do tego czasu.' : t));
        if (Array.isArray(pr.simpleSteps.en)) pr.simpleSteps.en = pr.simpleSteps.en.map((t) => (/^Step 4:/.test(t) ? 'Step 4: Because the ClinVar database describes this change differently, the doctor may ask the laboratory for a re-assessment now — the advice for you and your relatives may depend on it. The steps above apply until then.' : t));
        const rc = (c.q2Analysis?.cards || []).find((x) => /ryzyk|penetracja|dziedzicz/i.test(`${x.tag?.pl || ''} ${x.title?.pl || ''}`));
        if (rc?.points?.pl?.[0] && !/Do czasu ponownej oceny/.test(rc.points.pl[0])) {
          rc.points.pl[0] += ' Do czasu ponownej oceny wariantu przez laboratorium (rozbieżność z ClinVar) — po zmianie klasy zalecenia dla rodziny mogą się zmienić.';
          if (rc.points.en?.[0]) rc.points.en[0] += ' Until the laboratory re-assesses the variant (discrepancy with ClinVar) — if the class changes, the family advice may change.';
        }
      }
    } else delete c.classificationDiscordance;
  }
  let riskCard = (c.q2Analysis?.cards || []).find((x) => /ryzyk|penetracja|dziedzicz/i.test(`${x.tag?.pl || ''} ${x.title?.pl || ''}`));
  // the AI may not write a risk card: the rules' family-risk explanation then gets its own card instead of being lost
  if (!riskCard && counsel && c.q2Analysis) {
    riskCard = { tag: both('Ryzyko dla rodziny', 'Family risk'), title: both('Dziedziczenie i ryzyko dla rodziny', 'Inheritance and family risk') };
    (c.q2Analysis.cards = Array.isArray(c.q2Analysis.cards) ? c.q2Analysis.cards : []).push(riskCard);
  }
  if (riskCard && counsel) riskCard.points = { pl: [counsel], en: [counselEn || counsel] };
  for (const m of c.pedigreeMembers || []) {
    if (isParent(m, c) && F.parents) {
      m.testMethod = { pl: F.parents.test, en: FE.parents?.test || F.parents.test };
      if (sc === 'AR_AFFECTED') {
        m.condition = both(m.sex === 'F' ? 'Prawdopodobna nosicielka — do potwierdzenia' : 'Prawdopodobny nosiciel — do potwierdzenia', 'Probable carrier — to be confirmed');
        m.clinicalRationale = both('W chorobie recesywnej oboje rodzice są zwykle nosicielami; badanie to potwierdza (rzadko: jednorodzicielska disomia lub delecja) i określa ryzyko dla rodzeństwa.', 'In a recessive disorder both parents are usually carriers; testing confirms this and sets the risk for siblings.');
      }
      if (m.riskByScenario?.pending) { m.riskByScenario.pending.risk = F.parents.risk; m.riskByScenario.pending.riskEn = FE.parents?.risk; }
      m.phenotype = 'unknown';
    }
    if (m.proband && F.proband) {
      if (F.proband.phenotype) m.phenotype = F.proband.phenotype;
      m.testMethod = { pl: F.proband.test, en: FE.proband?.test || F.proband.test };
      // genotype is confirmed even when symptoms are not described: say so instead of a bare "unknown"
      if (m.phenotype !== 'affected' && sc !== 'INVALID') {
        const zyg = String(c.variant?.germlineLikelihood || '').toLowerCase();
        const geno = /homo/.test(zyg) ? ['homozygota', 'homozygous'] : /hetero|złożon/.test(zyg) ? ['heterozygota', 'heterozygous'] : ['', ''];
        m.condition = sc === 'AR_CARRIER'
          ? both(`Nosiciel wariantu${geno[0] ? ` (${geno[0]})` : ''} — zwykle bez objawów`, `Carrier of the variant${geno[1] ? ` (${geno[1]})` : ''} — usually without symptoms`)
          : both(`Wariant potwierdzony w badaniu${geno[0] ? ` (${geno[0]})` : ''} — objawy do oceny klinicznej`, `Variant confirmed by testing${geno[1] ? ` (${geno[1]})` : ''} — symptoms to be assessed clinically`);
      }
    }
  }
  // a parent who died (family history in the report): not available for testing, marked in the pedigree
  for (const [who, re, sexes] of [['father', DEAD_FATHER, ['M']], ['mother', DEAD_MOTHER, ['F']]]) {
    const hit = String(c.rawText?.pl || '').match(re);
    if (!hit) continue;
    const m = (c.pedigreeMembers || []).find((x) => isParent(x, c) && (new RegExp(who === 'father' ? 'ojciec|father' : 'matka|mother', 'i').test(`${x.name?.pl || ''} ${x.name?.en || ''}`) || sexes.includes(x.sex)));
    if (!m) continue;
    const age = hit[0].match(/w wieku (\d{1,3})/)?.[1];
    const sudden = /nagł/i.test(hit[0]);
    const f = who === 'father';
    m.deceased = true;
    m.condition = both(`${f ? 'Zmarły' : 'Zmarła'}${sudden ? ' — nagły zgon' : ''}${age ? ` w wieku ${age} lat` : ''} (wg wywiadu)`, `Deceased${sudden ? ' — sudden death' : ''}${age ? ` at age ${age}` : ''} (family history)`);
    m.testMethod = both('Badanie bezpośrednio niemożliwe — ewentualnie zachowany materiał (DNA, tkanka) i dokumentacja medyczna, do ustalenia z lekarzem genetykiem', 'Direct testing not possible — stored material (DNA, tissue) and medical records if available, to be agreed with the clinical geneticist');
    if (m.riskByScenario?.pending) { m.riskByScenario.pending.risk = 'Nie dotyczy (zmarły/a)'; m.riskByScenario.pending.riskEn = 'Not applicable (deceased)'; }
  }
  // siblings and children of the proband: one entry each in the family plan, with the risk for THIS inheritance
  addRelatives(c, sc, live);
  // recessive picture: the "inherited vs. de novo" note belongs to dominant disorders
  if ((sc === 'AR_AFFECTED' || sc === 'AR_CARRIER') && c.integrityAndProvenance?.uncertaintyNote?.pl) {
    const u = c.integrityAndProvenance.uncertaintyNote;
    const ar = sc === 'AR_AFFECTED' ? 'Zalecane badanie rodziców w celu potwierdzenia nosicielstwa u obojga (rzadko: jednorodzicielska disomia lub delecja na drugim allelu).' : 'Badanie partnera/partnerki zalecane przy planowaniu rodziny (nosicielstwo).';
    u.pl = u.pl.replace(/Wymagane badanie segregacji u rodziców[^.]*de novo\./, ar);
    u.en = String(u.en || '').replace(/Parental segregation testing[^.]*de novo status\./, sc === 'AR_AFFECTED' ? 'Parental testing advised to confirm both are carriers.' : 'Partner testing advised for family planning.');
  }
  // the interpretation line states the source instead of "clinical and pedigree picture indicates"
  const ip = c.integrityAndProvenance;
  if (ip?.inferredInterpretation) {
    const src = c.inheritanceSource === 'clingen' ? 'ClinGen' : /omim/.test(c.inheritanceSource || '') ? 'OMIM' : 'opis';
    ip.inferredInterpretation.pl = sc === 'INVALID' ? 'Interpretacja wstrzymana — zapis wariantu wymaga potwierdzenia.' : `Sposób dziedziczenia (źródło: ${src}): ${String(c.inheritanceMode?.pl || '').split(' — ')[0]}.`;
    ip.inferredInterpretation.en = sc === 'INVALID' ? 'Interpretation on hold — the variant notation needs confirmation.' : `Inheritance (source: ${src === 'opis' ? 'report text' : src}): ${String(c.inheritanceMode?.en || '').split(' — ')[0]}.`;
  }
  // first reasoning card: no family testing of an unverified variant; method by type
  const card0 = c.q2Analysis?.cards?.[0];
  if (card0?.points?.pl) {
    card0.points.pl = card0.points.pl.map((t) =>
      /^Jeśli zmiana jest konstytucyjna/.test(t)
        ? sc === 'INVALID'
          ? 'Badania u krewnych wstrzymane do czasu potwierdzenia poprawnego zapisu wariantu.'
          : sc === 'VUS'
            ? `Badanie krewnych w kierunku ${what} tylko jako badanie segregacji u krewnych z objawami (sekwencjonowanie Sangera); bez badań predykcyjnych.`
          : live.kind === 'cnv'
            ? 'Badanie krewnych w kierunku tej CNV: MLPA, qPCR, FISH lub mikromacierz.'
            : `Badanie krewnych w kierunku ${what}: sekwencjonowanie Sangera tej konkretnej zmiany.`
        : t
    );
  }
}

function refreshReportTexts(c, live, geneBefore) {
  const offline = c.analysisSource !== 'ai';
  // 1) the gene the databases resolved replaces a panel list ("PALB2 / BRCA1 / BRCA2") in every generated text
  if (live.kind === 'small') {
    const all = [live, ...(live.others || [])];
    const genes = [...new Set(all.map((r) => (!r.geneAmbiguous ? r.vep?.gene : '')).filter(Boolean))];
    const label = genes.join(' / ');
    if (label && geneBefore && geneBefore !== label && geneBefore.includes(' / ')) {
      for (const k of ['title', 'q2Analysis', 'integrityAndProvenance', 'patientReport', 'patientCard', 'pedigreeMembers', 'dashboardTelemetry', 'scienceAnalysis']) {
        if (c[k]) c[k] = deepReplace(c[k], geneBefore, label);
      }
      c.variant.gene = label;
    }
  }
  // CNV: a real name instead of the "Gen / Locus" placeholder
  if (live.kind === 'cnv' && live.cnv) {
    const key = (live.clingen?.regions || []).find((r) => [2, 3].includes(live.cnv.isDup ? r.ts : r.hi));
    const zyg = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const kind = live.cnv.isDup ? 'duplikacja' : 'delecja';
    const zygAdj = /homo/.test(zyg) ? 'homozygotyczna ' : /hetero/.test(zyg) ? 'heterozygotyczna ' : '';
    c.cnvLabel = `${zygAdj}${kind} chr${live.cnv.chr}:${live.cnv.start}-${live.cnv.end} (${live.assembly}${live.assemblyInferred ? ', wywnioskowane' : ''})${key ? ` — ${key.name.replace(/\s*\(includes[^)]*\)/, '')}` : ''}`;
    if (!geneBefore || /^Gen \/ Locus$/.test(geneBefore)) {
      const label = key ? key.name.replace(/\s*\(includes[^)]*\)/, '').replace(/ recurrent.*$/, '') + ' (CNV)' : `CNV chr${live.cnv.chr}`;
      for (const k of ['title', 'q2Analysis', 'integrityAndProvenance', 'patientReport', 'patientCard', 'pedigreeMembers', 'dashboardTelemetry', 'scienceAnalysis']) {
        if (c[k]) c[k] = deepReplace(c[k], 'Gen / Locus', label);
      }
      c.variant.gene = label;
    }
  }
  // the observation drops genome builds the AI may invent; when the report itself states it (not inferred), put it back
  if (live.kind === 'cnv' && live.assembly && !live.assemblyInferred) {
    const obs = c.integrityAndProvenance?.observedFinding;
    if (obs?.pl && !/GRCh3[78]|hg19|hg38/i.test(obs.pl)) {
      obs.pl = /położenie: /.test(obs.pl) ? obs.pl.replace(/(położenie: [^;]*?)(?=;|\.?$)/, `$1 [${live.assembly}, wg wyniku]`) : `${obs.pl.replace(/\.?$/, '.')} Genom referencyjny (wg wyniku): ${live.assembly}.`;
      if (obs.en && !/GRCh3[78]|hg19|hg38/i.test(obs.en)) obs.en = /position: /.test(obs.en) ? obs.en.replace(/(position: [^;]*?)(?=;|\.?$)/, `$1 [${live.assembly}, per report]`) : `${obs.en.replace(/\.?$/, '.')} Reference genome (per report): ${live.assembly}.`;
    }
  }
  const checked = live.kind === 'small' || live.kind === 'cnv';
  // AI-written narrative stays, but inheritance, risk numbers and the family plan always come from the rules + databases
  if (!offline) {
    if (!checked) return;
    rewriteForScenario(c, live, { keepNarrative: true });
    // the AI's own conclusion stays; the first reasoning card opens with what the databases said (the reviewers ask for it)
    const db = dbFactsSentence(c, live);
    const k0 = c.q2Analysis?.cards?.[0];
    if (k0?.points?.pl) {
      k0.points.pl = [db.pl, ...k0.points.pl.filter((t) => !/^Dane z baz \(na żywo/.test(t))];
      k0.points.en = [db.en, ...((k0.points.en || []).filter((t) => !/^Database data \(live/.test(t)))];
    }
    return;
  }
  if (!checked) return;
  // 2) what the databases said, in the report's own words
  const { pl: dbSentence, en: dbSentenceEn } = dbFactsSentence(c, live);
  if (c.q2Analysis?.verdictBanner && !/Dane z baz \(na żywo/.test(c.q2Analysis.verdictBanner.pl || '')) {
    c.q2Analysis.verdictBanner.pl = tidy(`${c.q2Analysis.verdictBanner.pl} ${dbSentence}`);
    const enV = String(c.q2Analysis.verdictBanner.en || '').replace(/\s*Database data \(live[^]*$/, '');
    c.q2Analysis.verdictBanner.en = `${enV} ${dbSentenceEn}`.trim();
  }
  const card0 = c.q2Analysis?.cards?.[0];
  if (card0?.points?.pl) {
    card0.points.pl = [dbSentence, ...card0.points.pl.filter((t) => !/^Dane z baz \(na żywo/.test(t))];
    card0.points.en = [dbSentenceEn, ...((card0.points.en || []).filter((t) => !/^Database data \(live/.test(t)))];
  }
  // 3) zygosity from the report text, stated where the observation is described
  const zyg = String(c.variant?.germlineLikelihood || '');
  const obs = c.integrityAndProvenance?.observedFinding;
  if (obs?.pl) {
    obs.pl = tidy(obs.pl);
    if (zyg && !/nieustal/.test(zyg) && !obs.pl.includes(zyg)) obs.pl = `${obs.pl} Zygotyczność (z opisu): ${zyg}.`;
  }
  // the inheritance now comes from a database: the offline banner must not still call it "inferred from the text"
  const vb = c.q2Analysis?.verdictBanner;
  const dbSrc = c.inheritanceSource === 'clingen' ? 'ClinGen' : /^omim/.test(c.inheritanceSource || '') ? 'OMIM' : '';
  if (vb && dbSrc) {
    if (vb.pl) vb.pl = vb.pl.replace('Model dziedziczenia (wywnioskowany z tekstu, do weryfikacji):', `Model dziedziczenia (wg ${dbSrc}):`);
    if (vb.en) vb.en = vb.en.replace('Inheritance (inferred from text, to verify):', `Inheritance (per ${dbSrc}):`);
  }
  if (c.q2Analysis?.verdictBanner?.pl) c.q2Analysis.verdictBanner.pl = tidy(c.q2Analysis.verdictBanner.pl);
  if (c.title?.pl) c.title.pl = tidy(c.title.pl);
  // 4) the patient summary must not claim "no database check" after one was made
  const ps = c.patientReport?.summary;
  if (ps?.pl && /bez weryfikacji w bazach danych/.test(ps.pl)) {
    const cls = live.kind === 'small' ? (c.scienceAnalysis?.variants || []).map((x) => x.clinvar?.classification).filter(Boolean)[0] : '';
    ps.pl = ps.pl.replace(
      /Ten skrót przygotowano automatycznie, bez weryfikacji w bazach danych —/,
      `Ten skrót przygotowano automatycznie; wariant sprawdzono w publicznych bazach danych${cls ? ` (w ClinVar opisany jako: ${cls})` : ''}. Nie jest to rozpoznanie —`
    );
    if (ps.en) ps.en = ps.en.replace(/without database verification/, 'and checked against public databases');
  }
  rewriteForScenario(c, live);
}

/* Which OMIM diseases belong to THIS variant: match the condition ClinVar lists for the variant against OMIM names. */
const STOP = new Set(['with', 'without', 'type', 'related', 'disorder', 'disorders', 'disease', 'syndrome', 'group', 'complementation', 'hereditary', 'familial', 'elevated', 'sweat', 'chloride', 'congenital', 'bilateral']);
const words = (t) => String(t || '').toLowerCase().replace(/predisposition/g, 'susceptibility').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
function conditionMatches(cond, omimName) {
  const a = String(cond || '').toLowerCase();
  const b = String(omimName || '').toLowerCase();
  if (a && b && (a.includes(b) || b.includes(a))) return true;
  const wb = new Set(words(b));
  return words(a).filter((w) => wb.has(w)).length >= 2;
}
const ZYG_GEN = { heterozygota: 'heterozygoty', homozygota: 'homozygoty', hemizygota: 'hemizygoty' };

/** One variant: diseases ClinVar links to it + zygosity decide the relevant mode. Null when it does not decide. */
function zygPick(c, live, classes, onX) {
  const z = String(c.variant?.germlineLikelihood || '').toLowerCase();
  if (!z || /złożon|compound|nieustal/.test(z)) return null;
  const conds = live.clinvar?.conditions || [];
  if (!conds.length) return null; // without a variant-specific condition nothing is guessed
  const linked = classes.filter((x) => conds.some((cd) => conditionMatches(cd, x.name)));
  const m = [...new Set(linked.map((x) => x.cls))];
  if (!m.length) return null;
  const pick = (k, carrier = false) => ({ k, carrier, mims: [...new Set(linked.filter((x) => x.cls === k).map((x) => `#${x.mim}`))].join(', '), conds: conds.join('; ') });
  if (/hetero/.test(z)) {
    if (m.includes('AD') && !onX) return pick('AD');
    if (m.includes('AR') && !onX) return pick('AR', true);
  }
  if (/homo/.test(z) && m.includes('AR') && !onX) return pick('AR');
  if (/homo/.test(z) && m.includes('AD') && !onX) return pick('AD');
  if (/hemi/.test(z) && onX && m.includes('XLR')) return pick('XLR');
  return null;
}

const CG_MOI = { AD: 'AD', AR: 'AR', XL: 'XLR', XLR: 'XLR', XLD: 'XLD', SD: 'AD', MT: 'MITO' };
/** ClinGen gene-disease validity: the curated mode for the disease ClinVar links to the variant (or the gene's only mode). */
function clingenPick(c, live) {
  if (live.kind === 'cnv') {
    // CNV: the dosage sensitivity of the region (not the diseases of single genes inside it) decides
    const z = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const isDel = !live.cnv?.isDup;
    if (/homo/.test(z)) return null; // homozygous loss: AR genes matter → OMIM / ClinGen gene curations elsewhere
    const key = (live.clingen?.regions || []).find((r) => (isDel ? [2, 3].includes(r.hi) : [2, 3].includes(r.ts)));
    if (!key) return null;
    const sc = isDel ? key.hi : key.ts;
    return {
      k: 'AD',
      carrier: false,
      used: [{ d: key.name, cls: `${isDel ? 'haploinsuficjencja' : 'triplosensytywność'} ${sc === 3 ? '— wystarczające dowody' : '— pewne dowody'}`, panel: `ClinGen Dosage ${key.id}` }],
      others: [],
      viaClinVar: false
    };
  }
  const cg = live.clingen?.genes || {};
  const genes = Object.keys(cg);
  if (!genes.length) return null;
  const valid = genes.flatMap((g) => cg[g].validity.filter((v) => v.valid && CG_MOI[v.moi]).map((v) => ({ ...v, gene: g, k: CG_MOI[v.moi] })));
  if (!valid.length) return null;
  const z = String(c.variant?.germlineLikelihood || '').toLowerCase();
  const conds = live.clinvar?.conditions || [];
  const linked = conds.length ? valid.filter((v) => conds.some((cd) => conditionMatches(cd, v.d))) : [];
  const ch = c.compoundHet;
  const pool = linked.length ? linked : valid;
  const ks = [...new Set(pool.map((v) => v.k))];
  let k = null;
  let carrier = false;
  if (ch && ch.phase !== 'cis' && ks.includes('AR')) k = 'AR';
  else if (ks.length === 1) {
    k = ks[0];
    carrier = k === 'AR' && /hetero/.test(z) && !/złożon|compound/.test(z) && !ch;
  } else if (linked.length || /hetero|homo|hemi/.test(z)) {
    if (/hetero/.test(z) && !ch && ks.includes('AD')) k = 'AD';
    else if (/homo/.test(z) && ks.includes('AR')) k = 'AR';
    else if (/hemi/.test(z) && ks.includes('XLR')) k = 'XLR';
    else if (/hetero/.test(z) && !ch && ks.includes('AR')) { k = 'AR'; carrier = true; }
  }
  if (!k) return null;
  const used = pool.filter((v) => v.k === k);
  return { k, carrier, used, others: valid.filter((v) => v.k !== k), viaClinVar: linked.length > 0 };
}

function applyInheritance(c, live) {
  // keep what the analysis (AI / rules) originally said, for the reviewer and for transparency
  if (!c.inheritanceOriginal && c.inheritanceMode) c.inheritanceOriginal = { ...c.inheritanceMode };
  const phen = new Map();
  for (const r of live.omim || []) for (const p of r.phenotypes || []) if (!phen.get(p.mim)?.inheritance) phen.set(p.mim, p);
  const classes = [...phen.values()].map((p) => ({ mim: p.mim, name: p.name, cls: inhClass(p.inheritance?.en) })).filter((x) => x.cls);
  const distinct = [...new Set(classes.map((x) => x.cls))];
  // diseases of the gene for which no inheritance is known: OMIM alone is then not conclusive
  const unknown = [...phen.values()].filter((p) => !inhClass(p.inheritance?.en)).length;
  const conclusive = distinct.length === 1 && unknown === 0;
  // chromosome of the variant (from VEP / CNV): an X-linked claim for an autosomal gene (or the reverse) is impossible
  const chrom = String(live.vep?.vcf || '').split('-')[0] || (live.cnv?.chr || '');
  const onX = /^X$/i.test(chrom);
  const plausible = (k) => !chrom || (k === 'XLR' || k === 'XLD' ? onX : k === 'MITO' ? true : !onX || k === 'DIGENIC');
  const nGenes = (live.omim || []).length;
  const before = c.inheritanceSource;
  // what the analysis itself said (AI or text rules), as a class
  const priorText = `${c.inheritanceMode?.en || ''} ${c.inheritanceMode?.pl || ''}`.toLowerCase();
  const prior = /digen/.test(priorText) ? 'DIGENIC'
    : /x-linked recessive|sprzężone z x recesyw|xlr/.test(priorText) ? 'XLR'
    : /x-linked|sprzężone z x/.test(priorText) ? 'XLR'
    : /recessive|recesyw|\(ar\b/.test(priorText) ? 'AR'
    : /dominant|dominuj|\(ad\b/.test(priorText) ? 'AD' : null;
  if (prior && c.analysisSource === 'ai' && !plausible(prior)) c.inheritanceConflict = { ai: prior, omim: `chromosom ${chrom}` };
  let zp = null;
  const cgp = clingenPick(c, live);
  const ch = c.compoundHet;
  const arLike = distinct.includes('AR') ? 'AR' : distinct.includes('DIGENIC') ? 'DIGENIC' : null;
  if (cgp) {
    // ClinGen expert-panel curation decides (more authoritative than OMIM/Monarch)
    const d0 = INH[cgp.k];
    const what = cgp.used.slice(0, 2).map((v) => `${v.d} — ${v.cls}${v.panel ? `, ${v.panel}` : ''}`).join('; ');
    const zyg = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const zygG = ZYG_GEN[zyg] || zyg;
    const others = cgp.others.length ? ` Inne choroby genu w ClinGen: ${[...new Set(cgp.others.map((v) => `${v.d} (${v.moi})`))].slice(0, 3).join(', ')}.` : '';
    c.inheritanceMode = cgp.carrier
      ? { pl: `${d0.pl} — wg ClinGen: ${what}; u ${zygG}: nosicielstwo.${others}`, en: `${d0.en} — per ClinGen: ${what}; heterozygous: carrier.` }
      : { pl: `${d0.pl} — wg ClinGen: ${what}${ch ? ` (dwa warianty w ${ch.gene}, ${ch.phase === 'trans' ? 'w trans' : 'faza nieznana'})` : ''}.${others}`, en: `${d0.en} — per ClinGen: ${what}.` };
    c.inheritanceClass = cgp.k;
    c.inheritanceSource = 'clingen';
    if (prior && c.analysisSource === 'ai' && prior !== cgp.k) c.inheritanceConflict = { ai: prior, omim: `ClinGen ${cgp.k}` };
    c.carrierOnly = !!cgp.carrier;
    distinct.splice(0, distinct.length, cgp.k);
  } else if (!conclusive && ch && ch.phase !== 'cis' && arLike) {
    const d0 = INH[arLike];
    const mims = [...new Set(classes.filter((x) => x.cls === arLike).map((x) => `#${x.mim}`))].join(', ');
    c.inheritanceMode = {
      pl: `${d0.pl} — dwa warianty w ${ch.gene} (${ch.phase === 'trans' ? 'w trans' : 'faza nieznana'}), choroby AR wg OMIM ${mims}`,
      en: `${d0.en} — two variants in ${ch.gene} (${ch.phase === 'trans' ? 'in trans' : 'phase unknown'}), AR diseases per OMIM ${mims}`
    };
    c.inheritanceClass = arLike;
    c.inheritanceSource = 'omim';
    distinct.splice(0, distinct.length, arLike);
  } else if (!conclusive && phen.size && prior && c.analysisSource === 'ai' && plausible(prior) && (distinct.includes(prior) || unknown > 0)) {
    // OMIM is not conclusive for this gene and the AI picked a mode for this patient → keep it, say how it relates to OMIM
    const d0 = INH[prior];
    const agree = distinct.includes(prior);
    const mims = [...new Set(classes.filter((x) => x.cls === prior).map((x) => `#${x.mim}`))].join(', ');
    c.inheritanceMode = agree
      ? { pl: `${d0.pl} — wskazane przez AI, zgodne z OMIM ${mims} (gen ma też choroby o innym dziedziczeniu)`, en: `${d0.en} — chosen by AI, consistent with OMIM ${mims}` }
      : { pl: `${d0.pl} — wskazane przez AI (OMIM nie podaje dziedziczenia dla części chorób genu)`, en: `${d0.en} — chosen by AI (OMIM gives no inheritance for some diseases of the gene)` };
    c.inheritanceClass = prior;
    c.inheritanceSource = agree ? 'ai+omim' : 'ai';
    distinct.splice(0, distinct.length, prior);
  } else if (!conclusive && !ch && (zp = zygPick(c, live, classes, onX))) {
    // one variant: the disease ClinVar links to it + its zygosity decide what is relevant for this person
    const k = zp.k;
    const d0 = INH[k];
    const zyg = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const zygG = ZYG_GEN[zyg] || zyg;
    const others = [...new Set(classes.filter((x) => !zp.mims.includes(`#${x.mim}`)).map((x) => `#${x.mim} (${x.cls})`))].join(', ');
    c.inheritanceMode = zp.carrier
      ? {
          pl: `${d0.pl} — wariant opisany w ClinVar przy: ${zp.conds} (OMIM ${zp.mims}); u ${zygG}: nosicielstwo.${others ? ` Inne choroby genu w OMIM: ${others}.` : ''}`,
          en: `${d0.en} — variant listed in ClinVar for: ${zp.conds} (OMIM ${zp.mims}); heterozygous: carrier.`
        }
      : {
          pl: `${d0.pl} — choroba związana z wariantem (ClinVar: ${zp.conds}; OMIM ${zp.mims}), istotna u ${zygG}.${others ? ` Inne choroby genu w OMIM: ${others}${k === 'AD' && /AR/.test(others) ? ' — dla chorób AR u heterozygoty to nosicielstwo' : ''}.` : ''}`,
          en: `${d0.en} — disease linked to the variant (ClinVar: ${zp.conds}; OMIM ${zp.mims}).`
        };
    c.inheritanceClass = k;
    c.inheritanceSource = 'omim';
    c.carrierOnly = !!zp.carrier;
    distinct.splice(0, distinct.length, k);
  } else if (conclusive) {
    const k = distinct[0];
    const d = INH[k];
    const mims = [...new Set(classes.map((x) => `#${x.mim}`))].join(', ');
    // one heterozygous variant in a gene whose diseases are all AR: the person is a carrier, not affected
    const zygC = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const arCarrier = k === 'AR' && /hetero/.test(zygC) && !/złożon|compound|homo/.test(zygC) && !c.compoundHet;
    c.inheritanceMode = arCarrier
      ? { pl: `${d.pl} — wg OMIM ${mims}; u heterozygoty: nosicielstwo.`, en: `${d.en} — per OMIM ${mims}; heterozygous: carrier.` }
      : { pl: `${d.pl} — wg OMIM ${mims}`, en: `${d.en} — per OMIM ${mims}` };
    c.inheritanceClass = k;
    c.inheritanceSource = 'omim';
    c.carrierOnly = arCarrier;
    if (prior && prior !== k && c.analysisSource === 'ai') c.inheritanceConflict = { ai: prior, omim: k };

  } else if (distinct.length >= 1) {
    const list = [...distinct, ...(unknown ? [`${unknown}× nieznane`] : [])].join(' / ');
    const zyg = String(c.variant?.germlineLikelihood || '').toLowerCase();
    const hint = /hetero/.test(zyg) && !/złożon|compound/.test(zyg)
      ? ' Heterozygota: dla chorób AR — nosicielstwo, dla chorób AD — możliwa choroba.'
      : /homo/.test(zyg) ? ' Homozygota: istotne zwłaszcza choroby AR.' : '';
    c.inheritanceMode = {
      pl: `Nieustalone — ${nGenes > 1 ? 'geny związane' : 'gen związany'} z chorobami o różnym dziedziczeniu (${list}) wg OMIM; zależy od rozpoznania.${hint}`,
      en: `Undetermined — gene linked to diseases with different inheritance (${list}) per OMIM; depends on the diagnosis.`
    };
    c.inheritanceClass = null;
    c.inheritanceSource = 'omim-mixed';
  } else {
    // no OMIM inheritance: keep what the analysis said, but say where it came from
    if (!before) c.inheritanceSource = c.analysisSource === 'ai' ? 'ai' : 'inferred';
    if (c.inheritanceSource === 'inferred') {
      const mark = ' — wywnioskowane z opisu, niepotwierdzone';
      if (c.inheritanceMode?.pl && !c.inheritanceMode.pl.includes('niepotwierdzone')) {
        const short = c.inheritanceMode.pl.split(' (')[0];
        c.inheritanceMode = { pl: `${short}${mark}`, en: `${String(c.inheritanceMode.en || '').split(' (')[0]} — guessed from text, unconfirmed` };
        c.badge = { pl: 'Dziedziczenie niepotwierdzone', en: 'Inheritance unconfirmed' };
        c.category = { pl: 'Genetyka kliniczna', en: 'Clinical genetics' };
        swapInheritanceTexts(c, `${short}${mark}`);
      }
      // a guessed model must not produce risk numbers
      const t = (c.dashboardTelemetry = c.dashboardTelemetry || {});
      t.cond2 = { title: { pl: 'Ryzyko powtórzenia', en: 'Recurrence risk' }, sub: { pl: 'dziedziczenie niepotwierdzone', en: 'inheritance not confirmed' }, val: '—', unit: '', activeTick: 1 };
      t.gauge = { ...(t.gauge || {}), val: '—', unit: { pl: 'do ustalenia', en: 'to be determined' }, dashArray: '0 302' };
      if (t.card1) t.card1.badgeUnit = '?';
    }
    return;
  }
  const d = c.inheritanceClass ? INH[c.inheritanceClass] : null;
  const pl = c.inheritanceMode.pl;
  c.badge = { pl: d ? d.pl : 'Dziedziczenie nieustalone', en: d ? d.en : 'Inheritance undetermined' };
  // the header shows "category • inheritance": keep the category neutral so the inheritance is not repeated or contradicted
  c.category = { pl: 'Genetyka kliniczna', en: 'Clinical genetics' };
  const t = (c.dashboardTelemetry = c.dashboardTelemetry || {});
  t.cond2 = { title: { pl: 'Ryzyko powtórzenia', en: 'Recurrence risk' }, sub: { pl: d ? d.sub : 'wymaga ustalenia rozpoznania', en: d ? d.subEn || d.sub : 'needs a diagnosis' }, val: d ? d.risk : '—', unit: d ? { pl: d.unit, en: d.unitEn || d.unit } : '', activeTick: d && d.risk === '25' ? 4 : d && d.risk === '50' ? 6 : 1 };
  t.gauge = { ...(t.gauge || {}), val: d ? d.gauge : '—', unit: { pl: d ? `Ryzyko ${c.inheritanceClass}` : 'nieustalone', en: d ? `${c.inheritanceClass} risk` : 'undetermined' }, dashArray: d ? d.dash : '0 302' };
  t.widePill = { ...(t.widePill || {}), sub: { pl, en: c.inheritanceMode.en } };
  // the gene card badge must say the same inheritance as the rest of the report
  if (t.card1) t.card1.badgeUnit = c.inheritanceClass ? (c.inheritanceClass === 'DIGENIC' ? 'AR dig.' : c.inheritanceClass) : '?';
  t.condSubcount = { pl: `Dziedziczenie: ${d ? d.pl : 'nieustalone'} (OMIM)`, en: `Inheritance: ${d ? d.en : 'undetermined'} (OMIM)` };
  // texts generated earlier from the guessed model
  const srcName = c.inheritanceSource === 'clingen' ? 'ClinGen' : 'OMIM';
  const label = d ? `${d.pl} (wg ${srcName})` : 'nieustalony — gen wiąże się z chorobami o różnym dziedziczeniu (OMIM)';
  swapInheritanceTexts(c, label);
  const riskCard = (c.q2Analysis?.cards || []).find((x) => /ryzyka|penetracja/i.test(x.tag?.pl || ''));
  if (riskCard) {
    const txt = !d
      ? 'Gen wiąże się z chorobami o różnym sposobie dziedziczenia (OMIM) — ryzyko dla krewnych zależy od rozpoznania klinicznego; ustal je przed poradą rodzinną.'
      : c.inheritanceClass === 'AR' || c.inheritanceClass === 'DIGENIC'
        ? `${d.pl}: rodzice osoby chorej są zwykle obligatoryjnymi nosicielami; ryzyko dla kolejnego dziecka pary nosicieli wynosi 25%, a zdrowe rodzeństwo ma 2/3 szans na bycie nosicielem.`
        : c.inheritanceClass === 'AD'
          ? `${d.pl}: każde dziecko nosiciela ma 50% ryzyka; brak objawów u rodziców może wynikać z niepełnej penetracji, zmiennej ekspresji lub mutacji de novo.`
          : c.inheritanceClass === 'XLR'
            ? `${d.pl}: synowie nosicielki mają 50% ryzyka choroby, córki 50% ryzyka nosicielstwa; synowie chorego mężczyzny nie dziedziczą wariantu.`
            : `${d.pl}: ryzyko dla krewnych wymaga indywidualnej oceny.`;
    const txtEn = !d
      ? 'The gene is linked to diseases with different inheritance (OMIM) — the risk for relatives depends on the clinical diagnosis; establish it before family counselling.'
      : c.inheritanceClass === 'AR' || c.inheritanceClass === 'DIGENIC'
        ? `${d.en}: the parents of an affected person are usually obligate carriers; the risk for a further child of a carrier couple is 25%, and a healthy sibling has a 2/3 chance of being a carrier.`
        : c.inheritanceClass === 'AD'
          ? `${d.en}: each child of a carrier has a 50% risk; unaffected parents may reflect incomplete penetrance, variable expressivity or a de novo change.`
          : c.inheritanceClass === 'XLR'
            ? `${d.en}: sons of a carrier mother have a 50% risk of the disease, daughters a 50% risk of being carriers; sons of an affected man do not inherit the variant.`
            : `${d.en}: the risk for relatives needs individual assessment.`;
    riskCard.points = { pl: [txt], en: [txtEn] };
  }
  // parents in the generated pedigree
  for (const m of c.pedigreeMembers || []) {
    const pend = m.riskByScenario?.pending;
    if (!pend || !isParent(m, c)) continue;
    if (c.inheritanceClass === 'AR' || c.inheritanceClass === 'DIGENIC') pend.risk = 'Nosiciel obligatoryjny (AR)';
    else if (c.inheritanceClass === 'AD') { pend.risk = 'Jedno z rodziców może być nosicielem (lub de novo)'; pend.riskEn = 'One parent may be a carrier (or de novo)'; }
    else if (!d) pend.risk = 'Do ustalenia';
  }
}

/**
 * Codes in the patient sheet written by the AI: OMIM numbers are kept only when the live OMIM data list them;
 * ORPHA numbers cannot be checked here, so they are replaced by "do weryfikacji" (AI models invent them).
 */
function verifyCardCodes(c) {
  const known = new Set();
  for (const r of c.scienceAnalysis?.omim || []) {
    if (r.geneMim) known.add(String(r.geneMim));
    for (const p of r.phenotypes || []) if (p.mim) known.add(String(p.mim));
  }
  for (const sec of c.patientCard?.sections || []) {
    for (const it of sec.items || []) {
      if (!/kod|code/i.test(`${it.label?.pl || ''} ${it.label?.en || ''}`)) continue;
      for (const lang of ['pl', 'en']) {
        if (typeof it.text?.[lang] !== 'string') continue;
        const tbc = lang === 'pl' ? 'do weryfikacji przez lekarza' : 'to be verified by the physician';
        it.text[lang] = it.text[lang]
          .replace(/ORPHA(?:NET)?\s*[:#]?\s*\d+/gi, `ORPHA: ${tbc}`)
          .replace(/OMIM\s*[:#]?\s*#?\s*(\d{6})/gi, (m, n) => (known.has(n) ? `OMIM #${n}` : `OMIM: ${tbc}`));
      }
    }
  }
}

/**
 * The written patient sheet when the AI wrote none (offline analysis, AI fallback): the same 6 sections, filled only
 * with what the rules and the database check know; everything else is left to the clinical geneticist.
 * A sheet built here is marked `byRules` and rebuilt on every database check; an AI-written sheet is never replaced.
 */
/** Written information sheet from the app's rules when the AI wrote none (also for older saved cases). */
export function ensurePatientCard(c, live) {
  if (c.patientCard && !c.patientCard.byRules) return;
  if (!(live.kind === 'small' || live.kind === 'cnv')) return;
  const sci = c.scienceAnalysis || {};
  const v = c.variant || {};
  const sc = c.scenario || '';
  const pl = (x) => (x && typeof x === 'object' ? x.pl || '' : String(x || ''));
  const en = (x) => (x && typeof x === 'object' ? x.en || '' : '');
  const gene = live.kind === 'cnv' ? '' : (v.gene && !/Gen \/ Locus/.test(v.gene) ? v.gene : '');
  // disease: ClinGen curation first, then OMIM phenotypes, then the CNV region
  const cgv = Object.values(sci.clingen?.genes || {}).flatMap((e) => e.validity || []).filter((x) => x.valid);
  const omimPh = (sci.omim || []).flatMap((r) => r.phenotypes || []);
  const region = (sci.clingen?.regions || []).find((r) => [2, 3].includes(r.hi));
  const disease = live.kind === 'cnv' && region ? region.name.replace(/\s*\(includes[^)]*\)/, '')
    : cgv[0]?.d || omimPh.slice(0, 2).map((p) => p.name).join('; ') || '';
  // codes of the named disease first, then the other OMIM phenotypes of the gene
  const nameHit = (p) => disease && String(p.name || '').toLowerCase().split(/[;,]/)[0] && disease.toLowerCase().includes(String(p.name).toLowerCase().split(/[,;]/)[0].replace(/\s+\d+$/, '').trim());
  const codes = [...new Set([...omimPh.filter(nameHit), ...omimPh].map((p) => p.mim).filter(Boolean))].slice(0, 6).map((m) => `OMIM #${m}`).join(', ');
  const zyg = v.germlineLikelihood && !/nieustal|nie podano|nieznan|unknown|brak/i.test(v.germlineLikelihood) ? ` (${v.germlineLikelihood})` : '';
  const geno = live.kind === 'cnv' ? (c.cnvLabel || 'zmiana liczby kopii (CNV)') : `${gene} ${v.hgvs_c || ''} ${v.hgvs_p && v.hgvs_p !== '—' ? v.hgvs_p : ''}`.replace(/\s+/g, ' ').trim() + zyg;
  const af = sci.gnomad?.globalAF;
  const inh = String(pl(c.inheritanceMode)).split(' — ')[0] || 'nieustalony';
  const inhEn = String(en(c.inheritanceMode)).split(' — ')[0] || 'undetermined';
  const ms = c.pedigreeMembers || [];
  const riskOf = (role) => ms.find((m) => m.role === role)?.riskByScenario?.pending;
  const par = ms.find((m) => isParent(m, c) && !m.deceased)?.riskByScenario?.pending || ms.find((m) => isParent(m, c))?.riskByScenario?.pending;
  const kids = riskOf('children');
  const sibs = riskOf('sibs');
  const pr = c.patientReport || {};
  const vus = sc === 'VUS';
  const carrier = sc === 'AR_CARRIER';
  const tbc = 'do uzupełnienia przez lekarza genetyka';
  const tbcEn = 'to be completed by the clinical geneticist';
  const it = (lp, le, tp, te) => ({ label: both(lp, le), text: both(tp, te || tp) });
  const sections = [
    { key: 'dx', title: both('Rozpoznanie / wynik', 'Diagnosis / result'), items: [
      it('Nazwa choroby', 'Disease', vus ? `Nie ustalono — wariant o niepewnym znaczeniu${disease ? ` w genie związanym m.in. z: ${disease}` : ''}` : disease ? `${disease}${carrier ? ' — nosicielstwo' : ''}` : `Do ustalenia (${tbc})`,
        vus ? `Not established — variant of uncertain significance${disease ? ` in a gene linked to: ${disease}` : ''}` : disease ? `${disease}${carrier ? ' — carrier status' : ''}` : `To be established (${tbcEn})`),
      it('Genotyp', 'Genotype', geno),
      it('Kody', 'Codes', codes ? `${codes}; ORPHA / ICD-10: ${tbc}` : `Do weryfikacji przez lekarza`, codes ? `${codes}; ORPHA / ICD-10: ${tbcEn}` : 'To be verified by the doctor')
    ] },
    { key: 'about', title: both('O chorobie', 'About the condition'), items: [
      it('Częstość', 'Frequency', `Częstość choroby: ${tbc}.${af != null && live.kind === 'small' ? ` Ten wariant w populacji (gnomAD v4): ${af === 0 ? 'nieobecny' : af}.` : ''}`, `Disease frequency: ${tbcEn}.${af != null && live.kind === 'small' ? ` This variant in the population (gnomAD v4): ${af === 0 ? 'absent' : af}.` : ''}`),
      it('Patomechanizm', 'Mechanism', live.kind === 'cnv' ? 'Brak jednej kopii fragmentu chromosomu (ubytek genów w regionie); szczegóły omówi lekarz genetyk.' : `Zmiana w genie ${gene}${sci.predictors?.lof ? ' typu utraty funkcji (skrócone lub niedziałające białko)' : ''}; szczegóły omówi lekarz genetyk.`,
        live.kind === 'cnv' ? 'One copy of a chromosome segment is missing (loss of the genes in the region); details from the clinical geneticist.' : `A change in the ${gene} gene${sci.predictors?.lof ? ' causing loss of function (shortened or non-working protein)' : ''}; details from the clinical geneticist.`),
      it('Objawy, penetracja i ekspresja', 'Symptoms, penetrance and expression', vus ? 'Nie wiadomo, czy ta zmiana ma związek z chorobą.' : carrier ? 'Nosiciele są zwykle zdrowi; choroba rozwija się, gdy zmienione są obie kopie genu.' : 'Objawy i ich nasilenie mogą się różnić nawet w jednej rodzinie; omówi je lekarz genetyk.',
        vus ? 'It is not known whether this change is linked to disease.' : carrier ? 'Carriers are usually healthy; the disease develops when both copies of the gene are changed.' : 'Symptoms and their severity can vary, even within one family; the clinical geneticist will discuss them.'),
      it('Zależność od wieku', 'Age dependence', `Do omówienia z lekarzem genetykiem.`, 'To be discussed with the clinical geneticist.')
    ] },
    { key: 'prog', title: both('Rokowanie', 'Outlook'), items: [
      it('Wyleczenie', 'Cure', carrier ? 'Nosicielstwo nie wymaga leczenia.' : 'Zmiany genetycznej nie da się usunąć; opieka i leczenie zależą od objawów.', carrier ? 'Carrier status needs no treatment.' : 'The genetic change cannot be removed; care and treatment depend on the symptoms.'),
      it('Jakość życia i samodzielność', 'Quality of life and independence', carrier ? 'Nosicielstwo zwykle nie wpływa na codzienne życie.' : 'Zależą od przebiegu; wczesna opieka specjalistów pomaga.', carrier ? 'Carrier status usually does not affect daily life.' : 'They depend on the course; early specialist care helps.')
    ] },
    { key: 'risk', title: both('Ryzyko dla rodziny', 'Family risk'), items: [
      it('Sposób dziedziczenia', 'Inheritance', vus ? `${inh} (dla choroby związanej z genem); znaczenie tej zmiany jest niepewne` : inh, vus ? `${inhEn} (for the gene’s disease); the significance of this change is uncertain` : inhEn),
      it('Potomstwo', 'Children', kids?.risk || pl(pr.hereditaryExplanation) || tbc, kids?.riskEn || en(pr.hereditaryExplanation) || tbcEn),
      it('Rodzice i rodzeństwo', 'Parents and siblings', [par?.risk && `Rodzice: ${par.risk}`, sibs?.risk && `Rodzeństwo: ${sibs.risk}`].filter(Boolean).join('. ') || tbc, [par?.riskEn && `Parents: ${par.riskEn}`, sibs?.riskEn && `Siblings: ${sibs.riskEn}`].filter(Boolean).join('. ') || tbcEn),
      it('Inni krewni i diagnostyka prenatalna', 'Other relatives and prenatal diagnosis', vus ? 'Nie wykonuje się badań krewnych ani diagnostyki prenatalnej w kierunku wariantu o niepewnym znaczeniu.' : 'Możliwe po poradzie genetycznej — zakres ustala lekarz genetyk.', vus ? 'No testing of relatives or prenatal diagnosis for a variant of uncertain significance.' : 'Possible after genetic counselling — the scope is set by the clinical geneticist.')
    ] },
    { key: 'rec', title: both('Zalecenia', 'Recommendations'), items: [
      it('Profilaktyka i nadzór', 'Prevention and surveillance', carrier ? 'Nie dotyczy (nosicielstwo).' : 'Zakres i wiek rozpoczęcia badań kontrolnych ustala lekarz genetyk lub specjalista według aktualnych zaleceń.', carrier ? 'Not applicable (carrier).' : 'The scope and starting age of check-ups are set by the clinical geneticist or specialist according to current guidelines.'),
      it('Leczenie', 'Treatment', carrier ? 'Nie dotyczy.' : 'Zgodnie z objawami, według zaleceń specjalistów.', carrier ? 'Not applicable.' : 'According to symptoms, as advised by specialists.'),
      it('Dalsze postępowanie', 'Next steps', (pr.simpleSteps?.pl || [])[0] || 'Konsultacja w poradni genetycznej.', (pr.simpleSteps?.en || [])[0] || 'Consultation at a genetic counselling clinic.')
    ] },
    { key: 'support', title: both('Wsparcie', 'Support'), items: [
      it('Organizacje pacjentów', 'Patient organisations', 'Do wskazania przez lekarza (organizacje dla tej choroby).', 'To be suggested by the doctor (organisations for this condition).'),
      it('Placówki medyczne', 'Medical centres', 'Poradnie genetyczne (NFZ, ze skierowaniem), sieci ERN i ośrodki eksperckie chorób rzadkich — zobacz „Gdzie się zgłosić po wyniku”.', 'Genetic counselling clinics (NFZ, with a referral), ERN networks and rare-disease expert centres.')
    ] }
  ];
  c.patientCard = {
    byRules: true,
    title: both('Pisemna karta informacyjna dla pacjenta', 'Written information sheet for the patient'),
    subtitle: both(disease && !vus ? disease : gene || geno, disease && !vus ? disease : gene || geno),
    sections,
    footer: both('Karta ma charakter informacyjny i nie zastępuje konsultacji lekarskiej. Przygotowana przez reguły aplikacji (bez AI) na podstawie wyniku i baz danych — wymaga weryfikacji przez lekarza genetyka przed przekazaniem pacjentowi.', 'This sheet is for information only and does not replace a medical consultation. Prepared by the application rules (no AI) from the result and databases — must be checked by a clinical geneticist before it is given to the patient.')
  };
}

/** A parent in the pedigree: never the proband; named as a parent, or II-1/II-2 in the offline layout (proband in III). */
function isParent(m, c) {
  if (!m || m.proband) return false;
  const name = `${m.name?.pl || ''} ${m.name?.en || ''} ${m.label || ''}`;
  // the parent words as whole words, and not grandparents, aunts, uncles or godparents
  if (/dziad|babci|babka|grand|sister|brother|siostr|brat|ciotk|wuj|stryj|aunt|uncle|god|chrzest|teś|teść|in-law/i.test(name)) return false;
  if (/(?<![\p{L}])(?:ojciec|matka|rodzic\p{L}*|father|mother|parents?)(?![\p{L}'’])/iu.test(name)) return true;
  const proband = (c.pedigreeMembers || []).find((x) => x.proband);
  return /^II-[12]$/.test(m.id || '') && /^III/.test(proband?.id || proband?.gen || '');
}

/** One sentence with what the live databases said (ClinVar, gnomAD, ClinGen HI) — { pl, en }. */
function dbFactsSentence(c, live) {
  let dbLine = '';
  if (live.kind === 'small') {
    dbLine = (c.scienceAnalysis?.variants || [])
      .map((x) => `${x.gene} ${x.hgvsc}: ClinVar ${x.clinvar ? `${x.clinvar.classification}${x.clinvar.stars ? ` (${'★'.repeat(x.clinvar.stars)})` : ''}, ${x.clinvar.accession}` : '— nie znaleziono'}${x.gnomadAF ? `; gnomAD AF ${x.gnomadAF}` : ''}`)
      .join('; ');
    const g0 = c.scienceAnalysis?.variants?.[0]?.gene;
    const hi = g0 && c.scienceAnalysis?.clingen?.genes?.[g0]?.dosage?.hi;
    if (hi != null && HI_PL[hi]) dbLine += `; ClinGen haploinsuficjencja ${g0}: ${hi} (${HI_PL[hi]})`;
  } else {
    const best = live.clinvar?.rows?.[0];
    const rows = live.clinvar?.rows || [];
    const nP = rows.filter((r) => /pathogenic/i.test(r.classification) && !/benign|uncertain|conflict/i.test(r.classification)).length;
    const nB = rows.filter((r) => /benign/i.test(r.classification) && !/pathogenic/i.test(r.classification)).length;
    const nU = rows.length - nP - nB;
    dbLine = `CNV chr${live.cnv.chr}:${live.cnv.start}-${live.cnv.end} (${live.assembly}${live.assemblyInferred ? ' — genom referencyjny wywnioskowany, opis go nie podaje' : ''}): ClinVar — ${live.clinvar?.count ?? 0} ${plOverlap(live.clinvar?.count ?? 0)} CNV${best ? `, najbliższy ${best.accession}: ${best.classification} (pokrycie ${Math.round(best.overlap * 100)}%)` : ''}${rows.length ? `; wśród ${rows.length} najbliższych: ${nP} (prawdop.) patogennych, ${nU} niepewnych/sprzecznych, ${nB} (prawdop.) łagodnych` : ''}${c.scienceAnalysis?.clingenCnvNote ? `. ${c.scienceAnalysis.clingenCnvNote}` : ''}`;
  }
  const pl = `${c.hgvsInvalid ? 'UWAGA: zapis wariantu nie zgadza się z sekwencją referencyjną (literówka lub błąd odczytu) — interpretacja i badania rodziny wstrzymane do potwierdzenia w laboratorium. ' : ''}Dane z baz (na żywo ${live.checkedAt}): ${String(dbLine).replace(/[.\s]+$/, '')}.`;
  return { pl, en: toEn(pl) };
}

/** Writes the live results into the case (only fields backed by a database response). */
export function applyLiveData(c, live) {
  if (!live) return c;
  const geneBefore = c.variant?.gene || '';
  c.live = live;
  c.variant = c.variant || {};
  c.scienceAnalysis = c.scienceAnalysis || {};
  c.integrityAndProvenance = c.integrityAndProvenance || {};
  c.dashboardTelemetry = c.dashboardTelemetry || {};
  const when = `na żywo ${live.checkedAt}`;
  const sources = [];
  const notes = [];

  if (live.kind === 'small') {
    const v = live.vep;
    if (live.geneAmbiguous) {
      notes.push(`Opis wymienia kilka genów (${(live.genesTried || []).join(', ')}) i nie wiadomo, którego dotyczy ${live.query.split(':')[1]} — dane z baz pokazano dla ${live.query.split(':')[0]}. Sprawdź gen w wyniku laboratorium.`);
    }
    if (v) {
      if (v.gene && !live.geneAmbiguous) c.variant.gene = v.gene;
      c.variant.transcript = v.transcript || c.variant.transcript;
      if (v.hgvsp) c.variant.hgvs_p = v.hgvsp;
      c.variant.genomic_grch38 = `${v.vcf} (${v.assembly})`;
      c.variant.rsid = v.rsid || 'brak rsID';
      c.variant.consequence = both(
        `${v.consequence} (wpływ: ${v.impact || '—'}) — Ensembl VEP, ${v.transcript || ''}`,
        `${v.consequence} (impact: ${v.impact || '—'}) — Ensembl VEP, ${v.transcript || ''}`
      );
      sources.push({ db: 'Ensembl VEP', version: v.assembly, id: v.vcf, status: `Sprawdzono ${when}` });
      if (v.predictors) {
        const rows = predictorEvidence(v.predictors);
        const lof = /frameshift|stop_gained|splice_acceptor|splice_donor|start_lost/.test(v.consequence || '');
        c.scienceAnalysis.predictors = {
          consequence: v.consequence,
          lof,
          rows: rows.map((r) => ({ name: r.name, value: r.value, code: r.evidence?.code || '', strength: r.evidence?.strength || '' })),
          note: lof
            ? 'Wariant typu utraty funkcji (LoF) — predyktory missense (REVEL, AlphaMissense, SIFT, PolyPhen) go nie dotyczą; istotna jest ocena mechanizmu LoF w genie.'
            : 'Predyktory in silico są dowodem pomocniczym (PP3/BP4) — nie stanowią klasyfikacji wariantu. Progi: REVEL/CADD — ClinGen (Pejaver 2022), SpliceAI — ClinGen (Walker 2023).'
        };
        sources.push({ db: 'Predyktory in silico', version: 'VEP: AlphaMissense, REVEL, CADD, SpliceAI', id: v.vcf, status: `${rows.length} wyników • sprawdzono ${when}` });
      }
    } else {
      sources.push({ db: 'Ensembl VEP', version: 'GRCh38', id: live.query, status: `Nie rozpoznano wariantu (${live.vepError || 'brak wyniku'})` });
      notes.push(`Ensembl VEP nie rozpoznał zapisu „${live.query}” — sprawdź transkrypt i notację HGVS.`);
    }

    const cv = live.clinvar;
    c.scienceAnalysis.clinvar = cv
      ? {
          variationId: cv.accession,
          significance: `${cv.classification}${cv.conditions.length ? ` — ${cv.conditions.join('; ')}` : ''}`,
          stars: cv.stars ? `${'★'.repeat(cv.stars)}${'☆'.repeat(4 - cv.stars)} (${cv.reviewStatus}${cv.lastEvaluated ? `, ocena ${cv.lastEvaluated}` : ''})` : cv.reviewStatus || 'brak gwiazdek',
          url: cv.url
        }
      : { variationId: '—', significance: live.clinvarError ? `błąd zapytania (${live.clinvarError})` : 'nie znaleziono w ClinVar', stars: '' };
    sources.push({
      db: 'ClinVar',
      version: 'NCBI E-utilities',
      id: cv?.accession || live.query,
      status: cv ? `${cv.classification} • sprawdzono ${when}` : live.clinvarError ? `Błąd zapytania — do weryfikacji` : `Nie znaleziono — sprawdzono ${when}`
    });

    const g = live.gnomad;
    if (g) {
      c.scienceAnalysis.gnomad = g.found
        ? {
            variantId: g.id,
            globalAF: `${fmtAf(g.af)} (AC ${g.ac} / AN ${g.an}, homozygoty: ${g.hom})`,
            summaryPl: `gnomAD v4 (eksomy + genomy), sprawdzono ${when}.`,
            summaryEn: `gnomAD v4 (exomes + genomes), checked live ${live.checkedAt}.`
          }
        : {
            variantId: g.id,
            globalAF: 'nieobecny w gnomAD v4',
            summaryPl: `Wariantu nie ma w gnomAD v4 (sprawdzono ${when}).`,
            summaryEn: `Variant absent from gnomAD v4 (checked live ${live.checkedAt}).`
          };
      sources.push({ db: 'gnomAD', version: 'v4 (GraphQL)', id: g.id, status: g.found ? `AF ${fmtAf(g.af)} • sprawdzono ${when}` : `Nieobecny • sprawdzono ${when}` });
      c.dashboardTelemetry.cond1 = {
        title: both('Częstość gnomAD v4', 'gnomAD v4 frequency'),
        sub: both(g.found ? `AC ${g.ac} / AN ${g.an}` : 'nieobecny w bazie', g.found ? `AC ${g.ac} / AN ${g.an}` : 'absent'),
        val: g.found ? fmtAf(g.af) : '0',
        unit: 'AF',
        activeTick: 2
      };
    } else if (live.gnomadError) {
      sources.push({ db: 'gnomAD', version: 'v4', id: v?.vcf || '—', status: 'Błąd zapytania — do weryfikacji' });
    }

    c.dashboardTelemetry.card2 = {
      title: both('ClinVar (na żywo)', 'ClinVar (live)'),
      sub: cv ? cv.accession : 'nie znaleziono',
      badgeVal: cv ? cv.classification.split(/[/;,]/)[0].trim().slice(0, 18) : '—',
      badgeUnit: cv && cv.stars ? '★'.repeat(cv.stars) : ' '
    };
  }

  if (live.kind === 'cnv') {
    const asm = live.assembly;
    const genes = live.genes?.[asm] || [];
    c.variant.genomic_grch38 = `chr${live.cnv.chr}:${live.cnv.start}–${live.cnv.end} (${asm}${live.assemblyInferred ? ', wywnioskowane' : ''})`;
    c.variant.consequence = both(
      `Geny kodujące białka w regionie (${asm}, Ensembl): ${genes.join(', ') || 'brak'} • ${live.cnv.sizeKb} kb`,
      `Protein-coding genes in region (${asm}, Ensembl): ${genes.join(', ') || 'none'} • ${live.cnv.sizeKb} kb`
    );
    if (live.assemblyInferred) {
      const other = asm === 'GRCh37' ? 'GRCh38' : 'GRCh37';
      notes.push(
        `Opis nie podaje genomu referencyjnego.${live.assemblyNote ? ` ${String(live.assemblyNote).replace(/[.\s]+$/, '')}.` : ''} W ${other} ten sam zakres obejmuje: ${(live.genes?.[other] || []).join(', ') || '—'}.`
      );
    }
    sources.push({ db: 'Ensembl overlap', version: asm, id: `chr${live.cnv.chr}:${live.cnv.start}-${live.cnv.end}`, status: `Sprawdzono ${when}` });

    const rows = live.clinvar?.rows || [];
    const best = rows[0];
    // overlapping CNVs are other people's results: show how they are classified, never one of them as "the" class
    const isP = (r) => /pathogenic/i.test(r.classification) && !/benign|uncertain|conflict/i.test(r.classification);
    const isB = (r) => /benign/i.test(r.classification) && !/pathogenic/i.test(r.classification);
    const nP = rows.filter(isP).length, nB = rows.filter(isB).length, nU = rows.length - nP - nB;
    const dist = rows.length ? `${nP} P/LP, ${nU} VUS/sprzeczne, ${nB} B/LB` : '';
    c.scienceAnalysis.clinvar = live.clinvar
      ? {
          variationId: best ? best.accession : '—',
          significance: best
            ? `${live.clinvar.count} ${plOverlap(live.clinvar.count)} CNV w ClinVar; wśród ${rows.length} najbliższych: ${dist} (najbliższy ${best.accession}: ${best.classification}, wzajemne pokrycie ${Math.round(best.overlap * 100)}%) — to wpisy innych osób, nie klasyfikacja tego wyniku`
            : `brak nakładających się CNV tego typu w ClinVar`,
          stars: '' // the review stars belong to someone else's entry, not to this result
        }
      : { variationId: '—', significance: `błąd zapytania (${live.clinvarError})`, stars: '' };
    rows.forEach((r) =>
      sources.push({ db: 'ClinVar CNV', version: asm, id: r.accession, status: `${r.classification} • pokrycie ${Math.round(r.overlap * 100)}%` })
    );
    if (!rows.length) sources.push({ db: 'ClinVar CNV', version: asm, id: '—', status: live.clinvarError ? 'Błąd zapytania — do weryfikacji' : `Brak nakładających się CNV — sprawdzono ${when}` });
    c.scienceAnalysis.gnomad = {
      variantId: '—',
      globalAF: 'CNV — nie sprawdzano',
      summaryPl: 'Częstość CNV (gnomAD-SV) nie jest sprawdzana automatycznie.',
      summaryEn: 'CNV frequency (gnomAD-SV) is not checked automatically.'
    };
    c.dashboardTelemetry.card2 = {
      title: both('ClinVar CNV (na żywo)', 'ClinVar CNV (live)'),
      sub: live.clinvar?.count != null ? `${live.clinvar.count} ${plOverlap(live.clinvar.count)}` : '—',
      badgeVal: rows.length ? `${nP} P · ${nB} B` : '—',
      badgeUnit: rows.length ? `z ${rows.length}` : ' '
    };
  }

  if (live.kind === 'none' || live.kind === 'error') {
    // nothing could be looked up: never keep model-written database values
    c.scienceAnalysis.clinvar = { variationId: '—', significance: live.kind === 'none' ? 'nie sprawdzono — brak notacji c. lub koordynat' : 'nie sprawdzono — błąd połączenia', stars: '' };
    c.scienceAnalysis.gnomad = { variantId: '—', globalAF: 'nie sprawdzono', summaryPl: '', summaryEn: '' };
  }
  if (live.kind === 'none') {
    sources.push({
      db: 'ClinVar / gnomAD',
      version: '—',
      id: '—',
      status: live.cnvWithoutCoords
        ? 'Nie sprawdzono — delecja/duplikacja opisana bez pozycji genomowych. Wgraj PDF z wynikiem lub dopisz koordynaty (np. chr12:21007962-21392730), potem „Sprawdź w bazach”'
        : 'Nie sprawdzono — w opisie brak notacji c. lub koordynat'
    });
    if (live.cnvWithoutCoords) {
      notes.push('Zmiana liczby kopii (CNV) jest opisana bez pozycji genomowych, więc nie można jej porównać z ClinVar. Dodaj koordynaty z wyniku laboratorium.');
    }
  }
  if (live.kind === 'error') {
    sources.push({ db: 'Bazy danych', version: '—', id: '—', status: `Błąd połączenia (${live.error}) — do weryfikacji` });
  }

  // ClinGen: gene-disease validity + dosage sensitivity
  if (live.clingen) {
    const cg = live.clingen;
    c.scienceAnalysis.clingen = cg;
    for (const [g, e] of Object.entries(cg.genes || {})) {
      for (const v of (e.validity || []).slice(0, 4)) {
        sources.push({ db: 'ClinGen validity', version: g, id: v.mondo || v.id.slice(0, 24), status: `${v.d} • ${v.moi} • ${v.cls}${v.panel ? ` • ${v.panel}` : ''}` });
      }
      if (e.dosage && live.kind === 'cnv') {
        sources.push({ db: 'ClinGen dosage', version: g, id: `HI ${e.dosage.hi ?? '—'} / TS ${e.dosage.ts ?? '—'}`, status: `Haploinsuficjencja: ${HI_PL[e.dosage.hi] || 'nie oceniono'}` });
      }
    }
    for (const r of cg.regions || []) sources.push({ db: 'ClinGen region', version: r.id, id: r.name, status: `HI ${r.hi ?? '—'} (${HI_PL[r.hi] || 'nie oceniono'}) • TS ${r.ts ?? '—'}` });
    if (live.kind === 'cnv') {
      const isDel = !live.cnv?.isDup;
      const genesHI = Object.entries(cg.genes || {}).filter(([, e]) => e.dosage && (isDel ? [2, 3].includes(e.dosage.hi) : [2, 3].includes(e.dosage.ts)));
      const genesAR = Object.entries(cg.genes || {}).filter(([, e]) => (e.dosage && e.dosage.hi === 30) || (e.validity || []).some((v) => v.valid && v.moi === 'AR')).map(([g]) => g);
      const parts = [];
      if (genesHI.length) parts.push(`${isDel ? 'Delecja' : 'Duplikacja'} obejmuje gen(y) z udowodnioną wrażliwością na dawkę (ClinGen): ${genesHI.map(([g, e]) => `${g} (${isDel ? 'HI' : 'TS'} ${isDel ? e.dosage.hi : e.dosage.ts})`).join(', ')}.`);
      if (genesAR.length) parts.push(`Geny chorób AR w regionie (ClinGen): ${genesAR.join(', ')} — istotne przy delecji homozygotycznej lub drugim wariancie.`);
      const keyRegion = (cg.regions || []).find((r) => (isDel ? [2, 3].includes(r.hi) : [2, 3].includes(r.ts)));
      if (keyRegion) parts.unshift(`Zmiana pokrywa się z regionem ClinGen o udowodnionej wrażliwości na dawkę: ${keyRegion.name} (${keyRegion.id}, ${isDel ? 'HI' : 'TS'} ${isDel ? keyRegion.hi : keyRegion.ts}, wzajemne pokrycie ${keyRegion.overlap}%).`);
      if (!genesHI.length && !genesAR.length && !keyRegion) parts.push(`ClinGen nie ocenił wrażliwości na dawkę żadnego genu w tym regionie${(cg.cnvGenesWithoutDosage || []).length ? ` (${cg.cnvGenesWithoutDosage.slice(0, 6).join(', ')})` : ''}.`);
      c.scienceAnalysis.clingenCnvNote = parts.join(' ');
    }
    if (!Object.keys(cg.genes || {}).length && !(cg.regions || []).length) {
      sources.push({ db: 'ClinGen', version: cg.created || '—', id: '—', status: 'Brak kuracji dla genów tego wariantu' });
    }
  }
  if (Array.isArray(live.omim)) {
    c.scienceAnalysis.omim = live.omim.map((r) => ({
      gene: r.gene,
      geneMim: r.geneMim,
      phenotypes: r.phenotypes.map((p) => ({
        mim: p.mim,
        name: p.name,
        inheritancePl: p.inheritance?.pl || '',
        inheritanceEn: p.inheritance?.en || '',
        inheritanceSource: p.inheritance?.source || (p.inheritance ? 'Monarch/HPO' : ''),
        onset: p.onset || [],
        synopsis: p.synopsis || []
      }))
    }));
    for (const r of live.omim) {
      if (!r.phenotypes.length) {
        sources.push({ db: 'OMIM', version: 'Ensembl / NCBI', id: r.geneMim ? `*${r.geneMim} ${r.gene}` : r.gene, status: r.error ? 'Błąd zapytania — do weryfikacji' : 'Brak chorób przypisanych do genu w OMIM' });
      }
      for (const p of r.phenotypes) {
        sources.push({ db: 'OMIM', version: r.gene, id: `#${p.mim}`, status: `${p.name}${p.inheritance?.pl ? ` • ${p.inheritance.pl}` : ''}` });
      }
    }
  }
  sources.push({ db: 'ACMG/AMP', version: '—', id: '—', status: 'Nie oceniano automatycznie — klasyfikacja z wyniku laboratorium' });
  c.integrityAndProvenance.sources = sources;
  if (notes.length) {
    const prev = c.integrityAndProvenance.uncertaintyNote || {};
    c.integrityAndProvenance.uncertaintyNote = both(`${notes.join(' ')} ${dropOldDbNotes(prev.pl)}`.trim(), `${notes.join(' ')} ${dropOldDbNotes(prev.en)}`.trim());
  }
  if (live.kind === 'small' || live.kind === 'cnv') {
    const cvd = c.integrityAndProvenance.classificationVsDiagnosis || {};
    c.integrityAndProvenance.classificationVsDiagnosis = both(
      String(cvd.pl || '').replace(/Nie sprawdzono ClinVar, gnomAD ani kryteriów ACMG/, `ClinVar i ${live.kind === 'cnv' ? 'Ensembl' : 'gnomAD'} sprawdzono na żywo (${live.checkedAt}, Poziom 3); kryteriów ACMG nie oceniano`) ||
        `Dane ClinVar/${live.kind === 'cnv' ? 'Ensembl' : 'gnomAD'} sprawdzono na żywo (${live.checkedAt}); kryteriów ACMG nie oceniano automatycznie.`,
      String(cvd.en || '').replace(/ClinVar, gnomAD and ACMG criteria were NOT checked/, `ClinVar and ${live.kind === 'cnv' ? 'Ensembl' : 'gnomAD'} were checked live (${live.checkedAt}, Level 3); ACMG criteria were not assessed`) ||
        `ClinVar/${live.kind === 'cnv' ? 'Ensembl' : 'gnomAD'} were checked live (${live.checkedAt}); ACMG criteria were not assessed automatically.`
    );
  }
  // further variants in the same report (e.g. compound heterozygosity)
  if (live.kind === 'small') {
    const all = [live, ...(live.others || [])];
    c.scienceAnalysis.variants = all.map((r, i) => ({
      n: i + 1,
      query: r.query,
      gene: r.vep?.gene || r.query.split(':')[0],
      hgvsc: (r.vep?.hgvsc || '').split(':')[1] || r.query.split(':')[1],
      hgvsp: r.vep?.hgvsp || '',
      transcript: r.vep?.transcript || '',
      vcf: r.vep?.vcf || '',
      consequence: r.vep?.consequence || '',
      clinvar: r.clinvar ? { accession: r.clinvar.accession, classification: r.clinvar.classification, stars: r.clinvar.stars, url: r.clinvar.url } : null,
      gnomadAF: r.gnomad ? (r.gnomad.found ? fmtAf(r.gnomad.af) : 'nieobecny') : '',
      hom: r.gnomad?.found ? r.gnomad.hom : null,
      ambiguous: !!r.geneAmbiguous,
      error: r.vepError || '',
      hgvsCheck: r.hgvsCheck || null
    }));
    // HGVS notation check (VariantValidator) for every variant
    for (const r of all) {
      const h = r.hgvsCheck;
      if (!h) continue;
      const label = r.query;
      if (h.status === 'invalid') {
        notes.push(`UWAGA: zapis ${label} nie zgadza się z sekwencją referencyjną (${h.reason}). Najczęściej to literówka lub błąd odczytu — porównaj z oryginałem wyniku; dane z baz dla tego zapisu mogą dotyczyć innego wariantu.`);
        sources.push({ db: 'VariantValidator', version: 'GRCh38', id: label, status: `Błędny zapis — ${h.reason}` });
      } else if (h.status === 'corrected') {
        notes.push(`Zapis ${label} znormalizowano do ${h.normalized} (zasady HGVS).`);
        sources.push({ db: 'VariantValidator', version: 'GRCh38', id: h.normalized, status: `Poprawiony zapis (było: ${label.split(':')[1]}) • ${h.protein || ''}` });
      } else if (h.status === 'valid') {
        sources.push({ db: 'VariantValidator', version: 'GRCh38', id: h.normalized, status: `Zapis poprawny • ${h.protein || ''} • sprawdzono ${when}` });
      } else {
        sources.push({ db: 'VariantValidator', version: '—', id: label, status: 'Nie sprawdzono (błąd połączenia)' });
      }
      if (h.proteinMismatch) {
        notes.push(`Zapis białkowy w wyniku (${h.labProtein}) różni się od przewidywanego dla ${h.normalized} (${h.protein}) — sprawdź oryginał wyniku.`);
      }
    }
    c.hgvsInvalid = all.some((r) => r.hgvsCheck?.status === 'invalid');
    for (const r of live.others || []) {
      sources.push({ db: 'Ensembl VEP', version: 'wariant dodatkowy', id: r.vep?.vcf || r.query, status: r.vep ? `${r.query} • sprawdzono ${when}` : `Nie rozpoznano ${r.query}` });
      sources.push({ db: 'ClinVar', version: 'wariant dodatkowy', id: r.clinvar?.accession || r.query, status: r.clinvar ? `${r.clinvar.classification} • sprawdzono ${when}` : `Nie znaleziono — sprawdzono ${when}` });
      if (r.geneAmbiguous) notes.push(`Nie wiadomo, którego genu dotyczy ${r.query.split(':')[1]} — sprawdź w wyniku.`);
    }
    // two (or more) variants in one gene → compound heterozygosity question (phase)
    const byGene = {};
    for (const x of c.scienceAnalysis.variants) if (x.gene && !/^NM_/.test(x.gene)) (byGene[x.gene] = byGene[x.gene] || []).push(x);
    const gene2 = Object.keys(byGene).find((g) => byGene[g].length >= 2);
    if (gene2) {
      // negated mentions ("wykluczono układ trans", "not in cis") say the opposite — drop them before reading the phase
      const txt = `${c.rawText?.pl || ''} ${c.rawText?.en || ''}`
        .replace(/(?:wykluczon\p{L}*|nie\s+(?:jest\s+|są\s+)?(?:w\s+)?|excluded|not\s+(?:in\s+)?)\s*(?:układ\p{L}*\s+|configuration\s+)?(?:trans|cis)\b/giu, ' ');
      const phase = /\bw\s+trans\b|\btrans\b|na\s+różnych\s+allelach|in\s+trans|złożon\p{L}*\s+heterozygot|compound\s+heterozyg/iu.test(txt)
        ? 'trans'
        : /\bw\s+cis\b|\bcis\b|na\s+tym\s+samym\s+allelu|in\s+cis/i.test(txt) ? 'cis' : 'unknown';
      c.compoundHet = { gene: gene2, variants: byGene[gene2].map((x) => x.hgvsc), phase };
      notes.push(
        phase === 'trans'
          ? `Dwa warianty w genie ${gene2} opisane jako w trans (złożona heterozygota) — istotne dla chorób autosomalnie recesywnych.`
          : phase === 'cis'
            ? `Dwa warianty w genie ${gene2} opisane jako w cis (ten sam allel) — drugi allel może być prawidłowy; dla chorób AR to zwykle nosicielstwo.`
            : `Dwa warianty w genie ${gene2}, faza nieznana (cis czy trans?) — dla chorób AR rozstrzyga ją badanie rodziców (segregacja).`
      );
      sources.push({ db: 'Układ wariantów', version: gene2, id: c.compoundHet.variants.join(' + '), status: phase === 'trans' ? 'w trans (z opisu)' : phase === 'cis' ? 'w cis (z opisu)' : 'Faza nieznana — zbadaj rodziców' });
    }
    // re-attach notes that were collected after the first write
    if (notes.length) {
      const prev = c.integrityAndProvenance.uncertaintyNote || {};
      const plPrev = dropOldDbNotes(prev.pl);
      const add = notes.filter((n) => !plPrev.includes(n));
      if (add.length || plPrev !== String(prev.pl || '')) c.integrityAndProvenance.uncertaintyNote = both(`${add.join(' ')} ${plPrev}`.trim(), `${add.join(' ')} ${dropOldDbNotes(prev.en)}`.trim());
    }
  }
  c.dashboardTelemetry.qcStatus = both(`Dane z baz: na żywo ${live.checkedAt}`, `Database data: live ${live.checkedAt}`);
  applyInheritance(c, live);
  refreshReportTexts(c, live, geneBefore);
  ensurePatientCard(c, live);
  verifyCardCodes(c);
  // a variant notation that does not match the reference: interpretation is on hold, so no risk numbers either
  if (c.hgvsInvalid) {
    const t = (c.dashboardTelemetry = c.dashboardTelemetry || {});
    t.cond2 = { ...(t.cond2 || {}), sub: both('wstrzymane — zapis wariantu do potwierdzenia', 'on hold — variant notation to be confirmed'), val: '—', unit: '', activeTick: 1 };
    t.gauge = { ...(t.gauge || {}), val: '—', unit: both('wstrzymane', 'on hold'), dashArray: '0 302' };
    if (t.card1) t.card1.badgeUnit = '?';
  }
  return c;
}
