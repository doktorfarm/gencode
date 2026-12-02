/**
 * GenCode® — find and black out personal data on a photo / scan BEFORE it leaves the browser.
 * OCR runs locally (self-hosted tesseract.js + Polish model in js/vendor/tesseract, Apache-2.0).
 *
 * Blacked out:
 *   • any 11-digit number (PESEL), also when OCR splits it ("900101 12345")
 *   • whole lines that start with a personal-data label (Imię i nazwisko, Pacjent, PESEL, Adres, Data urodzenia, Tel., e-mail, Nr karty…)
 *   • e-mail addresses
 * Returns the redacted image, the redacted OCR text and how many areas were covered.
 * OCR is not perfect — the caller shows the preview so a person can check it.
 */

import { redactPersonalData } from './file-intake.js?v=202612022142';

const BASE = new URL('./vendor/tesseract/', import.meta.url).href;
const MAX_SIDE = 2400;

const LABEL_AT_START =
  /^\s*(imi\s?[eę]|nazwisko|pacjent(ka)?\s*:|osoba\s+badana\s*:|pesel|adres|data\s+urodzenia|ur\.|tel(efon)?\.?\s*[:\-–]|e-?mail|kontakt|nr\s+(karty|historii|dokumentu|ubezpieczenia|identyfikacyjny)|numer\s+(karty|historii)|lekarz\s+zlecaj)/i;

/** Map characters OCR often confuses with digits; null when the token is clearly a word, not a number. */
const CONFUSABLE = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', Z: '2', z: '2', S: '5', s: '5', $: '5', B: '8', G: '6', b: '6', g: '9', q: '9', T: '7' };
function ocrDigits(token) {
  const t = token.replace(/[.,;:()\[\]\-–\/]/g, '');
  if (!t) return '';
  let out = '';
  let letters = 0;
  for (const ch of t) {
    if (/\d/.test(ch)) out += ch;
    else if (CONFUSABLE[ch]) { out += CONFUSABLE[ch]; letters++; }
    else return null;
  }
  return letters > Math.max(2, out.length / 3) ? null : out;
}

let workerPromise = null;
async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import('./vendor/tesseract/tesseract.esm.min.js');
      return Tesseract.createWorker('pol', 1 /* LSTM only */, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
        langPath: BASE + 'lang',
        workerBlobURL: false,
        gzip: true,
        logger: (m) => {
          if (m && typeof m.progress === 'number') onProgress?.(m.status, m.progress);
        }
      });
    })().catch((e) => {
      workerPromise = null;
      throw e;
    });
  }
  return workerPromise;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image_decode'));
    img.src = src;
  });
}

/** Flatten tesseract "blocks" output into lines with their words. */
function linesOf(data) {
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) out.push(l);
  return out;
}

export async function redactImage({ base64, mime }, onProgress) {
  const img = await loadImage(`data:${mime};base64,${base64}`);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  onProgress?.('ładowanie OCR', 0);
  const worker = await getWorker(onProgress);
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });

  const boxes = [];
  const pad = Math.max(3, Math.round(canvas.width / 400));
  const add = (bb) => bb && boxes.push(bb);

  for (const line of linesOf(data)) {
    const text = (line.text || '').trim();
    const words = line.words || [];
    if (LABEL_AT_START.test(text)) {
      add(line.bbox);
      continue;
    }
    // 11 digits in a row (PESEL), possibly split by OCR into neighbouring words and with letters misread for digits
    for (let i = 0; i < words.length; i++) {
      let digits = '';
      let real = 0;
      for (let j = i; j < Math.min(words.length, i + 4); j++) {
        const w = words[j].text || '';
        if (!/\d/.test(w) && j === i) break;
        const asDigits = ocrDigits(w);
        if (asDigits === null) break; // a real word ends the number
        digits += asDigits;
        real += (w.match(/\d/g) || []).length;
        if (digits.length >= 10 && digits.length <= 12 && real >= 8) {
          for (let k = i; k <= j; k++) add(words[k].bbox);
          break;
        }
        if (digits.length > 12) break;
      }
      // e-mail, also when OCR misreads "@" (as Q, ©, ®, a, @)
      if (/^[\w.+-]+[@Q©®]\w[\w-]*\.[a-z]{2,}[.,;]?$/i.test(words[i].text || '') && /[@Q©®]/.test(words[i].text || '')) add(words[i].bbox);
    }
  }

  ctx.fillStyle = '#000';
  for (const b of boxes) ctx.fillRect(b.x0 - pad, b.y0 - pad, b.x1 - b.x0 + 2 * pad, b.y1 - b.y0 + 2 * pad);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  const textRed = redactPersonalData(data.text || '');
  return {
    base64: dataUrl.split(',')[1],
    mime: 'image/jpeg',
    previewUrl: dataUrl,
    covered: boxes.length,
    text: textRed.text,
    confidence: Math.round(data.confidence || 0)
  };
}
