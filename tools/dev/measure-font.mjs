// Regenerates tools/lib/font-metrics.json: advance widths of the label font, measured in
// headless Chrome. Run once when the label font changes: node tools/dev/measure-font.mjs
import puppeteer from 'puppeteer';
import fs from 'node:fs';
const browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] });
const page = await browser.newPage();
const chars = [];
for (let c = 32; c < 127; c++) chars.push(String.fromCharCode(c));
for (let c = 0x400; c <= 0x45f; c++) chars.push(String.fromCharCode(c));
chars.push(...'«»—–№…“”„’•×÷°€₽ÄÖÜäöüßÉÈÀÇéèàçñ');
const widths = await page.evaluate(list => {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = '100px Arial, sans-serif';
  return list.map(ch => [ch, Math.round(ctx.measureText(ch).width * 10) / 1000]);
}, chars);
await browser.close();
const table = Object.fromEntries(widths);
fs.writeFileSync(new URL('../lib/font-metrics.json', import.meta.url), JSON.stringify({ font: 'Arial', unit: 'em', fallback: 0.6, chars: table }));
console.log(Object.keys(table).length, table['a'], table['W'], table['ж'], table['Щ'], table[' ']);
