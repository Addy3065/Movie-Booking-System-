// Builds the interview PDFs.
// Usage: node docs/interview-book/build.mjs          → docs/Backend-Interview-Handbook.pdf (full book, this folder)
//        node docs/interview-book/build.mjs quick    → docs/Backend-Interview-Quick-Guide.pdf (short version, quick/)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire('/home/ubuntu/agent-orch/package.json');
const { chromium } = require('playwright-core');

const root = path.dirname(fileURLToPath(import.meta.url));
const quick = process.argv[2] === 'quick';
const dir = quick ? path.join(root, 'quick') : root;
const out = path.resolve(root, '..', quick ? 'Backend-Interview-Quick-Guide.pdf' : 'Backend-Interview-Handbook.pdf');
const html = path.join(dir, 'book.html');
const title = quick ? 'Marquee Backend Interview Quick Guide' : 'Marquee Backend Interview Handbook';

const chapters = fs.readdirSync(dir).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();

execFileSync('pandoc', [
  ...chapters.map((c) => path.join(dir, c)),
  '--from=markdown+fenced_divs',
  '--to=html5',
  '--standalone',
  '--toc',
  '--toc-depth=2',
  '--highlight-style=tango',
  `--css=${path.join(root, 'book.css')}`,
  ...(quick ? [`--css=${path.join(dir, 'quick.css')}`] : []),
  '--embed-resources',
  `--metadata=title:${title}`,
  `--template=${path.join(dir, 'template.html')}`,
  `--output=${html}`,
]);

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('file://' + html, { waitUntil: 'networkidle' });
await page.pdf({
  path: out,
  format: 'A4',
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate: `<div style="width:100%;font-family:Inter,system-ui,sans-serif;font-size:8px;color:#8a8a8e;padding:0 18mm;display:flex;justify-content:space-between">
      <span>${title.replace('Marquee ', 'Marquee · ')}</span><span class="pageNumber"></span></div>`,
  margin: { top: '18mm', bottom: '18mm', left: '18mm', right: '18mm' },
});
await browser.close();
console.log(out);
