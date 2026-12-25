// Draw the driver images of app/drivers.json from the app's icons: black on white, as the `il` driver's.
// The images are committed; run this after adding a driver. Needs Playwright with Chromium, which is
// not a dependency of this repository.
// usage: node tools/driver-images.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const drivers = new URL('../app/drivers/', import.meta.url);
const table = JSON.parse(readFileSync(new URL('../app/drivers.json', import.meta.url), 'utf8'));
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [id, { icon }] of Object.entries(table)) {
  const svg = readFileSync(new URL(`il/assets/icons/${icon}.svg`, drivers), 'utf8');
  const images = new URL(`${id}/assets/images/`, drivers);
  mkdirSync(images, { recursive: true });
  for (const [name, size] of [['small', 75], ['large', 500], ['xlarge', 1000]]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body { margin: 0; background: #fff; } svg { display: block; width: 60vw; margin: 20vw; }</style>${svg}`);
    await page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, images)) });
  }
}
await browser.close();
