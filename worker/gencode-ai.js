/**
 * GenCode® AI proxy — Cloudflare Worker
 *
 * Keeps the Gemini API key secret (never sent to the browser), checks an access code,
 * enforces daily limits and builds the analysis prompt server-side, so the endpoint
 * cannot be used as a general-purpose Gemini proxy.
 *
 * Bindings (Cloudflare dashboard → Worker → Settings):
 *   Secret  GEMINI_API_KEY      – key from Google AI Studio
 *   Secret  ACCESS_CODES        – comma-separated access codes (keep them ONLY here, never in this file)
 *   KV      USAGE               – KV namespace for the daily counters
 *   Var     DAILY_LIMIT         – analyses per code per day (default 10)
 *   Var     GLOBAL_DAILY_LIMIT  – analyses per day for everyone together (default 30) – cost cap
 *   Var     MODEL               – Gemini model id (default gemini-3.5-flash)
 *   Var     FALLBACK_MODEL      – optional second model used when the first one is overloaded
 *   Var     MAX_OUTPUT_TOKENS   – answer length cap incl. thinking (default 32768)
 *   Var     THINKING_LEVEL      – Gemini 3.x: low | medium | high (default low)
 *   Var     THINKING_BUDGET     – Gemini 2.5: thinking tokens (default 512)
 *   Var     ALLOWED_ORIGINS     – comma-separated, default "https://doktorfarm.github.io"
 *
 * Routes: /analyze (case → report JSON), /translate (Polish report texts → English, same code and daily limit),
 *         /status, /models, /probe.
 * Copy of the code deployed in Cloudflare (source of truth: this file).
 * 2026-12-02: /analyze asks only for the report TEXT and enforces REPORT_SCHEMA (responseSchema) — no more missing
 *             sections; pedigree, family plan, risks and tiles come from the app rules + database check.
 * 2026-12-01: answer cap 16384 → 32768 (thinking counts against it; long reports were cut off),
 *             the stop reason is passed to the app, the last stream event is no longer dropped.
 */

const MAX_TEXT = 20000;              // characters of case text
const MAX_IMAGE_B64 = 5_600_000;     // ≈ 4 MB image
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];
const MAX_TRANSLATE = 60000;         // characters of report text to translate

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || 'https://doktorfarm.github.io')
      .split(',').map((s) => s.trim()).filter(Boolean);
    const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const okOrigin = allowed.includes(origin) || isLocal;
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Access-Code',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    const json = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return json(403, { error: 'origin' });

    const url = new URL(request.url);
    if (request.method !== 'POST' || !['/analyze', '/translate', '/status', '/models', '/probe'].includes(url.pathname)) return json(404, { error: 'not_found' });

    // ---- access code ----
    const code = (request.headers.get('X-Access-Code') || '').trim();
    const codes = (env.ACCESS_CODES || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!code || !(await codeMatches(code, codes))) return json(401, { error: 'bad_code' });

    // ---- limits ----
    const day = new Date().toISOString().slice(0, 10);
    const perCode = toInt(env.DAILY_LIMIT, 10);
    const global = toInt(env.GLOBAL_DAILY_LIMIT, 30);
    const codeKey = `d:${day}:${await shortHash(code)}`;
    const allKey = `d:${day}:all`;
    const usedCode = toInt(await env.USAGE?.get(codeKey), 0);
    const usedAll = toInt(await env.USAGE?.get(allKey), 0);
    const remaining = Math.max(0, Math.min(perCode - usedCode, global - usedAll));

    if (url.pathname === '/status') return json(200, { remaining, limit: perCode, model: env.MODEL || 'gemini-3.5-flash' });
    // Diagnostics: time to first token for a tiny prompt (does not count against the limit)
    if (url.pathname === '/probe') {
      const m = (url.searchParams.get('model') || env.MODEL || 'gemini-3.5-flash').replace(/[^a-z0-9.\-]/gi, '');
      const t0 = Date.now();
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }], generationConfig: { maxOutputTokens: 256, ...thinkingFor(m, env) } })
      });
      const j = await r.json().catch(() => ({}));
      return json(200, { model: m, status: r.status, ms: Date.now() - t0, text: (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').slice(0, 40), error: j.error?.message?.slice(0, 160) });
    }
    // Diagnostics: which Flash models this API key can use (names only, no secrets)
    if (url.pathname === '/models') {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
      const j = await r.json().catch(() => ({}));
      return json(r.status, { models: (j.models || []).map((m) => m.name.replace('models/', '')).filter((n) => /flash|pro/i.test(n)) });
    }
    if (remaining <= 0) return json(429, { error: 'limit', remaining: 0, limit: perCode });

    // ---- input ----
    let body;
    try { body = await request.json(); } catch { return json(400, { error: 'bad_json' }); }
    const isTranslate = url.pathname === '/translate';
    let text = '', image = '', mime = '', toTranslate = null;
    if (isTranslate) {
      // { texts: { key: "Polish text", … } } — flat map of strings only
      const t = body && typeof body.texts === 'object' && !Array.isArray(body.texts) ? body.texts : null;
      if (!t) return json(400, { error: 'empty' });
      toTranslate = {};
      for (const [k, v] of Object.entries(t).slice(0, 600)) if (typeof v === 'string' && v.trim() && v.length <= 4000 && /^[\w.\-]{1,120}$/.test(k) && !/(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(k)) toTranslate[k] = v;
      if (!Object.keys(toTranslate).length) return json(400, { error: 'empty' });
      if (JSON.stringify(toTranslate).length > MAX_TRANSLATE) return json(413, { error: 'too_large' });
    } else {
      text = typeof body.text === 'string' ? body.text.slice(0, MAX_TEXT) : '';
      image = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      mime = typeof body.imageMimeType === 'string' ? body.imageMimeType : '';
      if (!text.trim() && !image) return json(400, { error: 'empty' });
      if (image && (image.length > MAX_IMAGE_B64 || !IMAGE_TYPES.includes(mime))) return json(413, { error: 'image' });
    }

    // Count the attempt before calling the model (protects the budget against retries/abuse)
    const ttl = { expirationTtl: 60 * 60 * 48 };
    await env.USAGE?.put(codeKey, String(usedCode + 1), ttl);
    await env.USAGE?.put(allKey, String(usedAll + 1), ttl);

    // ---- Gemini (streamed, so long generations never hit an idle timeout) ----
    const parts = [{ text: isTranslate ? buildTranslatePrompt(toTranslate) : buildPrompt(text) }];
    if (image) parts.push({ inline_data: { mime_type: mime, data: image } });
    const model = env.MODEL || 'gemini-3.5-flash';
    const maxOut = toInt(env.MAX_OUTPUT_TOKENS, 32768);
    // /analyze: the answer must follow REPORT_SCHEMA (all sections present); /translate: free JSON map
    const schema = isTranslate ? null : REPORT_SCHEMA;
    const callGemini = (withThinking, m = model, withSchema = true) => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: maxOut,
            ...(schema && withSchema ? { responseSchema: schema } : {}),
            ...(withThinking ? thinkingFor(m, env) : {})
          }
        })
      });
    // Retry transient errors (overloaded model, rate limit); then try FALLBACK_MODEL if set.
    const transient = (st) => st === 429 || st === 500 || st === 503 || st === 504 || st === 524;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let res, lastStatus = 0;
    let useSchema = true;
    const attempt = async (m) => {
      let thinking = true;
      for (const wait of [0, 1500, 4000]) {
        if (wait) await sleep(wait);
        try { res = await callGemini(thinking, m, useSchema); } catch { res = null; lastStatus = 0; continue; }
        // a model that rejects a setting (400): first without the thinking setting, then without the schema
        if (res.status === 400 && thinking) { thinking = false; res = await callGemini(false, m, useSchema); }
        if (res.status === 400 && useSchema && schema) { useSchema = false; res = await callGemini(false, m, false); }
        lastStatus = res.status;
        if (res.ok || !transient(res.status) || res.status === 524) return;
      }
    };
    await attempt(model);
    if ((!res || !res.ok) && env.FALLBACK_MODEL && transient(lastStatus)) await attempt(env.FALLBACK_MODEL);
    if (!res || !res.ok || !res.body) {
      // Nothing was generated, so give the attempt back
      await env.USAGE?.put(codeKey, String(usedCode), ttl);
      await env.USAGE?.put(allKey, String(usedAll), ttl);
      return json(502, { error: lastStatus === 402 ? 'no_credits' : lastStatus === 503 || lastStatus === 429 ? 'busy' : 'upstream', status: lastStatus, remaining });
    }

    // Re-emit as NDJSON: {"t":"…text…"} lines, then {"done":true,…} (or {"error":…})
    const enc = new TextEncoder();
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    (async () => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '', got = 0, finishReason = null, blockReason = null;
      const handleLine = async (raw) => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        try {
          const ev = JSON.parse(line.slice(5));
          const cand = ev.candidates?.[0];
          if (cand?.finishReason) finishReason = cand.finishReason;
          if (ev.promptFeedback?.blockReason) blockReason = ev.promptFeedback.blockReason;
          const t = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
          if (t) { got += t.length; await writer.write(enc.encode(JSON.stringify({ t }) + '\n')); }
        } catch { /* partial or non-JSON event */ }
      };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            await handleLine(line);
          }
        }
        buf += dec.decode();
        if (buf.trim()) await handleLine(buf); // last event without a trailing newline
        const end = got
          ? { done: true, remaining: remaining - 1, limit: perCode, finishReason, truncated: finishReason === 'MAX_TOKENS' }
          : { error: blockReason ? 'blocked' : 'empty_output', finishReason, remaining: remaining - 1 };
        await writer.write(enc.encode(JSON.stringify(end) + '\n'));
      } catch {
        await writer.write(enc.encode(JSON.stringify({ error: 'upstream', remaining: remaining - 1 }) + '\n')).catch(() => {});
      } finally {
        await writer.close().catch(() => {});
      }
    })();
    return new Response(readable, {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
};

// Gemini 2.5 uses a token budget, Gemini 3.x a thinking level
function thinkingFor(m, env) {
  return /^gemini-2\.5/.test(m)
    ? { thinkingConfig: { thinkingBudget: toInt(env.THINKING_BUDGET, 512) } }
    : { thinkingConfig: { thinkingLevel: env.THINKING_LEVEL || 'low' } };
}

const toInt = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

async function shortHash(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time-ish comparison via hashes
async function codeMatches(code, codes) {
  const h = await shortHash(code);
  let ok = false;
  for (const c of codes) if ((await shortHash(c)) === h) ok = true;
  return ok;
}

function buildTranslatePrompt(texts) {
  return `You translate a clinical genetics report from Polish into English for clinicians and patients.
Input: a JSON object whose values are Polish texts. Output: ONLY a JSON object with exactly the same keys, each value translated into natural, accurate English.
Rules: keep gene symbols, HGVS / ISCN notation, coordinates, OMIM / ORPHA / ICD codes, numbers, percentages and units exactly as written; keep the register (plain words for patient texts, clinical terms for clinician texts); do not add, drop or explain anything; Polish organisation or clinic names may stay in Polish with a short English gloss in brackets; if a value is already English, return it unchanged.
Input JSON:
${JSON.stringify(texts)}`;
}

// Report text written by the AI — Polish only ("pl"); the app adds English, the pedigree, the family plan,
// risks and the overview tiles from its own rules and the live database check (OMIM, ClinGen, ClinVar, gnomAD).
const T = { type: 'OBJECT', properties: { pl: { type: 'STRING' } }, required: ['pl'] };
const TLIST = { type: 'OBJECT', properties: { pl: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['pl'] };
const REPORT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: T,
    category: T,
    inheritanceMode: T,
    variant: {
      type: 'OBJECT',
      properties: {
        gene: { type: 'STRING' }, transcript: { type: 'STRING' }, hgvs_c: { type: 'STRING' }, hgvs_p: { type: 'STRING' },
        genomic_grch38: { type: 'STRING' }, rsid: { type: 'STRING' }, germlineLikelihood: { type: 'STRING' },
        classification: T, consequence: T, sampleSource: T
      },
      required: ['gene', 'hgvs_c', 'classification']
    },
    q2Analysis: {
      type: 'OBJECT',
      properties: {
        verdictBanner: T,
        cards: { type: 'ARRAY', items: { type: 'OBJECT', properties: { tag: T, title: T, points: TLIST }, required: ['title', 'points'] } }
      },
      required: ['verdictBanner', 'cards']
    },
    patientReport: {
      type: 'OBJECT',
      properties: { headline: T, summary: T, hereditaryExplanation: T, simpleSteps: TLIST },
      required: ['headline', 'summary', 'hereditaryExplanation', 'simpleSteps']
    },
    patientCard: {
      type: 'OBJECT',
      properties: {
        title: T, subtitle: T, footer: T,
        sections: { type: 'ARRAY', items: { type: 'OBJECT', properties: { key: { type: 'STRING' }, title: T, items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { label: T, text: T }, required: ['label', 'text'] } } }, required: ['key', 'title', 'items'] } }
      },
      required: ['title', 'subtitle', 'sections', 'footer']
    }
  },
  required: ['title', 'category', 'inheritanceMode', 'variant', 'q2Analysis', 'patientReport', 'patientCard']
};

function buildPrompt(caseText) {
  return `You are a board-certified clinical geneticist. Read the clinical genetics result below (any domain: monogenic AD/AR/XL, CNV / cytogenetics, metabolic, neuro-, cardio- or oncogenetics) and write the TEXT of the report as JSON following the given schema. Write every "pl" value in Polish. Keep texts concise.

What you write (the app adds the pedigree, the family testing plan, risk numbers and database data itself — do not write them as separate structures):
- "title": short title that names the finding, not a diagnosis: the gene and the class, with the disease spectrum in brackets (e.g. "Wariant patogenny w genie PTEN (spektrum zespołu guzów hamartomatycznych PTEN)", "Homozygotyczna delecja SLCO1B1 i SLCO1B3 (spektrum zespołu Rotora)"). Name the disease as a diagnosis only when the input describes the patient's own clinical features AND the report states the diagnosis is confirmed.
- "category": genetics domain. "inheritanceMode": your assessment of the inheritance model with a short reason.
- "variant": the variant exactly as written in the report (gene, transcript, hgvs_c, hgvs_p, coordinates, zygosity in "germlineLikelihood", the laboratory's classification, consequence, sample material ONLY if the report states it — otherwise "nie podano w wyniku").
- "q2Analysis": "verdictBanner" = the main clinical conclusion for the doctor (2–3 sentences); "cards" = 2–4 reasoning cards, each with a title and 2–5 points.
- "patientReport": plain, empathetic Polish for the patient: headline, summary, explanation of family risk, 3–5 next steps ("Krok 1: …").
- "patientCard": keep exactly 6 sections with keys dx, about, prog, risk, rec, support. dx: Nazwa choroby / Genotyp / Kody; about: Częstość / Patomechanizm / Objawy, penetracja i ekspresja / Zależność od wieku; prog: Wyleczenie / Jakość życia i samodzielność; risk: Sposób dziedziczenia / Potomstwo / Rodzice i rodzeństwo / Inni krewni i diagnostyka prenatalna; rec: Profilaktyka i nadzór / Leczenie / Dalsze postępowanie; support: Organizacje pacjentów / Placówki medyczne. Footer: "Karta ma charakter informacyjny i nie zastępuje konsultacji lekarskiej. Wymaga weryfikacji przez lekarza genetyka przed przekazaniem pacjentowi."

Rules (a panel of clinical reviewers checks every report against database facts):
- Diagnosis: a genotype alone does not confirm a clinical diagnosis. Unless the input describes the patient's own clinical features, write that the result "potwierdza molekularnie" the pathogenic variant / predisposition in the disease spectrum, and that the clinical diagnosis is made by the clinical geneticist on the basis of the phenotype. Keep this the same in every field: never write "rozpoznanie", "rozpoznano" or "wiąże się z rozpoznaniem" in that case. Even when symptoms are described, write that the finding "może tłumaczyć" them and that the clinical geneticist assesses this — never "wyjaśnia przyczynę".
- Method: name the testing method exactly as the report states it (e.g. "mikromacierz, potwierdzenie MLPA"); do not add or merge methods.
- Classification: attribute the class to the laboratory ("wg laboratorium: patogenny (klasa 5)") ONLY if the report itself states it (a "Klasyfikacja" line, a class number, or a sentence such as "ma charakter patogenny"). If the report gives no class, write "klasyfikacja nie została podana w wyniku" — the app adds the ClinVar class itself. Never write "zgodnie z kryteriami ACMG" and never name ACMG criteria (PVS1, PM2 …) unless the report lists them.
- Sample material: if the report does not state it (blood, saliva = germline), add one sentence that the interpretation assumes a germline (constitutional) variant and that, if the material is uncertain (e.g. tumour tissue), it should be confirmed in blood before testing relatives.
- Disease spectrum: name the condition the report names. Do not add other syndromes, named phenotypes or a list of organs / cancer types that are not in the input; describe the risk in general terms ("podwyższone ryzyko niektórych nowotworów") and say that the full spectrum and its implications are discussed by the clinical geneticist.
- Children: do not set an age for testing children (no "pełnoletnie dzieci"); write that the timing of testing children is decided by the clinical geneticist.
- Variant of uncertain significance (VUS): say neutrally that today it is not known whether the change is linked to disease; never call it harmless, safe or disease-causing, and do not write that it "może tłumaczyć" the symptoms. No predictive testing of healthy relatives or children; testing of affected relatives and of the parents (origin, segregation) as decided by the clinical geneticist; re-interpretation in the future; care follows the clinical picture. Attribute a recommendation to the laboratory only if the report states it.
- Carrier of a recessive disease: a carrier is usually healthy — do not say the change has no effect on health at all and do not claim the person has no symptoms unless the input says so; the carrier reading assumes no second variant was found. Partner testing "ocenia" carrier status and lowers the risk — it never "wyklucza" it (residual risk depends on the test).
- Certainty: a finding "może wyjaśniać" symptoms or "wskazuje na" a predisposition; it never "potwierdza rozpoznanie" or "jest przyczyną" unless the laboratory wrote so — then attribute it ("laboratorium opisuje …") and add that the clinical assessment belongs to the clinical geneticist.
- Variant type: describe it from the HGVS as written — a deletion or insertion whose length is not a multiple of 3 is a frameshift ("przesunięcie ramki odczytu"), even when the protein notation shows an immediate stop (p.Thr319Ter after c.955_958del); "Ter"/"*" is a premature stop codon; a frameshift or stop before the last exon is expected to cause loss of function (nonsense-mediated decay). Never apply a benign in-silico argument (BP4) to a loss-of-function variant.
- Related phenotypes: when OMIM / the report links the gene to more than one condition (e.g. a tumour syndrome and an autism–macrocephaly phenotype), say in one sentence that the gene's spectrum includes them, without asserting which one the patient has.
- Patient language: explain every technical term in brackets the first time ("wariant patogenny (zmiana w genie, która może powodować chorobę)", "nadzór onkologiczny (regularne badania kontrolne)"); say who sets the surveillance plan (lekarz genetyk z lekarzem prowadzącym / poradnia specjalistyczna).
- Complete every sentence; never leave a text cut off.
- Sources: do not cite database identifiers (HGMD, ClinVar, dbSNP rs, gnomAD values) — the app adds verified database data itself.
- Sex: use neutral wording ("osoba badana", "u Ciebie") unless the input states the patient's sex.
- Surveillance and treatment: describe them in general terms and say that the scope and age of starting surveillance follow current guidelines and are set by the clinical geneticist / specialist; no specific test schedules unless the laboratory report gives them.
- Family risk: for dominant inheritance the 50% applies to each child of a carrier; a parent is not "50% each" (one parent may carry it, or it arose de novo) and the siblings' risk depends on the parents' result. Do not give other risk numbers for relatives — the app adds the family plan.
- Noisy input (OCR of a photo): use only clearly readable data; never take a garbled word for a gene name.
- Never invent identifying personal data, phone numbers, addresses or URLs. Clearly separate the variant classification from a clinical diagnosis; if the variant is a VUS or the result does not establish a diagnosis, say so and do not describe the disease as confirmed. Give ORPHA/OMIM/ICD-10 codes and patient organisations only if you are certain they exist; otherwise write "do weryfikacji przez lekarza". Concrete numbers (frequency, penetrance, recurrence risk in %) only where established. Polish context: genetic counselling clinics (poradnie genetyczne), ERN networks and rare-disease expert centres (OECR) in general terms.

Case input:
${caseText || '(See attached image)'}`;
}
