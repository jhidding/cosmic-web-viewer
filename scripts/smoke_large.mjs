// Smoke test for a web too large to draw whole: load it, check that only the
// nodes come up, apply selections, and save screenshots.
//
//   npm run build && node scripts/smoke_large.mjs path/to/large.vtp [out-dir]

import { preview } from "vite";
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const file = resolve(process.argv[2] ?? "");
const out = resolve(process.argv[3] ?? "smoke-out");
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? "/usr/bin/chromium-browser";

const server = await preview({ preview: { port: 4180, strictPort: true }, logLevel: "warn" });
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"],
});
const errors = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 850 });
  page.on("console", m => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
  page.on("pageerror", e => errors.push(String(e)));
  await page.goto("http://localhost:4180/", { waitUntil: "load" });

  const t0 = Date.now();
  await (await page.$("#file")).uploadFile(file);
  await page.waitForFunction(() => !document.getElementById("info").hidden || document.getElementById("progress").className === "error", { timeout: 600_000 });
  const report = async label => {
    const info = await page.$eval("#info", el => el.innerText.replace(/\n/g, " | "));
    const progress = await page.$eval("#progress", el => (el.hidden ? "" : `[${el.className}] ${el.textContent}`));
    console.log(`${label} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${info}`);
    if (progress) console.log("  progress:", progress);
    const qerr = await page.$eval("#query-error", el => (el.hidden ? "" : el.textContent));
    if (qerr) console.log("  query error:", qerr);
  };
  await report("opened");

  const select = async (query, name) => {
    const t = Date.now();
    await page.evaluate(q => { document.getElementById("query").value = q; window.cosmicWeb.applyQuery(); }, query);
    await page.waitForFunction(() => !window.cosmicWeb.busy(), { timeout: 600_000, polling: 200 });
    console.log(`select "${query}": ${((Date.now() - t) / 1000).toFixed(1)} s`);
    await report(name);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.screenshot({ path: `${out}/${name}.png` });
  };
  await page.screenshot({ path: `${out}/overview.png` });
  await select("dist < 40", "sphere40");
  await page.evaluate(() => { const o = window.cosmicWeb.renderer.orbit; o.distance *= 0.3; window.cosmicWeb.renderer.requestRender(); });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: `${out}/sphere40_close.png` });
  await select("dist < 30 AND (type <> 'wall' OR qmeasure > 4)", "thick_walls");
  await page.evaluate(() => window.cosmicWeb.setMode(1));
  await page.evaluate(() => Object.assign(window.cosmicWeb.renderer.sky, { frame: "equatorial", lon: 54.62, lat: -35.45, zoom: 3 }));
  await select("CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 54.62, -35.45, 25)) = 1 AND dist < 60", "sky_fornax");
  await select("dist < 400", "too_large");
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) { console.log("errors:"); errors.forEach(e => console.log("  " + e)); }
