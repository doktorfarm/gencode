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
    const callGemini = (withThinking, m = model) => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: maxOut,
            ...(withThinking ? thinkingFor(m, env) : {})
          }
        })
      });
    // Retry transient errors (overloaded model, rate limit); then try FALLBACK_MODEL if set.
    const transient = (st) => st === 429 || st === 500 || st === 503 || st === 504 || st === 524;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let res, lastStatus = 0;
    const attempt = async (m) => {
      let thinking = true;
      for (const wait of [0, 1500, 4000]) {
        if (wait) await sleep(wait);
        try { res = await callGemini(thinking, m); } catch { res = null; lastStatus = 0; continue; }
        if (res.status === 400 && thinking) { thinking = false; res = await callGemini(false, m); }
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
      return json(502, { error: lastStatus === 503 || lastStatus === 429 ? 'busy' : 'upstream', status: lastStatus, remaining });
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

function buildPrompt(caseText) {
  return `You are a board-certified clinical geneticist. Analyze the provided clinical genetics case (across ANY domain: monogenic AD/AR/XL, cytogenetics/translocations, metabolic, neurogenetics, cardiogenetics, or oncogenetics) and return ONLY a valid JSON object matching this exact structure (no markdown fences). Never invent identifying personal data. Clearly separate variant classification from clinical diagnosis. To keep the answer fast: write every "pl" value in Polish and set EVERY "en" value (and "actionEn") to an empty string "", and set "rawText" to { "pl": "", "en": "" }. Keep texts concise.
{
  "title": { "pl": "Polish title", "en": "English title" },
  "category": { "pl": "Dziedzina genetyki PL", "en": "Genetics domain EN" },
  "inheritanceMode": { "pl": "Model dziedziczenia PL (np. AD, AR, XL, aberracja chromosomowa)", "en": "Inheritance mode EN" },
  "badge": { "pl": "Polish badge", "en": "English badge" },
  "rawText": { "pl": "Full case text in Polish", "en": "Full case text in English" },
  "patientReport": {
    "headline": { "pl": "Nagłówek dla pacjenta PL", "en": "Patient-friendly headline EN" },
    "summary": { "pl": "Proste wyjaśnienie dla pacjenta bez żargonu PL", "en": "Plain-language explanation for the patient EN" },
    "hereditaryExplanation": { "pl": "Proste wyjaśnienie dziedziczenia i ryzyka w rodzinie PL", "en": "Simple explanation of family risk EN" },
    "simpleSteps": { "pl": ["Krok 1 dla pacjenta", "Krok 2 dla rodziny", "Krok 3"], "en": ["Step 1 for patient", "Step 2 for relatives", "Step 3"] }
  },
  "variant": {
    "gene": "Gene symbol or Karyotype", "transcript": "RefSeq or Cytogenetic band", "hgvs_c": "c. notation or karyotype",
    "hgvs_p": "p. notation or consequence", "genomic_grch38": "GRCh38 coordinates or locus", "rsid": "rsID or OMIM",
    "classification": { "pl": "Klasyfikacja ACMG PL", "en": "ACMG classification EN" },
    "consequence": { "pl": "Opis molekularny dla lekarza PL", "en": "Molecular consequence for doctor EN" },
    "sampleSource": { "pl": "Badany materiał PL", "en": "Sample source EN" },
    "germlineLikelihood": "e.g. 100% Germline or ~70-75%"
  },
  "q2Analysis": {
    "verdictBanner": { "pl": "Główny wniosek kliniczny dla lekarza PL", "en": "Main specialist conclusion EN" },
    "cards": [ { "tag": { "pl": "Kategoria PL", "en": "Category EN" }, "title": { "pl": "Tytuł PL", "en": "Title EN" },
      "points": { "pl": ["Punkt specjalistyczny 1 PL", "Punkt 2 PL"], "en": ["Specialist point 1 EN", "Point 2 EN"] } } ]
  },
  "pedigreeMembers": [
    { "id": "II-1", "gen": "II", "label": "II-1", "name": { "pl": "Ojciec", "en": "Father" }, "sex": "M",
      "age": { "pl": "Wiek PL", "en": "Age EN" }, "subLabel": { "pl": "Status PL", "en": "Status EN" },
      "deceased": false, "proband": false, "phenotype": "unaffected",
      "condition": { "pl": "Stan kliniczny PL", "en": "Clinical condition EN" }, "x": 450, "y": 215, "priority": "step2",
      "testMethod": { "pl": "Zalecane badanie PL", "en": "Recommended test EN" },
      "clinicalRationale": { "pl": "Uzasadnienie dla lekarza PL", "en": "Specialist rationale EN" },
      "riskByScenario": {
        "pending": { "risk": "Ryzyko", "actionPl": "Zalecenie PL", "actionEn": "Action EN" },
        "germline_paternal": { "risk": "Ryzyko", "actionPl": "Zalecenie PL", "actionEn": "Action EN" },
        "germline_maternal": { "risk": "Ryzyko", "actionPl": "Zalecenie PL", "actionEn": "Action EN" },
        "somatic": { "risk": "0%", "actionPl": "Zalecenie PL", "actionEn": "Action EN" } } }
  ],
  "patientCard": {
    "title": { "pl": "Pisemna karta informacyjna dla pacjenta", "en": "Written patient information sheet" },
    "subtitle": { "pl": "Nazwa choroby • na podstawie wyniku badania", "en": "Disease name • based on the test result" },
    "sections": [
      { "key": "dx", "title": { "pl": "Rozpoznanie", "en": "Diagnosis" }, "items": [
        { "label": { "pl": "Nazwa choroby", "en": "Disease" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Genotyp", "en": "Genotype" }, "text": { "pl": "gen, wariant HGVS, zygotyczność, klasa ACMG", "en": "..." } },
        { "label": { "pl": "Kody", "en": "Codes" }, "text": { "pl": "ORPHA, OMIM, ICD-10", "en": "..." } } ] },
      { "key": "about", "title": { "pl": "Omówienie", "en": "Overview" }, "items": [
        { "label": { "pl": "Częstość", "en": "Frequency" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Patomechanizm", "en": "Pathomechanism" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Objawy, penetracja i ekspresja", "en": "Symptoms, penetrance and expressivity" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Zależność od wieku", "en": "Age dependence" }, "text": { "pl": "...", "en": "..." } } ] },
      { "key": "prog", "title": { "pl": "Rokowanie", "en": "Prognosis" }, "items": [
        { "label": { "pl": "Wyleczenie", "en": "Cure" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Jakość życia i samodzielność", "en": "Quality of life and independence" }, "text": { "pl": "...", "en": "..." } } ] },
      { "key": "risk", "title": { "pl": "Ryzyko powtórzenia", "en": "Recurrence risk" }, "items": [
        { "label": { "pl": "Sposób dziedziczenia", "en": "Inheritance" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Potomstwo", "en": "Offspring" }, "text": { "pl": "ryzyko w %", "en": "risk in %" } },
        { "label": { "pl": "Rodzice i rodzeństwo", "en": "Parents and siblings" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Inni krewni i diagnostyka prenatalna", "en": "Other relatives and prenatal diagnosis" }, "text": { "pl": "...", "en": "..." } } ] },
      { "key": "rec", "title": { "pl": "Zalecenia", "en": "Recommendations" }, "items": [
        { "label": { "pl": "Profilaktyka i nadzór", "en": "Prevention and surveillance" }, "text": { "pl": "badania i ich częstotliwość", "en": "..." } },
        { "label": { "pl": "Leczenie", "en": "Treatment" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Dalsze postępowanie", "en": "Next steps" }, "text": { "pl": "...", "en": "..." } } ] },
      { "key": "support", "title": { "pl": "Wsparcie", "en": "Support" }, "items": [
        { "label": { "pl": "Organizacje pacjentów", "en": "Patient organisations" }, "text": { "pl": "...", "en": "..." } },
        { "label": { "pl": "Placówki medyczne", "en": "Medical centres" }, "text": { "pl": "poradnie genetyczne, ośrodki eksperckie chorób rzadkich (OECR)", "en": "..." } } ] }
    ],
    "footer": { "pl": "Karta ma charakter informacyjny i nie zastępuje konsultacji lekarskiej. Wymaga weryfikacji przez lekarza genetyka przed przekazaniem pacjentowi.", "en": "This sheet is informational and does not replace medical consultation. It must be verified by a clinical geneticist before handing to the patient." }
  }
}

Rules for "patientCard": keep exactly these 6 sections, keys and item labels. Write the "pl" text in plain, empathetic Polish for a patient (short sentences, explain any medical term), with concrete numbers where established (frequency, penetrance, recurrence risk in %). Be specific to the disease in this case. Polish context: refer to genetic counselling clinics (poradnie genetyczne), ERN networks and Polish rare-disease expert centres (OECR) in general terms. Give ORPHA/OMIM/ICD-10 codes and names of patient organisations ONLY if you are certain they exist; otherwise write "do weryfikacji przez lekarza" / "to be verified by the physician". Never invent phone numbers, addresses or URLs. If the variant is VUS or the result does not establish a diagnosis, say so clearly in "Rozpoznanie" and do not describe the disease as confirmed.

Case input:
${caseText || '(See attached image)'}`;
}
