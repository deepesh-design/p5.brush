// Renders BLOOM frame by frame with headless Chromium.
//
//   node examples/butterfly/render.mjs --out frames/            all frames (24 fps)
//   node examples/butterfly/render.mjs --out stills/ --at 3,15.5,36.1
//   node examples/butterfly/render.mjs --out frames/ --from 0 --to 840 --shard 0/2
//
// Then encode (see README in SCRIPT.md):
//   ffmpeg -framerate 24 -i frames/%05d.png -i score.wav -c:v libx264 -pix_fmt yuv420p -crf 16 -c:a aac bloom.mp4
import { mkdir, writeFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startServer } from "../../test/e2e/harness.mjs";
import { chromium } from "playwright-chromium";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const FPS = 24, DURATION = 84;
const out = resolve(args.out ?? "frames");
await mkdir(out, { recursive: true });

let frames;
if (args.at) frames = args.at.split(",").map(Number).map((s) => ({ t: s, name: `t${s.toFixed(2).padStart(6, "0")}.png` }));
else {
  const from = Number(args.from ?? 0), to = Number(args.to ?? FPS * DURATION);
  const [k, n] = (args.shard ?? "0/1").split("/").map(Number);
  frames = [];
  for (let i = from; i < to; i++) if (i % n === k) frames.push({ t: i / FPS, name: `${String(i).padStart(5, "0")}.png` });
}

const port = Number(args.port ?? 8130);
const server = await startServer(port).catch(() => null);
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on("pageerror", (e) => console.error("pageerror:", e.message));
page.on("console", (m) => { if (m.type() === "error") console.error("console:", m.text()); });
await page.goto(`http://127.0.0.1:${port}/examples/butterfly/index.html?record`);
await page.waitForFunction(() => window.filmReady === true, null, { timeout: 120000 });

const t0 = Date.now();
let done = 0;
for (const f of frames) {
  const file = join(out, f.name);
  if (!args.at && !args.force) { try { await access(file); done++; continue; } catch {} }
  const url = await page.evaluate((s) => window.renderAt(s), f.t);
  await writeFile(file, Buffer.from(url.split(",")[1], "base64"));
  done++;
  if (done % 24 === 0 || args.at) {
    const rate = (Date.now() - t0) / done / 1000;
    console.log(`${f.name}  t=${f.t.toFixed(2)}s  ${done}/${frames.length}  ${rate.toFixed(2)} s/frame`);
  }
}
await browser.close();
server?.close();
