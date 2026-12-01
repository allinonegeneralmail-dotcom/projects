// Renders public/icon-192.png and icon-512.png from public/icon.svg (needs Playwright).
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const pub = path.join(__dirname, '..', 'public');
(async () => {
  const svg = fs.readFileSync(path.join(pub, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  for (const size of [192, 512]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: path.join(pub, `icon-${size}.png`), omitBackground: true });
    await page.close();
  }
  await browser.close();
})();
