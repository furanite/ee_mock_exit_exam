// Builds the single self-contained page: dist/question-extractor.html
import { build } from 'esbuild';
import fs from 'node:fs';
const b64 = p => fs.readFileSync(p).toString('base64');
const test = process.argv.includes('--test');
const r = await build({ entryPoints: [test ? 'src/core.js' : 'src/app.js'], bundle: true, format: 'iife', ...(test ? { globalName: 'QX' } : {}), minify: !test, write: false, target: 'chrome100', legalComments: 'none', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' });
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const embed = (id, p) => `<script type="text/plain" id="${id}">${b64(p)}</script>`;
let css = fs.readFileSync('node_modules/katex/dist/katex.min.css', 'utf8').replace(/url\(fonts\/([\w-]+)\.woff2\) format\("woff2"\),url\([^)]*\) format\("woff"\),url\([^)]*\) format\("truetype"\)/g, (m, f) => `url(data:font/woff2;base64,${b64('node_modules/katex/dist/fonts/' + f + '.woff2')}) format("woff2")`);
// The recognition worker normally downloads its engine from the internet. Here the engine is placed in the same script, so the download step is removed.
function ocrWorker() {
  const src = fs.readFileSync('node_modules/tesseract.js/dist/worker.min.js', 'utf8'), out = src.replace('if(r.g.importScripts(l),void 0!==r.g.TesseractCore', 'if(void 0!==r.g.TesseractCore');
  // (second patch: tesseract.js names an embedded language by its data instead of its code)
  const fixed = out.replace('return"string"==typeof t?t:t.data})).join("+")', 'return"string"==typeof t?t:t.code})).join("+")');
  if (out === src || fixed === out) throw new Error('tesseract.js worker changed: update the patches in build.mjs');
  return fs.readFileSync('node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'utf8') + ';\n' + fixed;
}
const page = fs.readFileSync('src/page.html', 'utf8');
const html = page.replace('/*KATEX*/', () => css).replace('<!--EMBED-->', () => [`<script type="text/plain" id="ocr-worker">${Buffer.from(ocrWorker()).toString('base64')}</script>`, embed('ocr-lang', 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')].join('\n')).replace('/*APP*/', () => js);
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync(test ? 'dist/test.html' : 'dist/question-extractor.html', html);
console.log((html.length / 1e6).toFixed(1) + ' MB');

// The hosted copy (GitHub Pages): a small page plus separate files, so it opens quickly and the browser can cache it.
// Its content-security rule lets the page talk to its own site only, so a question paper cannot be sent anywhere.
if (!test) {
  const out = '../../docs/question-extractor';
  fs.mkdirSync(out + '/ocr', { recursive: true });
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'self' blob: data:; base-uri 'none'; form-action 'none'">`;
  fs.writeFileSync(out + '/index.html', page.replace('<meta charset="utf-8">', '<meta charset="utf-8">' + csp + '<meta name="robots" content="noindex">').replace('<style>/*KATEX*/</style>', '<link rel="stylesheet" href="katex.css">').replace('<!--EMBED-->\n', '').replace('<script>/*APP*/</script>', '<script src="app.js"></script>'));
  fs.writeFileSync(out + '/katex.css', css);
  fs.writeFileSync(out + '/app.js', r.outputFiles[0].text);
  fs.writeFileSync(out + '/ocr/worker.js', ocrWorker());
  fs.copyFileSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', out + '/ocr/eng.dat');
  fs.copyFileSync('dist/question-extractor.html', out + '/question-extractor-offline.html');
  console.log('hosted copy written to docs/question-extractor');
}
