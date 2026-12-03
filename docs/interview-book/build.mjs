// Builds docs/Backend-Interview-Handbook.pdf from the chapter files in this folder.
// Usage: node docs/interview-book/build.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire('/home/ubuntu/agent-orch/package.json');
const { chromium } = require('playwright-core');

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(dir, '..', 'Backend-Interview-Handbook.pdf');
const html = path.join(dir, 'book.html');

const chapters = fs.readdirSync(dir).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();

execFileSync('pandoc', [
  ...chapters.map((c) => path.join(dir, c)),
  '--from=markdown+fenced_divs',
  '--to=html5',
  '--standalone',
  '--toc',
  '--toc-depth=2',
  '--highlight-style=tango',
  `--css=${path.join(dir, 'book.css')}`,
  '--embed-resources',
  '--metadata=title:Marquee Backend Interview Handbook',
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
      <span>Marquee · Backend Interview Handbook</span><span class="pageNumber"></span></div>`,
  margin: { top: '18mm', bottom: '18mm', left: '18mm', right: '18mm' },
});
await browser.close();
console.log(out);
