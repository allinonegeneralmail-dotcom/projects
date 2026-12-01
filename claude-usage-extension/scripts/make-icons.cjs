// Renders extension/icons/icon{16,32,48,128}.png from the SVG below.
// Usage: node scripts/make-icons.cjs   (needs Playwright with Chromium)
const path = require('node:path');
const { chromium } = require('playwright');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#1f1e1c"/>
  <path d="M28 84a40 40 0 1 1 72 0" fill="none" stroke="#4a4740" stroke-width="14" stroke-linecap="round"/>
  <path d="M28 84a40 40 0 0 1 56-52" fill="none" stroke="#7ea6f0" stroke-width="14" stroke-linecap="round"/>
  <circle cx="64" cy="68" r="9" fill="#f1eee7"/>
</svg>`;

(async () => {
  const browser = await chromium.launch();
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${SVG}`);
    await page.screenshot({
      path: path.join(__dirname, '..', 'extension', 'icons', `icon${size}.png`),
      omitBackground: true,
    });
    await page.close();
  }
  await browser.close();
})();
