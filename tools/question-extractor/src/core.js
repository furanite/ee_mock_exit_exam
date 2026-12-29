import { readDocx } from './docx.js';
import { readPdf } from './pdf.js';
import { parse } from './parse.js';
export { readDocx, readPdf, parse }; export { openPdf } from "./pdf.js";
export async function extract(name, bytes, addImage, tell) {
  const head = String.fromCharCode(...bytes.slice(0, 5));
  let src;
  if (head.startsWith('%PDF')) src = await readPdf(bytes, addImage, tell);
  else if (head.startsWith('PK')) src = await readDocx(bytes, addImage);
  else if (/\.doc$/i.test(name)) throw new Error('Old Word files (.doc) cannot be read. Open the file in Word, choose Save As, pick "Word Document (.docx)" and drop the new file here.');
  else throw new Error('Only Word (.docx) and PDF files can be read.');
  const r = parse(src);
  return { ...r, kind: src.kind, pages: src.pages || 0, scanned: src.scanned || 0, doc: src.doc || null, ocrPages: src.ocrPages || [], notes: [...src.notes, ...r.notes], unused: [...r.unused, ...(src.dropped || [])] };
}
