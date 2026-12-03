/**
 * General Clinical Genetics Case Analyzer (Multi-Domain: Monogenic AD/AR/XL, Cytogenetics, Oncogenetics)
 * Generates both a Simple Patient Report and an Extended Specialist Doctor Report.
 */

import { AI_PROXY_URL } from './ai-config.js?v=202612031742';

export const aiProxyEnabled = () => Boolean(AI_PROXY_URL);

/**
 * Tolerant JSON reader for model output: strips code fences and prose around the object,
 * removes trailing commas and, for an answer cut off at the end, closes open strings/brackets.
 */
export function parseModelJson(text) {
  const t = String(text || '').replace(/^﻿/, '').replace(/```(?:json)?/gi, '').trim();
  const tryParse = (x) => { try { return JSON.parse(x); } catch (e) { return null; } };
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const starts = [];
  for (let i = 0; i < t.length && starts.length < 20; i++) if (t[i] === '{') starts.push(i);
  // from each "{" in turn (prose before the object may contain braces):
  // 1) a complete object, as is or without trailing commas; 2) a cut-off answer, repaired
  for (const st of starts) {
    const s = t.slice(st);
    const end = s.lastIndexOf('}');
    for (const cand of [s, end > 0 ? s.slice(0, end + 1) : null]) {
      if (!cand) continue;
      const v = tryParse(cand) || tryParse(stripTrailingCommas(cand));
      if (isObj(v)) return v;
    }
    const r = repairTruncated(s);
    if (isObj(r) && Object.keys(r).length) return r;
  }
  return null;
}

/** Removes "," before "}" / "]" outside strings only (text inside strings stays as written). */
function stripTrailingCommas(s) {
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { out += ch; if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === ',') { const rest = s.slice(i + 1).match(/^\s*([}\]])/); if (rest) continue; }
    out += ch;
  }
  return out;
}

/**
 * JSON-aware repair: walks the text with a small state machine (object: key → colon → value → comma; array: value → comma),
 * remembers the last point where a value was complete, cuts there and closes the open containers.
 * A string value cut in the middle is kept (closed); a cut key, number or literal is dropped.
 */
function repairTruncated(s) {
  const stack = []; // { t: '{' | '[', exp: 'key' | 'colon' | 'value' | 'comma' }
  let safe = null; // { at, closers }
  const closers = () => stack.map((c) => (c.t === '{' ? '}' : ']')).reverse().join('');
  const valueDone = (at) => { const top = stack[stack.length - 1]; if (top) top.exp = 'comma'; safe = { at, closers: closers() }; };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const top = stack[stack.length - 1];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '{' || ch === '[') {
      if (top && top.exp !== 'value') return null;
      stack.push({ t: ch, exp: ch === '{' ? 'key' : 'value' });
      i++; continue;
    }
    if (ch === '}' || ch === ']') {
      if (!top || (ch === '}') !== (top.t === '{')) return null;
      stack.pop();
      valueDone(i + 1);
      if (!stack.length) return JSON.parse(s.slice(0, i + 1));
      i++; continue;
    }
    if (ch === ',') { if (!top || top.exp !== 'comma') return null; top.exp = top.t === '{' ? 'key' : 'value'; i++; continue; }
    if (ch === ':') { if (!top || top.exp !== 'colon') return null; top.exp = 'value'; i++; continue; }
    if (ch === '"') {
      let j = i + 1, esc = false;
      for (; j < s.length; j++) { if (esc) esc = false; else if (s[j] === '\\') esc = true; else if (s[j] === '"') break; }
      if (j >= s.length) {
        // cut inside a string: keep it only if it is a value
        if (top && top.exp === 'value') {
          const body = s.slice(i, esc ? s.length - 1 : s.length);
          const fix = `${body}"${closers()}`;
          try { return JSON.parse(s.slice(0, i) + fix); } catch (e) { /* fall back to the last complete value */ }
        }
        break;
      }
      if (!top) return null;
      if (top.exp === 'key') top.exp = 'colon';
      else if (top.exp === 'value') valueDone(j + 1);
      else return null;
      i = j + 1; continue;
    }
    // number or literal: complete only when a delimiter follows
    const m = s.slice(i).match(/^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?=\s*[,}\]])/);
    if (m && top && top.exp === 'value') { valueDone(i + m[0].length); i += m[0].length; continue; }
    // at the very end: a whole number or literal is kept ("[1,2"), a cut one ("1.", "tru") is dropped
    const tail = s.slice(i).trimEnd();
    if (/^[-\d.eE+a-z]+$/.test(tail)) {
      if (top && top.exp === 'value' && /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)$/.test(tail)) {
        try { return JSON.parse(s.slice(0, i) + tail + closers()); } catch (e) { /* use the last complete value */ }
      }
      break;
    }
    return null; // not JSON (prose)
  }
  // cut right after "key": → the key stays, with no value (null)
  const last = stack[stack.length - 1];
  if (last && last.t === '{' && last.exp === 'value' && /:\s*$/.test(s)) {
    try { return JSON.parse(`${s}null${closers()}`); } catch (e) { /* fall through */ }
  }
  if (!safe) return null;
  try { return JSON.parse(s.slice(0, safe.at) + safe.closers); } catch (e) { return null; }
}

/**
 * Level 1 grid (observation / interpretation / classification ≠ diagnosis). The AI prompt does not ask for it,
 * so it is built here from what the report itself states. Only fills fields that are empty.
 */
/** English for the usual Polish ACMG wording of a lab report (anything else: '' — never a guess). */
function clsToEn(t) {
  const x = String(t || '').trim();
  const M = [[/^prawdopodobnie patogenn\p{L}*/iu, 'Likely pathogenic'], [/^patogenn\p{L}*/iu, 'Pathogenic'], [/^prawdopodobnie łagodn\p{L}*/iu, 'Likely benign'], [/^łagodn\p{L}*/iu, 'Benign'],
    [/^(?:wariant )?o niepewnym znaczeniu|^VUS/iu, 'Variant of uncertain significance (VUS)']];
  for (const [re, en] of M) if (re.test(x)) return x.replace(re, en).replace(/\(([^)]*)\)/, (m, inner) => (/[ąćęłńóśźż]|wariant|rearanżac/i.test(inner) ? '' : m)).trim();
  return '';
}

export function ensureIntegrity(c) {
  if (!c || typeof c !== 'object') return c;
  const pick = (x) => (x && typeof x === 'object' ? x.pl || x.en || '' : String(x || '')).trim();
  const empty = (x) => !pick(x);
  const ip = (c.integrityAndProvenance = c.integrityAndProvenance && typeof c.integrityAndProvenance === 'object' ? c.integrityAndProvenance : {});
  const v = c.variant || {};
  const cls = pick(v.classification);
  if (empty(ip.observedFinding)) {
    // the AI fills fixed-name fields ("genomic_grch38") and tends to add a genome build the report never gave:
    // assembly labels are dropped here — the live check states the build (given or inferred) separately
    const noBuild = (x) => String(x || '').replace(/\s*[(\[]?\s*(GRCh3[78]|hg19|hg38)(,\s*wywnioskowane|,\s*inferred)?\s*[)\]]?/gi, '').trim();
    // fields the AI fills with "nie podano w wyniku" / "brak" / "—" are not part of the observation
    const empty0 = (x) => !x || /^(?:nie podano|brak|n\/?a|nie dotyczy|—|-|not stated|none)\b/i.test(String(x).trim());
    const what = [v.gene, v.transcript && !/band|prążek/i.test(v.transcript) ? v.transcript : '', v.hgvs_c, v.hgvs_p].map(noBuild).filter((x) => x && !empty0(x));
    const uniq = what.filter((x, i) => what.indexOf(x) === i);
    if (uniq.length) {
      const bits = [`Laboratorium opisuje: ${uniq.join(' ')}`];
      const pos = empty0(v.genomic_grch38) ? '' : noBuild(v.genomic_grch38);
      // same position already written (any notation: chr17:…, NC_000017.11:g.…): compare the coordinates themselves
      const coords = (x) => (String(x).match(/\d{4,}/g) || []);
      const have = new Set(coords(uniq.join(' ')));
      if (pos && !(coords(pos).length && coords(pos).every((n) => have.has(n)))) bits.push(`położenie: ${pos}`);
      if (v.germlineLikelihood) bits.push(`zygotyczność/pochodzenie: ${v.germlineLikelihood}`);
      if (pick(v.sampleSource)) bits.push(`materiał: ${pick(v.sampleSource)}`);
      if (cls) bits.push(`klasyfikacja wg wyniku: ${cls}`);
      const clsE = v.classification?.en && v.classification.en !== v.classification.pl ? v.classification.en : clsToEn(cls);
      const en = `Laboratory reports: ${uniq.join(' ')}${clsE ? `; classification per report: ${clsE}` : cls ? '; classification: see the laboratory report' : ''}.`;
      ip.observedFinding = { pl: bits.join('; ') + '.', en };
    }
  }
  // the English side was assembled before the report was translated: rebuild it from the (now English) parts
  const of = ip.observedFinding;
  const clsEn = v.classification?.en && v.classification.en !== v.classification.pl && !LOOKS_POLISH.test(v.classification.en) ? v.classification.en : clsToEn(cls);
  if (of && typeof of === 'object' && clsEn && /^Laboratory reports:.*; classification per report:/.test(of.en || '')) {
    of.en = of.en.replace(/;\s*classification per report:.*$/, `; classification per report: ${clsEn}.`);
  }
  const ii = ip.inferredInterpretation;
  const vb = c.q2Analysis?.verdictBanner;
  if (ii && typeof ii === 'object' && /^Inheritance:/.test(ii.en || '') && vb?.en && vb.en !== vb.pl) {
    const parts = [c.inheritanceMode?.en && `Inheritance: ${c.inheritanceMode.en}.`, vb.en].filter(Boolean);
    ii.en = parts.join(' ');
  }
  if (empty(ip.inferredInterpretation)) {
    const inh = pick(c.inheritanceMode);
    const verdict = pick(c.q2Analysis?.verdictBanner);
    const pl = [inh && `Sposób dziedziczenia: ${inh}.`, verdict].filter(Boolean).join(' ');
    if (pl) ip.inferredInterpretation = { pl, en: [c.inheritanceMode?.en && `Inheritance: ${c.inheritanceMode.en}.`, c.q2Analysis?.verdictBanner?.en].filter(Boolean).join(' ') || pl };
  }
  // the boundary statement itself; a database note already there (e.g. "checked live …") is kept after it
  const bnd = ip.classificationVsDiagnosis && typeof ip.classificationVsDiagnosis === 'object' ? ip.classificationVsDiagnosis : { pl: pick(ip.classificationVsDiagnosis), en: '' };
  if (!/nie pacjenta|opisuje wariant|OFFLINE|rozpoznanie (?:choroby )?wymaga/i.test(bnd.pl || '')) {
    const plB = `${cls ? `Klasyfikacja „${cls}” opisuje wariant, nie pacjenta.` : 'Klasyfikacja opisuje wariant, nie pacjenta.'} Rozpoznanie choroby wymaga zgodności z objawami i wywiadem rodzinnym — ocenia lekarz genetyk.`;
    const enB = 'The classification describes the variant, not the patient. A diagnosis requires a match with the clinical picture and family history — assessed by a clinical geneticist.';
    ip.classificationVsDiagnosis = { pl: `${plB} ${bnd.pl || ''}`.trim(), en: `${enB} ${bnd.en || ''}`.trim() };
  }
  return c;
}

export class AiProxyError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; Object.assign(this, info); }
}

export async function analyzeClinicalCase({ text, imageBase64, imageMimeType, accessCode, lang = "pl" }) {
  if (accessCode && AI_PROXY_URL) {
    return await analyzeWithProxy({ text, imageBase64, imageMimeType, accessCode: accessCode.trim() });
  }
  return analyzeOfflineGeneralGenetics({ text, lang });
}

/** Remaining AI analyses today for an access code (null when unknown). */
export async function aiRemaining(accessCode) {
  if (!AI_PROXY_URL || !accessCode) return null;
  try {
    const r = await fetch(AI_PROXY_URL.replace(/\/$/, '') + '/status', { method: 'POST', headers: { 'X-Access-Code': accessCode.trim() } });
    if (r.status === 401) return { error: 'bad_code' };
    const j = await r.json();
    return { remaining: j.remaining, limit: j.limit, model: j.model || null };
  } catch (e) { return null; }
}

// The proxy asks the model for Polish only (faster); empty "en" values fall back to Polish
function fillEnglish(node) {
  if (Array.isArray(node)) { node.forEach(fillEnglish); return; }
  if (!node || typeof node !== 'object') return;
  if ('pl' in node && 'en' in node) {
    if (Array.isArray(node.pl) && (!Array.isArray(node.en) || !node.en.length || node.en.every((x) => !x))) node.en = node.pl.slice();
    else if (typeof node.pl === 'string' && !node.en) node.en = node.pl;
  }
  if (typeof node.actionPl === 'string' && !node.actionEn) node.actionEn = node.actionPl;
  Object.values(node).forEach(fillEnglish);
}

// a hung connection must not leave the button spinning; a "Pro" model thinks longer before its first word:
// whole answer within 4 min, no silence longer than 2 min
const AI_TOTAL_MS = 240000;
const AI_IDLE_MS = 120000;

/** POST to the AI worker and collect its streamed answer, with the overall / silence time limits. */
async function proxyCall(path, payload, accessCode) {
  const ctl = new AbortController();
  let timedOut = false;
  const total = setTimeout(() => { timedOut = true; ctl.abort(); }, AI_TOTAL_MS);
  let idle = setTimeout(() => { timedOut = true; ctl.abort(); }, AI_IDLE_MS);
  const alive = () => { clearTimeout(idle); idle = setTimeout(() => { timedOut = true; ctl.abort(); }, AI_IDLE_MS); };
  try {
    return await streamProxy(path, payload, accessCode, ctl.signal, alive);
  } catch (e) {
    if (timedOut && !(e instanceof AiProxyError && e.code !== 'network')) throw new AiProxyError('timeout');
    throw e;
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
  }
}

async function analyzeWithProxy({ text, imageBase64, imageMimeType, accessCode }) {
  const { out, meta } = await proxyCall('/analyze', { text, imageBase64: imageBase64 || '', imageMimeType: imageMimeType || '' }, accessCode);
  return parseAnalysis(out, meta, text);
}

async function streamProxy(path, payload, accessCode, signal, alive) {
  let r;
  try {
    r = await fetch(AI_PROXY_URL.replace(/\/$/, '') + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': accessCode },
      body: JSON.stringify(payload),
      signal
    });
  } catch (e) {
    throw new AiProxyError('network');
  }
  if (!r.ok) {
    let j = {};
    try { j = await r.json(); } catch (e) { /* non-JSON */ }
    throw new AiProxyError(j.error || 'upstream', { remaining: j.remaining, limit: j.limit });
  }
  // Streamed NDJSON: {"t":"chunk"} … {"done":true,"remaining":n} | {"error":"…"}
  let out = '', meta = null, buf = '';
  const handle = (line) => {
    if (!line.trim()) return;
    let ev; try { ev = JSON.parse(line); } catch (e) { return; }
    if (typeof ev.t === 'string') out += ev.t;
    else meta = ev;
  };
  try {
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      alive();
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    handle(buf);
  } catch (e) {
    throw new AiProxyError('network');
  }
  if (!meta || meta.error) throw new AiProxyError((meta && meta.error) || 'upstream', { remaining: meta && meta.remaining });
  return { out, meta };
}

/** The AI writes Polish only ({pl}); give every text field its English slot so the rest of the app sees {pl, en}. */
function addEnglishSlots(node) {
  if (Array.isArray(node)) { node.forEach(addEnglishSlots); return; }
  if (!node || typeof node !== 'object') return;
  if ('pl' in node && !('en' in node)) node.en = Array.isArray(node.pl) ? [] : '';
  Object.values(node).forEach(addEnglishSlots);
}

function parseAnalysis(out, meta, text) {
  const parsed = parseModelJson(out);
  if (parsed) addEnglishSlots(parsed);
  // a cut-off answer is accepted only when the core of the report (variant + clinical conclusion) arrived
  const usable = parsed && parsed.variant && parsed.q2Analysis;
  if (!parsed || (meta.truncated && !usable)) {
    // length and stop reason only: the model text may contain case details, so it is not logged
    console.warn('GenCode AI: unusable model output', { length: out.length, finishReason: meta.finishReason || null });
    throw new AiProxyError(meta.truncated ? 'truncated' : 'bad_output', { remaining: meta.remaining, outputLength: out.length });
  }
  if (meta.truncated) {
    parsed.aiTruncated = true;
    const ip = (parsed.integrityAndProvenance ||= {});
    const prev = ip.uncertaintyNote || {};
    ip.uncertaintyNote = {
      pl: `Odpowiedź AI została ucięta (limit długości) — część opisu może być niepełna. ${typeof prev === 'object' ? prev.pl || '' : prev}`.trim(),
      en: `The AI answer was cut off (length limit) — part of the write-up may be incomplete. ${typeof prev === 'object' ? prev.en || '' : prev}`.trim()
    };
  }
  completeFromOffline(parsed, text);
  ensureIntegrity(parsed);
  fillEnglish(parsed);
  parsed.rawText = { pl: text || '', en: text || '' };
  parsed._aiRemaining = meta.remaining;
  parsed.id = "custom_" + Date.now();
  parsed.questions = {
    q1: { pl: "1. Rodowód kliniczny", en: "1. Clinical Pedigree" },
    q2: { pl: "2. Rozpoznanie genetyczne i mechanizm dziedziczenia", en: "2. Genetic Diagnosis & Inheritance Mechanism" },
    q3: { pl: "3. Postępowanie diagnostyczne u członków rodziny", en: "3. Family Diagnostic Management" }
  };
  return parsed;
}

/* ---------------- incomplete AI answers ---------------- */
// sections a report needs; when the AI leaves one out, the app's own rules fill it (and say so)
// (Level 1 grid and the overview tiles are built from the report itself elsewhere: ensureIntegrity / telemetryDefaults)
const CORE_SECTIONS = ['q2Analysis', 'pedigreeMembers', 'patientReport'];

/** Fills sections missing from an AI answer with the local analysis of the same text. Returns the names filled. */
export function completeFromOffline(c, text) {
  if (!c || typeof c !== 'object' || !String(text || '').trim()) return [];
  const missing = (k) => {
    const v = c[k];
    if (k === 'pedigreeMembers') return !Array.isArray(v) || !v.length;
    if (k === 'q2Analysis') return !v || !(v.verdictBanner?.pl || (Array.isArray(v.cards) && v.cards.length));
    if (k === 'patientReport') return !v || !(v.summary?.pl || v.simpleSteps?.pl?.length);
    return !v || typeof v !== 'object' || !Object.keys(v).length;
  };
  const gaps = CORE_SECTIONS.filter(missing);
  if (!gaps.length) return [];
  const off = analyzeOfflineGeneralGenetics({ text });
  const offGene = String(off.variant?.gene || '');
  const aiGene = String(c.variant?.gene || '').trim();
  for (const k of gaps) {
    let part = off[k];
    // the local reading may take a word from a noisy photo for a gene ("TENIS / PTEN"): use the AI's reading of the gene
    if (aiGene && offGene && offGene !== aiGene && !/Gen \/ Locus/.test(aiGene)) part = JSON.parse(JSON.stringify(part).split(offGene).join(aiGene));
    c[k] = part;
  }
  if (!c.variant) c.variant = off.variant;
  // the pedigree is built by the app by design (the AI writes only text): no "incomplete" note for it alone
  if (!gaps.some((k) => k !== 'pedigreeMembers')) return gaps;
  const ip = (c.integrityAndProvenance ||= {});
  const prev = ip.uncertaintyNote || {};
  const pl = 'Odpowiedź AI była niepełna — brakujące części raportu (np. rodowód, uzasadnienie, plan dla rodziny) przygotowały reguły aplikacji.';
  const en = 'The AI answer was incomplete — the missing parts (e.g. pedigree, reasoning, family plan) were prepared by the app rules.';
  if (!String(prev.pl || '').includes('Odpowiedź AI była niepełna')) ip.uncertaintyNote = { pl: `${prev.pl || ''} ${pl}`.trim(), en: `${prev.en || ''} ${en}`.trim() }; // after a cut-off note, if any
  c.aiIncomplete = gaps;
  return gaps;
}

/* ---------------- English for an AI-written case ---------------- */
// the lab text and model-internal fields are never sent; everything else with Polish but no English is
// a text counts as Polish only when it shows it (letters or common words); codes, gene symbols, "Proband" do not
const LOOKS_POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]|\b(?:i|w|z|na|nie|oraz|jest|lub|dla|przez|choroba|badanie|wynik|patogenny|prawdopodobnie|łagodny|niepewnym|znaczeniu|wariant|dziedziczenie|autosomalne|recesywne|dominujące|rodowód|kliniczny|zespół|mutacja|nosiciel|nosicielka|ryzyko|zalecenie|zalecane|rodzice|rodzeństwo|dziecko|dzieci)\b/i;
const NO_TRANSLATE = new Set(['rawText', 'live', 'scienceAnalysis', 'dashboardTelemetry', 'review', 'questions', 'simulator']);

/** Polish texts of a case that have no English yet, as a flat { key: text } map (key = path in the case). */
// what the worker accepts: ≤ 600 keys, ≤ 4000 characters per value, ≤ 60 000 characters of JSON (keys included)
export function collectUntranslated(c, maxChars = 45000, maxKeys = 500) {
  const out = {};
  let size = 0;
  const add = (key, t) => {
    const v = String(t || '').trim();
    if (!v || v.length > 4000 || Object.keys(out).length >= maxKeys || size + v.length + key.length + 8 > maxChars) return;
    out[key] = v;
    size += v.length;
  };
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x, i) => walk(x, `${path}.${i}`)); return; }
    if ('pl' in node && 'en' in node) {
      // no English yet, English = the Polish copy, or "English" that is still Polish
      const english = (t) => /\b(?:the|and|of|for|with|in|is|are|to)\b/i.test(t);
      const needs = (pl, en) => typeof pl === 'string' && LOOKS_POLISH.test(pl) && (!en || en === pl || (LOOKS_POLISH.test(en) && !english(en)));
      if (typeof node.pl === 'string') { if (needs(node.pl, node.en)) add(`${path}.pl`, node.pl); }
      else if (Array.isArray(node.pl)) node.pl.forEach((x, i) => { if (needs(x, Array.isArray(node.en) ? node.en[i] : '')) add(`${path}.pl.${i}`, x); });
      return;
    }
    if (typeof node.actionPl === 'string' && LOOKS_POLISH.test(node.actionPl) && (!node.actionEn || node.actionEn === node.actionPl || LOOKS_POLISH.test(node.actionEn))) add(`${path}.actionPl`, node.actionPl);
    for (const [k, v] of Object.entries(node)) if (!NO_TRANSLATE.has(k) && v && typeof v === 'object') walk(v, path ? `${path}.${k}` : k);
  };
  walk(c, '');
  return out;
}

/** Writes translated texts back as the English side of each field. Returns how many were applied. */
export function applyTranslation(c, map) {
  let n = 0;
  for (const [key, en] of Object.entries(map || {})) {
    if (typeof en !== 'string' || !en.trim()) continue;
    const parts = key.replace(/^\./, '').split('.');
    // only plain data paths: no prototype keys, nothing the translation never covers (lab text, database data)
    if (parts.some((x) => x === '__proto__' || x === 'constructor' || x === 'prototype' || !/^[\w-]+$/.test(x)) || NO_TRANSLATE.has(parts[0])) continue;
    let obj = c;
    // ….pl  → set .en ;  ….pl.<i> → set .en[i] ;  ….actionPl → set .actionEn
    const last = parts[parts.length - 1];
    const idx = /^\d+$/.test(last) && parts[parts.length - 2] === 'pl' ? Number(last) : null;
    const upto = idx !== null ? parts.length - 2 : parts.length - 1;
    for (let i = 0; i < upto && obj; i++) {
      const k = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
      obj = obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : null;
    }
    if (!obj || typeof obj !== 'object') continue;
    if (idx !== null) {
      if (!Array.isArray(obj.pl) || idx >= obj.pl.length) continue;
      // English array as long as the Polish one: untranslated items keep the Polish text, no holes
      if (!Array.isArray(obj.en) || obj.en === obj.pl || obj.en.length < obj.pl.length) obj.en = obj.pl.map((x, i) => (Array.isArray(obj.en) && obj.en[i]) || x);
      obj.en[idx] = en;
      n++;
    }
    else if (last === 'pl' && typeof obj.pl === 'string') { obj.en = en; n++; }
    else if (last === 'actionPl') { obj.actionEn = en; n++; }
  }
  return n;
}

/** Asks the AI worker for English versions of the case's Polish texts (uses one analysis from the daily limit). */
export async function translateCaseToEnglish(c, accessCode) {
  if (!AI_PROXY_URL || !accessCode) throw new AiProxyError('bad_code');
  const texts = collectUntranslated(c);
  const keys = Object.keys(texts);
  if (!keys.length) return { applied: 0, remaining: null };
  const { out, meta } = await proxyCall('/translate', { texts }, accessCode.trim());
  const raw = parseModelJson(out);
  if (!raw) throw new AiProxyError(meta.truncated ? 'truncated' : 'bad_output', { remaining: meta.remaining });
  // accept only the keys that were sent
  const map = {};
  for (const k of keys) if (typeof raw[k] === 'string') map[k] = raw[k];
  const applied = applyTranslation(c, map);
  return { applied, total: keys.length, remaining: meta.remaining, truncated: !!meta.truncated };
}

export function analyzeOfflineGeneralGenetics({ text }) {
  const input = (text || "").trim();

  // Detect genetics domain & genes/karyotypes
  // OFFLINE MODE = text extraction only. It must never invent a classification, database hits or frequencies.
  const karyotypeMatch = input.match(/\b(4[567],[X|Y]{2}[,a-zA-Z0-9();+-]*|der\([0-9;]+\)|t\([0-9;]+\)|trisom|monosom|translokacj)/i);
  const hgvsCMatch = input.match(/c\.[0-9_+*-]+[A-Za-z>?]+/i);
  const hgvsPMatch = input.match(/p\.(\([A-Za-z0-9_*]+\)|[A-Za-z0-9_*]+)/i);
  // "fragment" removed: MLPA/CNV reports say "delecja fragmentu genu" for germline findings
  const isSomaticMentioned = /\bguz|somatycz|\btumou?r|FFPE|tkank\w* nowotwor|tissue/i.test(input);
  // sample material only when the report names it — never assumed
  // read only where the report says what was tested ("Materiał: …", "DNA z krwi …"); a control sample is not it
  const sampleCtx = ((input.match(/(?:materia[łl]\p{L}*(?:\s+(?:badany|biologiczny|do\s+badania))?|rodzaj\s+próbki|typ\s+próbki|próbk\p{L}*|sample(?:\s+type)?|specimen)\s*[:\-–]\s*([^\n;]{0,60})/iu) || [])[1]
    || (input.match(/\b(?:DNA|RNA)\s+(?:\p{L}+\s+){0,2}z\s+((?:krwi|śliny|wymazu|osocza|płynu owodniowego|kosmówki)[^\n.;]{0,30})/iu) || [])[1]
    || (input.match(/\b(?:krew\s+obwodowa|krew\s+EDTA|peripheral\s+blood)\b[^\n.;]{0,20}/i) || [])[0]
    || '').trim();
  const sampleFrom = /kontrol|control/i.test(sampleCtx) ? '' : sampleCtx;
  const sample = /\bEDTA\b|krew|krwi|\bblood\b|leukocyt/i.test(sampleFrom) ? 'blood'
    : /osocz|\bplasma\b|cfDNA|ctDNA/i.test(sampleFrom) ? 'plasma'
    : /ślin|\bsaliva\b/i.test(sampleFrom) ? 'saliva'
    : /wymaz|\bswab\b/i.test(sampleFrom) ? 'swab'
    : /kosmówk|płyn\w* owodniow|amniocyt|\bCVS\b|chorionic|amniotic/i.test(sampleFrom) ? 'prenatal'
    : null;
  const SAMPLE_TXT = {
    blood: { pl: 'Krew obwodowa (wg wyniku)', en: 'Peripheral blood (per report)', id: 'SMP-KREW' },
    plasma: { pl: 'Osocze / cfDNA (wg wyniku)', en: 'Plasma / cfDNA (per report)', id: 'SMP-OSOCZE' },
    saliva: { pl: 'Ślina (wg wyniku)', en: 'Saliva (per report)', id: 'SMP-ŚLINA' },
    swab: { pl: 'Wymaz (wg wyniku)', en: 'Swab (per report)', id: 'SMP-WYMAZ' },
    prenatal: { pl: 'Materiał prenatalny (wg wyniku)', en: 'Prenatal sample (per report)', id: 'SMP-PRENAT' },
    none: { pl: 'Materiał: nie podano w wyniku', en: 'Sample: not stated in the report', id: 'materiał nie podany' }
  }[sample || 'none'];
  const cnvMatch = input.match(/(?<![\p{L}])((?:homo|hetero|hemi)zygot\p{L}*\s+)?(delecj\p{L}*|duplikacj\p{L}*|deletion|duplication|CNV)(?![\p{L}])/iu);
  const exonMatch = input.match(/(?:ekson\p{L}*|exons?)\s+(\d+)\s*(?:[-–]|do|to)\s*(\d+)/iu);
  const coordMatch = input.match(/chr\.?\s*(\d{1,2}|X|Y)\s*:\s*([\d\s.,]+?)\s*[–-]\s*([\d\s.,]+\d)/i);
  const sizeMatch = input.match(/(\d+(?:[.,]\d+)?)\s*(kb|Mb|pz|bp)\b/i);
  const zygMatch = input.match(/(?<![\p{L}])(homozygot|heterozygot|hemizygot|compound heterozyg|złożon\p{L}* heterozyg)\p{L}*/iu);
  const isNegativeText = /nie\s+(?:znaleziono|stwierdzono|wykryto|zidentyfikowano)\s+(?:\S+\s+){0,4}(?:wariant|zmian|mutacj)|wynik\s+(?:prawidłowy|ujemny)|no\s+pathogenic/i.test(input);
  // only warn about a possibly negative result when nothing positive (c. notation or CNV) was found
  const isNegative = isNegativeText && !hgvsCMatch && !cnvMatch;
  const probandSex = /\b(pacjentk|kobiet|dziewczyn|córk|probantk|patient is female|woman|girl)/i.test(input)
    ? "F"
    : /\b(pacjent\b|pacjenta\b|pacjentem\b|mężczyzn|chłop|syn\b|probant\b|male\b|man\b|boy\b)/i.test(input) ? "M" : "U"; // not stated: diamond
  const isRecessive = /recesyw|\bCFTR\b|mukowiscydoz|\bSMN1\b|\bSMA\b|rdzeniowy zanik mięśni|fenyloketonuri|\bPAH\b|\bGJB2\b|\bHBB\b/.test(input) || /recesyw|mukowiscydoz|fenyloketonuri/i.test(input);
  const isXLinked = /\bDMD\b|\bFMR1\b|\bMECP2\b|\bF8\b|\bF9\b/.test(input) || /Duchenne|łamliwego X|hemofili|sprzężon\p{L}* z (?:chromosomem )?X|sprzężon\p{L}* z płcią|X-linked|zespół Retta|Rett syndrome/iu.test(input); // not "hiperbilirubinemia sprzężona"
  const isCytogenetic = Boolean(karyotypeMatch) || /kariotyp|poronień|poronienia|aberracj|chromosom/i.test(input);

  // Collect ALL genes in order of appearance (fixed list + "gen(u/ie/y/ów) XYZ" + "XYZ:c." + lists after "geny")
  const STOP = new Set(["NGS", "MLPA", "DNA", "RNA", "OMIM", "ACMG", "AMP", "PCR", "CNV", "SNV", "HGVS", "MANE", "ISCN", "GRCH38", "GRCH37", "EDTA", "FFPE", "AD", "AR", "XL", "OATP", "HPO", "VUS", "LP", "WES", "WGS",
    // section headers written in capitals ("WYNIK: NM_…", "OPIS: c.…") are not genes
    "WYNIK", "WYNIKI", "OPIS", "WNIOSEK", "WNIOSKI", "METODA", "BADANIE", "UWAGA", "UWAGI", "INTERPRETACJA", "KOMENTARZ", "ZALECENIA", "WARIANT", "GEN", "GENY", "RESULT", "RESULTS", "FINDING", "FINDINGS", "NOTE", "COMMENT", "METHOD", "VARIANT", "GENE"]);
  const geneHits = [];
  const addGene = (g, idx) => {
    const G = g.toUpperCase();
    if (STOP.has(G) || !/\d|^[A-Z]{3,}$/.test(G)) return;
    const had = geneHits.find((h) => h.g === G);
    if (had) had.idx = Math.min(had.idx, idx); else geneHits.push({ g: G, idx });
  };
  for (const m of input.matchAll(/\b(BRCA1|BRCA2|CFTR|SMN1|PAH|FBN1|MYH7|MLH1|MSH2|MSH6|PMS2|TP53|APC|HTT|DMD|FMR1|COL1A1|NF1|TSC1|TSC2|RET|LDLR|HBB|GJB2|MECP2)\b/gi)) addGene(m[1], m.index);
  for (const m of input.matchAll(/\b(?:[Gg]en(?:u|ie|e|y|ów|ach)?|[Pp]anel\w*(?:\s+gen\w*)?)\b[\s:–-]+((?:[A-Z][A-Z0-9-]{1,11}(?:\s*[;,\/]\s*|\s+i\s+|\s+oraz\s+)?)+)/g)) {
    // each gene keeps its own position, so the order follows the text
    const listStart = m.index + m[0].indexOf(m[1]);
    for (const g of m[1].split(/\s*[;,\/]\s*|\s+i\s+|\s+oraz\s+/)) if (/^[A-Z][A-Z0-9-]{1,11}$/.test(g)) addGene(g, listStart + Math.max(0, m[1].indexOf(g)));
  }
  for (const m of input.matchAll(/\b([A-Z][A-Z0-9-]{1,11}):\s?(?:NM_|c\.)/g)) addGene(m[1], m.index);
  geneHits.sort((a, b) => a.idx - b.idx);
  const genes = geneHits.map((h) => h.g);
  const gene = genes.length ? genes.join(" / ") : (karyotypeMatch ? karyotypeMatch[0] : "Gen / Locus");
  const cnvLabel = cnvMatch
    ? [
        [
          cnvMatch[1] ? cnvMatch[1].trim().toLowerCase().replace(/^(homo|hetero|hemi)zygot.*/, "$1zygotyczna") : "",
          /^delecj/i.test(cnvMatch[2]) ? "delecja" : /^duplikacj/i.test(cnvMatch[2]) ? "duplikacja" : cnvMatch[2]
        ].filter(Boolean).join(" "),
        exonMatch ? `(eksony ${exonMatch[1]}–${exonMatch[2]})` : "",
        coordMatch ? `chr${coordMatch[1]}:${coordMatch[2].replace(/\D/g, "")}–${coordMatch[3].replace(/\D/g, "")}` : "",
        sizeMatch ? `(${sizeMatch[1]} ${sizeMatch[2]})` : ""
      ].filter(Boolean).join(" ")
    : "";
  const hgvs_c = hgvsCMatch ? hgvsCMatch[0] : cnvLabel || (karyotypeMatch ? "Kariotyp / Rearanżacja" : "Wariant nieodczytany z opisu");
  // zygosity as a noun, whatever grammatical case the report used ("w stanie heterozygotycznym" → "heterozygota")
  const zygRaw = zygMatch ? zygMatch[0].toLowerCase() : "";
  const zygosity = !zygRaw ? "" : /złożon|compound/.test(zygRaw) ? "złożona heterozygota" : /^homo/.test(zygRaw) ? "homozygota" : /^hetero/.test(zygRaw) ? "heterozygota" : /^hemi/.test(zygRaw) ? "hemizygota" : zygRaw;
  // recessive picture: a known AR gene, or both copies changed (homozygote / compound heterozygote)
  const arLike = isRecessive || /^homozygota$|złożona/.test(zygosity);
  const hgvs_p = hgvsPMatch ? hgvsPMatch[0] : "";

  // a homozygote / compound heterozygote outside the known lists still points to recessive inheritance
  const arGuess = isRecessive || (arLike && !isXLinked);
  const inheritancePl = arGuess
    ? "Autosomalne recesywne (AR — 25% ryzyka dla kolejnego dziecka pary nosicieli)"
    : isXLinked
      ? "Sprzężone z chromosomem X (X-linked — 50% ryzyka dla synów nosicielki)"
      : isCytogenetic && !genes.length
        ? "Chromosomowe / Cytogenetyczne (ryzyko niezrównoważonych gamet)"
        : "Autosomalne dominujące (AD — 50% dla każdego dziecka nosiciela)";

  const inheritanceEn = arGuess
    ? "Autosomal Recessive (AR — 25% recurrence risk for carrier couple)"
    : isXLinked
      ? "X-Linked (50% risk for sons of a female carrier)"
      : isCytogenetic && !genes.length
        ? "Chromosomal / Cytogenetic (risk of unbalanced gametes)"
        : "Autosomal Dominant (AD — 50% for each child of a carrier)";

  return {
    id: "custom_" + Date.now(),
    category: {
      pl: isRecessive ? "Choroba monogenowa AR" : isXLinked ? "Choroba sprzężona z X" : isCytogenetic && !genes.length ? "Cytogenetyka kliniczna" : "Genetyka kliniczna / Choroba AD",
      en: isRecessive ? "Autosomal Recessive Disorder" : isXLinked ? "X-Linked Disorder" : isCytogenetic && !genes.length ? "Clinical Cytogenetics" : "Clinical Genetics / AD Disorder"
    },
    inheritanceMode: {
      pl: inheritancePl,
      en: inheritanceEn
    },
    title: {
      pl: `Analiza przypadku — ${gene} ${hgvs_c} ${hgvs_p}`.trim(),
      en: `Case Analysis — ${gene} ${hgvs_c} ${hgvs_p}`.trim()
    },
    badge: {
      pl: inheritancePl.split("(")[0].trim(),
      en: inheritanceEn.split("(")[0].trim()
    },
    rawText: { pl: input, en: input },
    patientReport: {
      headline: {
        pl: "Podsumowanie wyniku w prostych słowach (Dla Pacjenta)",
        en: "Plain-Language Result Summary (For the Patient)"
      },
      summary: {
        pl: isSomaticMentioned
          ? `W badanym materiale z guza wykryto zmianę w genie ${gene} (${hgvs_c}). Aby sprawdzić, czy zmiana ta jest wrodzona (obecna w całym organizmie), czy powstała tylko w guzie, potrzebne jest proste badanie z próbki krwi.`
          : `Wynik badania dotyczy genu ${gene} (${hgvs_c}). Ten skrót przygotowano automatycznie, bez weryfikacji w bazach danych — znaczenie wyniku dla Ciebie i Twojej rodziny omówi lekarz genetyk.`,
        en: isSomaticMentioned
          ? `A change in ${gene} (${hgvs_c}) was found in the tumor sample. A simple blood test is now needed to check whether this change was inherited or only present in the tumor.`
          : `The test result concerns ${gene} (${hgvs_c}). This summary was generated automatically without database verification — a clinical geneticist will explain what it means for you and your family.`
      },
      hereditaryExplanation: {
        pl: `Sposób dziedziczenia w tym przypadku to: ${inheritancePl}. Oznacza to, że badanie genetyczne u najbliższych krewnych wykonuje się etapowo (najpierw u osoby badanej i rodziców, a następnie u rodzeństwa).`,
        en: `The inheritance pattern is: ${inheritanceEn}. Family testing is performed step by step, starting with the index patient and parents, followed by siblings.`
      },
      simpleSteps: {
        pl: [
          `Krok 1 (Osoba badana — Probant): ${isSomaticMentioned ? "Badanie z krwi obwodowej potwierdzające, czy zmiana jest wrodzona." : "Konsultacja w poradni genetycznej i wdrożenie ukierunkowanej opieki specjalistycznej."}`,
          "Krok 2 (Rodzice i Rodzeństwo): Celowane badanie z krwi u rodziców oraz rodzeństwa w celu określenia nosicielstwa.",
          "Krok 3 (Dzieci / Młodsi krewni): Badania na nosicielstwo chorób wieku dorosłego wykonuje się po ukończeniu 18. roku życia."
        ],
        en: [
          `Step 1 (Index Patient): ${isSomaticMentioned ? "Peripheral blood test to verify whether the variant is constitutional." : "Genetic counseling and targeted clinical surveillance."}`,
          "Step 2 (Parents & Siblings): Targeted cascade blood testing to determine carrier status.",
          "Step 3 (Children / Younger Relatives): Predictive carrier testing for adult-onset conditions is offered at age ≥18."
        ]
      }
    },
    questions: {
      q1: { pl: "1. Rodowód kliniczny", en: "1. Clinical Pedigree" },
      q2: { pl: "2. Czy występuje choroba genetycznie uwarunkowana? Uzasadnienie", en: "2. Is There a Genetically Determined Disease? Justification" },
      q3: { pl: "3. Postępowanie diagnostyczne u członków rodziny", en: "3. Diagnostic Management for Family Members" }
    },
    variant: {
      gene,
      transcript: "—",
      hgvs_c,
      hgvs_p: hgvs_p || "—",
      genomic_grch38: coordMatch ? `chr${coordMatch[1]}:${coordMatch[2].replace(/\D/g, "")}–${coordMatch[3].replace(/\D/g, "")}` : "—",
      rsid: "—",
      // the laboratory's own class when the report states it ("Klasyfikacja: zmiana patogenna")
      classification: (() => {
        const line = (String(input || "").match(/klasyfikacja[^:\n]*:\s*([^\n]{3,160})/i) || [])[1];
        return line
          ? { pl: `${line.trim().replace(/\.$/, "")} (wg laboratorium)`, en: `${line.trim().replace(/\.$/, "")} (per laboratory)` }
          : { pl: "Niesklasyfikowany — analiza offline, wymaga weryfikacji", en: "Not classified — offline analysis, needs verification" };
      })(),
      consequence: {
        pl: `Zidentyfikowano zmianę ${gene} ${hgvs_c} ${hgvs_p}. Model dziedziczenia: ${inheritancePl}.`,
        en: `Identified change ${gene} ${hgvs_c} ${hgvs_p}. Inheritance model: ${inheritanceEn}.`
      },
      sampleSource: {
        pl: isSomaticMentioned ? "Materiał tkankowy z guza (wymaga weryfikacji z krwi)" : SAMPLE_TXT.pl,
        en: isSomaticMentioned ? "Tumor tissue sample (requires blood verification)" : SAMPLE_TXT.en
      },
      germlineLikelihood: zygosity || (isSomaticMentioned ? "nieustalona (materiał z guza)" : "nieustalona")
    },
    scienceAnalysis: {
      clinvar: {
        variationId: "—",
        significance: "nie sprawdzono (analiza offline)",
        stars: ""
      },
      gnomad: {
        variantId: "—",
        globalAF: "nie sprawdzono",
        summaryPl: "Częstość populacyjna nie została sprawdzona w gnomAD.",
        summaryEn: "Population frequency was not checked in gnomAD."
      },
      structural3D: {
        uniprot: "—",
        alphafoldModel: "nie sprawdzono",
        domains: [],
        therapeuticImpactPl: `Wpływ funkcjonalny zmiany ${gene} ${hgvs_c} wymaga korelacji z fenotypem klinicznym i wynikami badań kaskadowych w rodzinie.`,
        therapeuticImpactEn: `Functional impact of ${gene} ${hgvs_c} correlates with clinical phenotype and family segregation.`
      }
    },
    dashboardTelemetry: {
      caseCode: "GC-2026-CST",
      sampleId: isSomaticMentioned ? "SMP-FFPE (Guz)" : SAMPLE_TXT.id,
      qcStatus: { pl: "Analiza offline • niezweryfikowana", en: "Offline analysis • unverified" },
      card1: {
        title: { pl: "Gen / Locus", en: "Gene / Locus" },
        sub: `${gene} • ${hgvs_c}`,
        badgeVal: gene.slice(0, 7),
        badgeUnit: isRecessive ? "AR" : isXLinked ? "X-Linked" : isCytogenetic ? "ISCN" : "AD"
      },
      card2: {
        title: { pl: "Klasyfikacja ACMG", en: "ACMG Classification" },
        sub: "nie sprawdzono w ClinVar",
        badgeVal: "Do weryfikacji",
        badgeUnit: "ACMG"
      },
      card3: {
        title: { pl: "Status Próbki", en: "Sample Origin" },
        sub: {
          pl: isSomaticMentioned ? "Guz FFPE vs. Krew EDTA" : SAMPLE_TXT.pl,
          en: isSomaticMentioned ? "FFPE Tumor vs. EDTA Blood" : SAMPLE_TXT.en
        },
        badgeVal: zygosity ? (/homo/i.test(zygosity) ? "homozygota" : /hetero|złożon|compound/i.test(zygosity) ? "heterozygota" : /hemi/i.test(zygosity) ? "hemizygota" : zygosity.slice(0, 14)) : "—",
        badgeUnit: zygosity ? "z opisu" : "nieustalone"
      },
      condHeading: { pl: "Parametry Molekularne i Rodowodowe", en: "Molecular & Pedigree Parameters" },
      condSubcount: { pl: `Analiza rodowodu • ${inheritancePl}`, en: `Pedigree analysis • ${inheritanceEn}` },
      cond1: {
        title: { pl: "Częstość gnomAD v4", en: "gnomAD v4 Frequency" },
        sub: { pl: "nie sprawdzono", en: "not checked" },
        val: "—",
        unit: "AF",
        activeTick: 2
      },
      cond2: {
        title: { pl: "Ryzyko Powtórzenia", en: "Recurrence Risk" },
        sub: { pl: "Krewni I stopnia", en: "1st-Degree Relatives" },
        val: isRecessive ? "25.0" : "50.0",
        unit: "% ryzyka",
        activeTick: isRecessive ? 4 : 6
      },
      widePill: {
        title: { pl: "Model Dziedziczenia i Postępowanie", en: "Inheritance Model & Action" },
        sub: { pl: inheritancePl, en: inheritanceEn },
        pill: {
          pl: isSomaticMentioned ? "KROK 1: WERYFIKACJA Z KRWI (EDTA)" : "KROK 1: PORADNICTWO I KASKADA",
          en: isSomaticMentioned ? "STEP 1: EDTA BLOOD VERIFICATION" : "STEP 1: COUNSELING & CASCADE"
        }
      },
      gauge: {
        title: { pl: "Ryzyko Kaskadowe", en: "Cascade Risk" },
        sub: { pl: "Krewni I stopnia", en: "1st-Degree Relatives" },
        val: isRecessive ? "25%" : "50%",
        unit: { pl: isRecessive ? "Ryzyko AR" : "Ryzyko AD/XL", en: isRecessive ? "AR Risk" : "AD/XL Risk" },
        target: { pl: "Badanie celowane rodziców i rodzeństwa", en: "Targeted parental & sibling testing" },
        dashArray: isRecessive ? "95 302" : "145 302"
      },
      actionBanner: {
        title: {
          pl: `Priorytet Kliniczny (Krok 1): Diagnostyka ${gene} (${hgvs_c})`,
          en: `Clinical Priority (Step 1): ${gene} (${hgvs_c}) Workup`
        },
        desc: {
          pl: `Zidentyfikowano zmianę ${gene} ${hgvs_c}. Zalecana weryfikacja segregacji rodzinnej oraz objęcie probanta i krewnych z grupy ryzyka ukierunkowanym poradnictwem genetycznym.`,
          en: `Identified ${gene} ${hgvs_c}. Family segregation testing and targeted genetic counseling are recommended for the proband and at-risk relatives.`
        },
        cta: { pl: "Przejdź do Raportu i Rodowodu ↓", en: "Open Report & Pedigree ↓" }
      },
      hotspots: [
        {
          top: "21.5%",
          left: "74%",
          title: { pl: `Locus Genomowy (${gene})`, en: `Genomic Locus (${gene})` },
          sub: { pl: `Adnotacja referencyjna GRCh38 • ${hgvs_c}`, en: `GRCh38 Reference Annotation • ${hgvs_c}` },
          locus: `${gene} • ${hgvs_c}`
        },
        {
          top: "50.5%",
          left: "66%",
          title: { pl: `Struktura 3D Białka (${hgvs_p || gene})`, en: `3D Protein Domain (${hgvs_p || gene})` },
          sub: { pl: "Wpływ wariantu na fałdowanie i funkcję domen białkowych", en: "Variant impact on protein domain folding and function" },
          locus: "nie sprawdzono"
        },
        {
          top: "79.5%",
          left: "48%",
          title: { pl: "Walidacja z Krwi (EDTA) i Kaskada", en: "EDTA Blood Validation & Cascade" },
          sub: { pl: `Badanie celowane u rodziców i rodzeństwa (${isRecessive ? "25% AR" : "50% AD/XL"})`, en: `Targeted parental & sibling testing (${isRecessive ? "25% AR" : "50% AD/XL"})` },
          locus: "Sanger / MLPA / Kariotyp"
        }
      ]
    },
    integrityAndProvenance: {
      observedFinding: {
        pl: `Zidentyfikowano zmianę ${gene} (${hgvs_c} ${hgvs_p}) na podstawie wprowadzonego opisu klinicznego.`,
        en: `Identified ${gene} (${hgvs_c} ${hgvs_p}) from the submitted clinical case description.`
      },
      inferredInterpretation: {
        pl: `Obraz kliniczny i rodowodowy wskazuje na model dziedziczenia: ${inheritancePl}.`,
        en: `Clinical and pedigree presentation points toward ${inheritanceEn}.`
      },
      classificationVsDiagnosis: {
        pl: "ANALIZA OFFLINE (bez AI): dane wyodrębniono z tekstu automatycznie. Nie sprawdzono ClinVar, gnomAD ani kryteriów ACMG — klasyfikację i interpretację należy przyjąć z oryginalnego wyniku laboratorium.",
        en: "OFFLINE ANALYSIS (no AI): data were extracted from the text automatically. ClinVar, gnomAD and ACMG criteria were NOT checked — take the classification and interpretation from the original laboratory report."
      },
      uncertaintyNote: {
        pl: isSomaticMentioned
          ? "Wymagana weryfikacja z krwi obwodowej (EDTA) w celu odróżnienia zmiany konstytucyjnej od somatycznej."
          : arLike
            ? "Zalecane badanie rodziców (II-1, II-2) w celu potwierdzenia nosicielstwa u obojga (rzadko: jednorodzicielska disomia lub delecja na drugim allelu)."
            : "Wymagane badanie segregacji u rodziców (II-1, II-2) w celu potwierdzenia pochodzenia allelu vs. mutacji de novo.",
        en: isSomaticMentioned
          ? "Peripheral blood (EDTA) verification is required to distinguish germline from somatic origin."
          : arLike
            ? "Parental testing (II-1, II-2) is advised to confirm that both are carriers (rarely: uniparental disomy or a deletion on the other allele)."
            : "Parental segregation testing (II-1, II-2) is required to confirm inherited vs. de novo status."
      },
      sources: [
        { db: "ClinVar / OMIM", version: "—", id: `${gene} (${hgvs_c})`, status: "Nie sprawdzono — analiza offline" },
        { db: "gnomAD", version: "—", id: gene, status: "Nie sprawdzono — analiza offline" },
        { db: "Wytyczne ACMG/AMP", version: "—", id: "—", status: "Brak klasyfikacji — do weryfikacji" }
      ]
    },
    q2Analysis: {
      verdictBanner: {
        pl: `Analiza offline (bez AI) — wyodrębniono z opisu: ${gene} (${hgvs_c} ${hgvs_p}).${isNegative ? " Opis zawiera sformułowanie o braku wariantów — sprawdź, czy wynik nie jest ujemny." : ""} Model dziedziczenia (wywnioskowany z tekstu, do weryfikacji): ${inheritancePl}. Wniosek kliniczny wymaga oceny lekarza.`,
        en: `Offline analysis (no AI) — extracted from the text: ${gene} (${hgvs_c} ${hgvs_p}).${isNegative ? " The text states that no variants were found — check whether the result is negative." : ""} Inheritance (inferred from text, to verify): ${inheritanceEn}. Clinical conclusion requires physician review.`
      },
      cards: [
        {
          tag: { pl: "1. Ocena patogenności i statusu wariantu", en: "1. Pathogenicity & Variant Origin" },
          title: { pl: `Charakterystyka zmiany ${gene} ${hgvs_c}`, en: `Characterization of ${gene} ${hgvs_c}` },
          points: {
            pl: [
              isSomaticMentioned
                ? "Wariant wykryty w materiale z guza wymaga weryfikacji w tkance nienowotworowej (leukocyty krwi obwodowej) przed rozpoczęciem diagnostyki kaskadowej u krewnych."
                : `Jeśli zmiana jest konstytucyjna (obecna we krwi), krewnym I stopnia można zaproponować badanie celowane tej konkretnej zmiany (${cnvMatch ? "MLPA / qPCR / mikromacierz" : karyotypeMatch && !genes.length ? "kariotyp / FISH" : "sekwencjonowanie Sangera"}).`,
              `Mechanizm dziedziczenia: ${inheritancePl}.`
            ],
            en: [
              isSomaticMentioned
                ? "A variant identified in tumor tissue requires constitutional verification in peripheral blood leukocytes before initiating family cascade testing."
                : `If the change is constitutional (present in blood), first-degree relatives can be offered targeted testing for this specific change (${cnvMatch ? "MLPA / qPCR / microarray" : karyotypeMatch && !genes.length ? "karyotype / FISH" : "Sanger sequencing"}).`,
              `Inheritance mechanism: ${inheritanceEn}.`
            ]
          }
        },
        {
          tag: { pl: "2. Poradnictwo genetyczne i penetracja", en: "2. Genetic Counseling & Penetrance" },
          title: { pl: "Ocena ryzyka u krewnych I i II stopnia", en: "Risk Assessment for 1° and 2° Relatives" },
          points: {
            pl: [
              isRecessive
                ? "W chorobach autosomalnie recesywnych (AR) rodzice są obligatoryjnymi nosicielami (ryzyko dla kolejnego dziecka 25%), a zdrowe rodzeństwo probanta ma 2/3 (66,7%) szans na bycie nosicielem."
                : "W chorobach autosomalnie dominujących (AD) ryzyko dla każdego z dzieci i rodzeństwa nosiciela wynosi 50%; brak objawów u rodziców może wynikać z niepełnej penetracji, zmiennej ekspresji lub mutacji de novo."
            ],
            en: [
              isRecessive
                ? "In autosomal recessive (AR) disorders, parents are obligate carriers (25% recurrence risk), and unaffected siblings have a 2/3 (66.7%) probability of carrier status."
                : "In autosomal dominant (AD) disorders, offspring and siblings of a carrier have a 50% risk; unaffected parents may reflect incomplete penetrance, variable expressivity, or a de novo mutation."
            ]
          }
        }
      ]
    },
    pedigreeMembers: [
      {
        id: "II-1", gen: "II", label: "II-1",
        name: { pl: "Ojciec probanta", en: "Proband's Father" },
        sex: "M", age: { pl: "Ojciec", en: "Father" }, subLabel: { pl: "krewny I stopnia", en: "1° relative" },
        deceased: false, phenotype: "unknown",
        condition: arLike ? { pl: "Prawdopodobny nosiciel — do potwierdzenia", en: "Probable carrier — to be confirmed" } : { pl: "Ustalenie linii przekazującej wariant (lub wykluczenie mutacji de novo)", en: "Determination of transmitting parental line (or de novo exclusion)" },
        x: 440, y: 215, priority: "step2",
        testMethod: { pl: `Celowane badanie ${gene} ${hgvs_c} z krwi obwodowej`, en: `Targeted ${gene} ${hgvs_c} peripheral blood test` },
        clinicalRationale: arLike ? { pl: "W chorobie recesywnej oboje rodzice są zwykle nosicielami; badanie to potwierdza i określa ryzyko dla rodzeństwa.", en: "In a recessive disorder both parents are usually carriers; testing confirms this and sets the risk for siblings." } : { pl: "Badanie rodziców pozwala określić pochodzenie allelu (ojcowskie vs. matczyne vs. de novo).", en: "Parental testing establishes paternal vs. maternal origin or de novo status." },
        riskByScenario: {
          pending: { risk: arLike ? "Prawdopodobny nosiciel (do potwierdzenia)" : "Jedno z rodziców może być nosicielem (lub de novo)", actionPl: `Badanie celowane w kierunku ${gene} ${hgvs_c}`, actionEn: `Targeted test for ${gene} ${hgvs_c}` },
          germline_paternal: { risk: "100%", actionPl: "Nosiciel — kaskadowe badanie linii ojczystej", actionEn: "Carrier — cascade test paternal branch" },
          germline_maternal: { risk: "0%", actionPl: "Wynik ujemny", actionEn: "Negative result" },
          somatic: { risk: "0%", actionPl: "Brak wskazań", actionEn: "Not indicated" }
        }
      },
      {
        id: "II-2", gen: "II", label: "II-2",
        name: { pl: "Matka probanta", en: "Proband's Mother" },
        sex: "F", age: { pl: "Matka", en: "Mother" }, subLabel: { pl: "krewna I stopnia", en: "1° relative" },
        deceased: false, phenotype: "unknown",
        condition: arLike ? { pl: "Prawdopodobna nosicielka — do potwierdzenia", en: "Probable carrier — to be confirmed" } : { pl: "Ustalenie linii przekazującej wariant", en: "Determination of transmitting parental line" },
        x: 720, y: 215, priority: "step2",
        testMethod: { pl: `Celowane badanie ${gene} ${hgvs_c} z krwi obwodowej`, en: `Targeted ${gene} ${hgvs_c} peripheral blood test` },
        clinicalRationale: arLike ? { pl: "W chorobie recesywnej oboje rodzice są zwykle nosicielami; badanie to potwierdza i określa ryzyko dla rodzeństwa.", en: "In a recessive disorder both parents are usually carriers; testing confirms this and sets the risk for siblings." } : { pl: "Badanie matki pozwala określić pochodzenie allelu w linii matczynej.", en: "Establishes whether the variant segregates on the maternal side." },
        riskByScenario: {
          pending: { risk: arLike ? "Prawdopodobna nosicielka (do potwierdzenia)" : isXLinked ? "Możliwa nosicielka (do potwierdzenia)" : "Jedno z rodziców może być nosicielem (lub de novo)", actionPl: `Badanie celowane w kierunku ${gene} ${hgvs_c}`, actionEn: `Targeted test for ${gene} ${hgvs_c}` },
          germline_paternal: { risk: "0%", actionPl: "Wynik ujemny", actionEn: "Negative result" },
          germline_maternal: { risk: "100%", actionPl: "Nosicielka — kaskadowe badanie linii matczynej", actionEn: "Carrier — cascade test maternal branch" },
          somatic: { risk: "0%", actionPl: "Brak wskazań", actionEn: "Not indicated" }
        }
      },
      {
        id: "III-1", gen: "III", label: "III-1",
        name: { pl: "Probant (Osoba badana ↗)", en: "Proband (Index Patient ↗)" },
        sex: probandSex, age: { pl: "Probant ↗", en: "Proband ↗" }, subLabel: { pl: `${gene} ${hgvs_c}`, en: `${gene} ${hgvs_c}` },
        deceased: false, proband: true, phenotype: /objawy|wskazanie|wywiad|rozpoznanie kliniczne|zachorował|leczon\p{L}* (?:z powodu|na)/iu.test(input) ? "affected" : "unknown",
        condition: { pl: `Wynik molekularny (nie rozpoznanie): ${gene} ${hgvs_c} ${hgvs_p}`, en: `Molecular finding (not a diagnosis): ${gene} ${hgvs_c} ${hgvs_p}` },
        x: 580, y: 410, priority: "step1",
        testMethod: { pl: isSomaticMentioned ? `KROK 1: Weryfikacja ${gene} ${hgvs_c} z krwi obwodowej` : `Potwierdzony wynik molekularny ${gene} — opieka specjalistyczna`, en: isSomaticMentioned ? `STEP 1: Peripheral blood verification of ${gene} ${hgvs_c}` : `Confirmed molecular finding in ${gene} — specialist management` },
        clinicalRationale: { pl: "Osoba wyjściowa w rodzinie (probant), od której rozpoczyna się diagnostykę kaskadową.", en: "Index case in the family from whom cascade testing is initiated." },
        riskByScenario: {
          pending: { risk: "Probant (KROK 1)", actionPl: isSomaticMentioned ? "Weryfikacja wariantu z krwi obwodowej" : "Wielospecjalistyczny nadzór kliniczny i poradnictwo genetyczne", actionEn: isSomaticMentioned ? "Verify variant in peripheral blood" : "Multidisciplinary clinical surveillance & genetic counseling" },
          germline_paternal: { risk: "Nosiciel wariantu (z wyniku)", actionPl: "Nadzór specjalistyczny i diagnostyka kaskadowa rodziny", actionEn: "Specialist surveillance & family cascade testing" },
          germline_maternal: { risk: "Nosiciel wariantu (z wyniku)", actionPl: "Nadzór specjalistyczny i diagnostyka kaskadowa rodziny", actionEn: "Specialist surveillance & family cascade testing" },
          somatic: { risk: "0% germinalnie", actionPl: "Zmiana wyłącznie somatyczna — rodzina nie wymaga badań", actionEn: "Somatic-only change — family testing not needed" }
        }
      }
    ]
  };
}
