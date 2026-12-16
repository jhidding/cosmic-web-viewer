// Smoke test: serve the build, load a VTP file in headless Chromium, render the
// 3D view and the sky map, apply a query, and save screenshots.
//
//   npm run build && node scripts/smoke.mjs path/to/web.vtp [out-dir]

import { preview } from "vite";
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const file = resolve(process.argv[2] ?? "");
const out = resolve(process.argv[3] ?? "smoke-out");
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? "/usr/bin/chromium-browser";

const server = await preview({ preview: { port: 4179, strictPort: true }, logLevel: "warn" });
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
  await page.goto("http://localhost:4179/", { waitUntil: "load" });

  const input = await page.$("#file");
  await input.uploadFile(file);
  await page.waitForFunction(() => !document.getElementById("info").hidden || document.getElementById("progress").className === "error", { timeout: 300_000 });
  const info = await page.$eval("#info", el => el.innerText);
  const progress = await page.$eval("#progress", el => (el.hidden ? "" : el.textContent));
  console.log(info.replace(/\n/g, " | "));
  if (progress) console.log("progress:", progress);

  const settle = async name => {
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const t = await page.evaluate(() => {
      const r = window.cosmicWeb.renderer;
      const t0 = performance.now();
      r.render();
      r.gl.finish();
      return performance.now() - t0;
    });
    await page.screenshot({ path: `${out}/${name}.png` });
    console.log(`${name}: frame ${t.toFixed(0)} ms (software rendering)`);
  };

  await settle("3d");
  await page.evaluate(() => { const o = window.cosmicWeb.renderer.orbit; o.distance *= 0.25; });
  await settle("3d_close");
  await page.evaluate(() => {
    const cw = window.cosmicWeb;
    cw.setMode(1);
    document.getElementById("query").value = "dist BETWEEN 10 AND 60";
    cw.applyQuery();
  });
  await settle("sky");
  await page.evaluate(() => {
    const cw = window.cosmicWeb;
    Object.assign(cw.renderer.sky, { frame: "equatorial", lon: 54.62, lat: -35.45, zoom: 3 });
    document.getElementById("query").value =
      "CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 54.62, -35.45, 25)) = 1 AND dist < 40";
    cw.applyQuery();
  });
  await settle("sky_fornax");
  // catalogues: the Perseus–Pisces shell, as in StructureFormation.jl's chapter
  await page.click("#show-galaxies");
  await page.click("#show-abell");
  await page.waitForFunction(() => /\d/.test(document.getElementById("galaxy-status").textContent)
    && /\d/.test(document.getElementById("abell-status").textContent), { timeout: 60_000 });
  console.log("catalogues:", await page.$eval("#galaxy-status", e => e.textContent), "galaxies,",
    await page.$eval("#abell-status", e => e.textContent), "Abell clusters");
  await page.evaluate(() => {
    const cw = window.cosmicWeb;
    Object.assign(cw.renderer.sky, { frame: "equatorial", lon: 30, lat: 33, zoom: 1 });
    document.getElementById("query").value = "dist BETWEEN 40 AND 70";
    cw.applyQuery();
  });
  await settle("sky_catalogues");
  await page.evaluate(() => {
    const cw = window.cosmicWeb;
    cw.setMode(0);
    document.getElementById("query").value = "dist < 60";
    cw.applyQuery();
  });
  await settle("3d_catalogues");
  const qerr = await page.evaluate(() => {
    document.getElementById("query").value = "dist BETWEEN 10 AND";
    window.cosmicWeb.applyQuery();
    return document.getElementById("query-error").textContent;
  });
  console.log("query error shown:", qerr);
} finally {
  await browser.close();
  server.httpServer.close();
}
if (errors.length) { console.log("console errors:\n" + errors.join("\n")); process.exitCode = 1; }
