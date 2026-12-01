/**
 * GenCode® — read a result file in the browser (nothing is uploaded).
 *  • PDF with a text layer (typical lab report) → extracted text
 *  • scanned PDF (no text layer)                → page 1 rendered to PNG (needs the AI reader)
 *  • image (JPG/PNG/HEIC…)                      → image (needs the AI reader)
 *  • .txt / .md / .csv                          → text
 * Uses a self-hosted copy of pdf.js (js/vendor/pdfjs, Apache-2.0).
 */

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_PAGES = 30;

let pdfjsPromise = null;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('./vendor/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    });
  }
  return pdfjsPromise;
}

const toBase64 = (buf) => {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Rebuild reading order from item geometry: new line when y changes, a space only where there is a visible gap. */
function pageText(content) {
  const lines = [];
  let line = '';
  let lastY = null;
  let lastEnd = null;
  for (const it of content.items) {
    if (!('str' in it)) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    const h = Math.abs(it.transform[3]) || Math.abs(it.height) || 10;
    if (lastY !== null && Math.abs(y - lastY) > h * 0.5) {
      lines.push(line);
      line = '';
      lastEnd = null;
    }
    if (it.str) {
      const gap = lastEnd === null ? 0 : x - lastEnd;
      if (line && gap > h * 0.15 && !line.endsWith(' ') && !it.str.startsWith(' ')) line += ' ';
      line += it.str;
      lastEnd = x + (it.width || 0);
    }
    lastY = y;
    if (it.hasEOL) {
      lines.push(line);
      line = '';
      lastY = null;
      lastEnd = null;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').normalize('NFC');
}

async function readPdf(file, onProgress) {
  const lib = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await lib.getDocument({ data, isEvalSupported: false }).promise;
  const n = Math.min(doc.numPages, MAX_PAGES);
  const parts = [];
  for (let p = 1; p <= n; p++) {
    onProgress?.(`strona ${p}/${n}`);
    const page = await doc.getPage(p);
    parts.push(pageText(await page.getTextContent()));
  }
  const text = parts.join('\n\n').replace(/[ \t]+\n/g, '\n').trim();
  if (text.replace(/\s/g, '').length >= 60) return { kind: 'text', text, pages: n, source: 'pdf' };

  // Scanned PDF: no text layer → render the first page for the AI reader
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  const dataUrl = canvas.toDataURL('image/png');
  return { kind: 'image', base64: dataUrl.split(',')[1], mime: 'image/png', previewUrl: dataUrl, source: 'pdf-scan' };
}

export async function readCaseFile(file, onProgress) {
  if (!file) throw new Error('no_file');
  if (file.size > MAX_BYTES) throw new Error('too_large');
  const name = (file.name || '').toLowerCase();
  const type = file.type || '';

  if (type === 'application/pdf' || name.endsWith('.pdf')) return readPdf(file, onProgress);

  if (type.startsWith('text/') || /\.(txt|md|csv|tsv)$/.test(name)) {
    return { kind: 'text', text: (await file.text()).trim(), source: 'text' };
  }

  if (type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif)$/.test(name)) {
    const buf = await file.arrayBuffer();
    const mime = type || 'image/jpeg';
    return { kind: 'image', base64: toBase64(buf), mime, source: 'image' };
  }

  if (/\.(docx?|odt|rtf)$/.test(name)) throw new Error('word');
  throw new Error('unsupported');
}

/**
 * Remove obvious personal identifiers from report text before it is stored or sent to the AI reader.
 * Lines with a personal-data label keep the label, the value is replaced. Clinical content is untouched.
 */
export function redactPersonalData(text) {
  const LABEL =
    /^(\s*(?:imi\s?[eę]\s*(?:i\s*nazwisko)?|nazwisko(?:\s*i\s*imi\s?[eę])?|(?:pacjent(?:ka)?|osoba\s+badana)(?=\s*:)|pesel|adres(?:\s+zamieszkania)?|data\s+(?:urodzenia|ur\.?)|ur\.|tel(?:efon)?\.?|e-?mail|kontakt|nr\s+(?:karty|historii|dokumentu|ubezpieczenia|identyfikacyjny)|numer\s+(?:karty|historii)|lekarz\s+zlecaj[aą]cy)\s*[:\-–]\s*)(.+)$/gim;
  let removed = 0;
  let out = String(text || '').replace(LABEL, (m, label) => {
    removed++;
    return `${label}[usunięto]`;
  });
  // phone numbers after "tel." / "telefon" even without a colon: "tel. 600 100 200", "telefon +48 600-100-200"
  out = out.replace(/\b(tel(?:efon)?\.?\s*)(\+?\d[\d\s\-()]{7,}\d)/gi, (m, label) => {
    removed++;
    return `${label}[usunięto]`;
  });
  out = out.replace(/\b\d{11}\b/g, () => {
    removed++;
    return '[PESEL usunięty]';
  });
  // OCR text: 11 characters with at least 8 digits and the rest look-alikes (O→0, l/I→1, S→5, B→8)
  out = out.replace(/(?<![\w])[0-9OoDQlIi|SsBZz]{11}(?![\w])/g, (m) => {
    if ((m.match(/\d/g) || []).length < 8) return m;
    removed++;
    return '[PESEL usunięty]';
  });
  out = out.replace(/[\w.+-]+[@©®][\w-]+\.[\w.]+/g, () => {
    removed++;
    return '[e-mail usunięty]';
  });
  return { text: out, removed };
}
