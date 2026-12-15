// =============================================================================
//  BLOOM: a silent watercolour short painted with p5.brush
//
//  Story, shot list and direction notes: ./SCRIPT.md
//
//  Every frame is a pure function of film time T (seconds), so the film plays
//  live in the browser and renders frame-exactly offline (see render.mjs).
//
//    index.html            play in real time (click to pause / resume)
//    index.html?t=36       start at 0:36
//    index.html?record     frame-by-frame mode used by render.mjs
//
//  Sets:   cocoon (0:00–0:14) · valley (0:14–0:46, 0:58–1:18)
//          grass  (0:46–0:58) · title  (1:18–1:24)
// =============================================================================

const W = 1280, H = 720, FPS = 24, DURATION = 84;
const BAR = 88;                                   // 2.35:1 letterbox bars

const Q = new URLSearchParams(location.search);
const RECORD = Q.has("record");
const START = Q.has("t") ? parseFloat(Q.get("t")) : 0;

let T = 0;
let clock0 = 0, pausedAt = null;
let glowG, beamG, vignetteG, grainG, titleG;
let CAM = { x: W / 2, y: H / 2, z: 1 };
let LIGHTS = [];                                  // native additive light pass

// ── Maths ────────────────────────────────────────────────────────────────────
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const ss = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - clamp(t), 3);
const backOut = (t) => { t = clamp(t); const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(Math.PI * (t - a) / (b - a)));
const TAU = Math.PI * 2;
const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// Catmull–Rom through keyframes [[t, a, b, c...], ...] → [a, b, c...]
function track(keys, t) {
  if (t <= keys[0][0]) return keys[0].slice(1);
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1].slice(1);
  let i = 0;
  while (keys[i + 1][0] < t) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(keys.length - 1, i + 2)];
  const u = (t - k1[0]) / (k2[0] - k1[0]), u2 = u * u, u3 = u2 * u;
  const out = [];
  for (let j = 1; j < k1.length; j++) {
    const p0 = k0[j], p1 = k1[j], p2 = k2[j], p3 = k3[j];
    out.push(0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3));
  }
  return out;
}

// ── Colour ───────────────────────────────────────────────────────────────────
// tone(): a hue seen through the film's grey. sat 0 = rain-washed world,
// sat 1 = full colour; dark pulls toward storm ink; haze toward the sky.
const HEX = {};
function rgb(hex) {
  if (!HEX[hex]) { const n = parseInt(hex.slice(1), 16); HEX[hex] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  return HEX[hex];
}
function tone(hex, sat = 1, dark = 0, haze = 0, hazeHex = "#c9ccce") {
  const [r, g, b] = rgb(hex);
  const l = 0.3 * r + 0.59 * g + 0.11 * b;
  let R = mix(l * 0.93 + 6, r, sat), G = mix(l * 0.95 + 9, g, sat), B = mix(l * 0.99 + 15, b, sat);
  const [hr, hg, hb] = rgb(hazeHex);
  R = mix(R, hr, haze); G = mix(G, hg, haze); B = mix(B, hb, haze);
  const k = 1 - dark;
  return color(R * k + 18 * dark, G * k + 20 * dark, B * k + 26 * dark);
}
function lerpHex(a, b, t) {
  const A = rgb(a), B = rgb(b);
  return "#" + [0, 1, 2].map((i) => Math.round(mix(A[i], B[i], clamp(t))).toString(16).padStart(2, "0")).join("");
}

// ── Brush state helpers ──────────────────────────────────────────────────────
function paint(c, op = 200, bleed = 0.12, tex = 0.35, ring = 0.45) {
  brush.noStroke(); brush.noHatch(); brush.noWash();
  brush.fill(c, op); brush.fillBleed(bleed); brush.fillTexture(tex, ring);
}
function flat(c, op = 255) { brush.noStroke(); brush.noHatch(); brush.noFill(); brush.wash(c, op); }
function ink(name, c, w = 1) { brush.noFill(); brush.noWash(); brush.noHatch(); brush.set(name, c, w); }

// ── Camera ───────────────────────────────────────────────────────────────────
function beginCam(x, y, z, shake = 0) {
  const sx = shake * (noise(T * 7.3, 1) - 0.5) * 26, sy = shake * (noise(T * 7.1, 9) - 0.5) * 20;
  CAM = { x: x + sx / z, y: y + sy / z, z };
  push();
  translate(W / 2, H / 2); scale(z); translate(-CAM.x, -CAM.y);
}
const endCam = () => pop();
const toScreen = (x, y) => [(x - CAM.x) * CAM.z + W / 2, (y - CAM.y) * CAM.z + H / 2];
function light(x, y, r, hex, a, world = true) {
  const [sx, sy] = world ? toScreen(x, y) : [x, y];
  LIGHTS.push([sx, sy, world ? r * CAM.z : r, hex, a]);
}

// ── Native sky gradient (drawn before any brush mark) ────────────────────────
function skyGradient(stops) {
  noStroke();
  for (let i = 0; i < stops.length - 1; i++) {
    const [y0, c0] = stops[i], [y1, c1] = stops[i + 1];
    beginShape();
    fill(c0); vertex(0, y0); vertex(W, y0);
    fill(c1); vertex(W, y1); vertex(0, y1);
    endShape(CLOSE);
  }
}

// =============================================================================
//  THE BUTTERFLY RIG
// =============================================================================
// Units: wingspan ≈ 108 at s = 1. Head points to local −y.
const FORE = [[2, -6], [12, -28], [30, -44], [48, -48], [55, -40], [49, -22], [32, -5], [7, 0]];
const HIND = [[3, 0], [24, 1], [40, 9], [43, 24], [31, 38], [16, 41], [6, 27], [2, 10]];
const HIND_TORN = [[3, 0], [24, 1], [40, 9], [43, 22], [33, 26], [30, 33], [22, 30], [16, 41], [6, 27], [2, 10]];
const VEINS = [
  [[3, -3], [20, -30], [46, -46]], [[4, -2], [30, -24], [52, -38]], [[5, -1], [30, -12], [48, -22]],
  [[4, 2], [24, 12], [40, 20]], [[4, 3], [20, 22], [30, 36]], [[3, 4], [12, 24], [14, 38]],
];
const DOTS = [[44, -44, 2], [50, -38, 1.8], [52, -31, 1.5], [38, -45, 1.6], [37, 33, 1.7], [26, 39, 1.8], [41, 24, 1.5]];
const WINGS = {
  monarch: ["#ee7d1f", "#f6a23a"],
  azure:   ["#3c78c8", "#6fa8e0"],
  lemon:   ["#f0c22b", "#f7dc6a"],
  coral:   ["#ec6a5c", "#f59a7a"],
};

// o: {s, heading, open (0 closed … 1 flat), sat, wingScale, torn, kind, cheap}
function butterfly(x, y, o) {
  const s = o.s ?? 1, open = clamp(o.open ?? 1), sat = o.sat ?? 1, ws = o.wingScale ?? 1;
  const [main, light2] = WINGS[o.kind ?? "monarch"];
  const id = o.id ?? 1;
  push();
  translate(x, y);
  rotate((o.heading ?? -90) + 90);
  scale(s);
  const ox = 0.1 + 0.9 * open;
  const dark = tone("#22160f", Math.max(0.4, sat));

  for (const side of [-1, 1]) {
    push();
    scale(side * ox * ws, ws);
    if (o.cheap) {
      flat(tone(main, sat), 235);
      brush.polygon(HIND); brush.polygon(FORE);
    } else {
      const hind = side > 0 && o.torn ? HIND_TORN : HIND;
      flat(tone(main, sat), 255);
      brush.polygon(hind); brush.polygon(FORE);
      randomSeed(id * 10 + (side > 0 ? 1 : 2));
      paint(tone(light2, sat), 120, 0.03, 0.4, 0.1);
      brush.polygon(hind.map(([a, b]) => [a * 0.7 + 3, b * 0.7]));
      randomSeed(id * 10 + (side > 0 ? 3 : 4));
      paint(tone(main, sat, 0.18), 120, 0.04, 0.5, 0.9);
      brush.polygon(FORE);
      randomSeed(id * 10 + (side > 0 ? 5 : 6));
      paint(tone(main, sat, 0.12), 120, 0.04, 0.3, 0.6);
      brush.polygon(side > 0 && o.torn ? HIND_TORN : HIND);
      // ink: borders and veins
      ink("marker", dark, 1.7);
      brush.spline(FORE.slice(1, 6), 0.3);
      brush.spline(hind.slice(2, hind.length - 1), 0.3);
      ink("pen", dark, 1.0);
      brush.spline(FORE.concat([FORE[0]]), 0.15);
      brush.spline(hind.concat([hind[0]]), 0.15);
      for (const v of VEINS) brush.spline(v, 0.5);
      // cream dots
      flat(tone("#fff4dc", sat), 255);
      for (const [dx, dy, r] of DOTS) if (!(side > 0 && o.torn && dy > 20)) brush.circle(dx, dy, r, 0.2);
    }
    pop();
  }
  // body, head, antennae
  ink(o.cheap ? "pen" : "charcoal", dark, o.cheap ? 2 : 2.6);
  brush.spline([[0, -12, 1], [0, 4, 1.2], [0, 22, 0.6]], 0.5);
  flat(dark, 255);
  brush.circle(0, -14, 3.2, 0.1);
  ink("pen", dark, 0.7);
  brush.spline([[-1, -16], [-5, -26], [-9, -34]], 0.6);
  brush.spline([[1, -16], [5, -26], [9, -34]], 0.6);
  pop();
}

// Wing beat: 0..1 open fraction at a given frequency.
const flap = (t, hz, phase = 0) => 0.5 + 0.5 * Math.cos(TAU * hz * t + phase);

// =============================================================================
//  GEOMETRY (built once)
// =============================================================================
let FAR, FLOWER_HILL, MID, NEAR, FLOWER, MEADOW = [], GRASS = [], FLIGHT = [], CLOUDS = [], STARS = [];
let farY, fhY, midY, nearY;

function ridge(fn, x0 = -500, x1 = 1900, step = 30, bottom = 1200) {
  const p = [];
  for (let x = x0; x <= x1; x += step) p.push([x, fn(x)]);
  p.push([x1, bottom], [x0, bottom]);
  return p;
}

function buildWorld() {
  noiseSeed(7); randomSeed(7);
  farY  = (x) => 420 - 70 * noise(x * 0.0035 + 10);
  fhY   = (x) => 548 - 245 * Math.exp(-(((x - 1180) / 270) ** 2)) - 14 * noise(x * 0.012 + 3);
  midY  = (x) => 525 - 45 * noise(x * 0.003 + 40);
  nearY = (x) => 610 - 40 * noise(x * 0.005 + 70);
  FAR = ridge(farY);
  FLOWER_HILL = ridge(fhY, 500, 1900, 20);
  MID = ridge(midY);
  NEAR = ridge(nearY);
  FLOWER = { x: 1180, y: fhY(1180) - 26 };

  const palette = ["#f2b134", "#e8577d", "#f7f1e1", "#9a6fd6", "#ff8a4c", "#f5d04c", "#e94f4f"];
  const place = (n, x0, x1, yOf, below, depth, r0, r1) => {
    for (let i = 0; i < n; i++) {
      const x = random(x0, x1), top = yOf(x), y = top + random(6, depth);
      if (below && y > below(x) - 4) continue;
      MEADOW.push({ x, y, r: random(r0, r1) * (0.7 + (y - 300) / 600), c: random(palette), d: dist(x, y, FLOWER.x, FLOWER.y) });
    }
  };
  place(60, 900, 1500, fhY, midY, 60, 3, 5);
  place(110, -300, 1700, midY, nearY, 90, 3, 6);
  place(120, -300, 1700, nearY, null, 260, 4, 9);
  MEADOW.sort((a, b) => a.y - b.y);

  for (let x = -420; x < 1820; x += random(5, 11)) {
    const base = nearY(x) + random(20, 240);
    GRASS.push({ x, y: base, h: random(26, 70) * (0.6 + (base - 560) / 300), lean: random(-14, 14), ph: random(TAU), d: dist(x, base, FLOWER.x, FLOWER.y) });
  }
  GRASS.sort((a, b) => a.y - b.y);

  for (let i = 0; i < 18; i++) {
    FLIGHT.push({
      x: random(-100, 1500), y0: 0, t0: 70.2 + random(0, 3.5), kind: random(["monarch", "azure", "lemon", "coral", "monarch"]),
      s: random(0.18, 0.34), hz: random(3, 4.5), drift: random(-40, 60), ph: random(TAU), id: 40 + i,
    });
    const f = FLIGHT[i];
    f.y0 = Math.min(nearY(f.x) + random(10, 160), 760);
  }
  for (let i = 0; i < 11; i++) CLOUDS.push({ x: random(-300, 1700), y: random(120, 300), r: random(70, 160), k: random(1) });
}

// =============================================================================
//  SET 1 · THE COCOON  (0:00–0:14)
// =============================================================================
const COCOON = { x: 680, y: 238, len: 230, wid: 80 };
function cocoonPoly(open = 0) {
  const pts = [], N = 22;
  for (let i = 0; i <= N; i++) {
    const u = i / N, w = COCOON.wid * 0.5 * Math.sin(Math.PI * Math.pow(u, 0.75)) * (1 - 0.25 * u);
    pts.push([COCOON.x + w + open * u * 22, COCOON.y + u * COCOON.len]);
  }
  for (let i = N; i >= 0; i--) {
    const u = i / N, w = COCOON.wid * 0.5 * Math.sin(Math.PI * Math.pow(u, 0.75)) * (1 - 0.25 * u);
    pts.push([COCOON.x - w - open * u * 22, COCOON.y + u * COCOON.len]);
  }
  return pts;
}
const twigY = (x) => 222 + 0.012 * (x - 680) + 14 * Math.sin(x * 0.004);

function sceneCocoon(t) {
  const dawn = ss(0, 6, t);
  skyGradient([
    [0, lerpHex("#5f666c", "#8f979c", dawn)],
    [H * 0.55, lerpHex("#8a9094", "#b8bdbf", dawn)],
    [H, lerpHex("#5c6461", "#8e9693", dawn)],
  ]);

  const z = t < 7 ? mix(1.0, 1.18, easeIO(t / 7)) : mix(1.26, 1.06, easeIO((t - 7) / 7));
  const cy = t < 7 ? 352 : mix(440, 420, (t - 7) / 7);
  beginCam(680, cy, z);

  // out-of-focus foliage
  const bokeh = [[140, 200, 170, "#7f9488"], [1100, 520, 220, "#8a9a8f"], [300, 620, 190, "#6f7f78"], [1150, 150, 150, "#9aa5a5"], [880, 690, 130, "#7d8c86"]];
  bokeh.forEach(([x, y, r, c], i) => { randomSeed(500 + i); paint(tone(c, 0.15, 0.1), 130, 0.5, 0.3, 0.25); brush.circle(x, y, r, 0.6); });
  ink("charcoal", tone("#6b706f", 0), 1.6);
  randomSeed(520);
  brush.spline([[-100, 90], [300, 140], [560, 110]], 0.6);
  brush.spline([[900, 640], [1150, 600], [1400, 650]], 0.6);

  // twig
  const top = [], bot = [];
  for (let x = -120; x <= 1420; x += 40) { const y = twigY(x), th = mix(20, 9, (x + 120) / 1540); top.push([x, y - th / 2]); bot.unshift([x, y + th / 2]); }
  flat(tone("#3a302a", 0.2), 255); brush.polygon(top.concat(bot));
  randomSeed(530); paint(tone("#5a4a40", 0.2), 150, 0.02, 0.6, 0.6); brush.polygon(top.concat(bot));
  randomSeed(531); ink("charcoal", tone("#231d19", 0.2), 1.5); brush.spline(top, 0.4);
  randomSeed(533); flat(tone("#55684c", 0.12), 255);
  brush.polygon([[230, twigY(230)], [300, 150], [400, 118], [360, 175], [250, twigY(250) - 4]]);

  // the cocoon: trembling, cracking, then an empty shell
  const tremble = (bump(t, 1.8, 2.5) * 2.5 + bump(t, 2.9, 3.7) * 3.5 + bump(t, 3.9, 5.6) * 5) * Math.sin(t * TAU * 9);
  push();
  translate(COCOON.x, COCOON.y); rotate(tremble); translate(-COCOON.x, -COCOON.y);
  ink("HB", tone("#cfd2cf", 0), 0.8);
  brush.line(COCOON.x, twigY(COCOON.x), COCOON.x, COCOON.y + 4);
  const shell = t >= 7;
  randomSeed(540);
  if (!shell) { flat(tone("#7fa58f", 0.3), 255); brush.polygon(cocoonPoly(0)); randomSeed(541); paint(tone("#5f8a72", 0.3), 150, 0.03, 0.55, 0.9); }
  else paint(tone("#c9d6cc", 0.1), 140, 0.04, 0.4, 0.95);
  brush.polygon(cocoonPoly(shell ? 0.35 : 0));
  if (!shell) {
    flat(tone("#d4a640", 0.25), 255);
    for (let i = -2; i <= 2; i++) brush.circle(COCOON.x + i * 11, COCOON.y + 58 + Math.abs(i) * 3, 2.4, 0.1);
    ink("HB", tone("#6c8574", 0.2), 0.7);
    brush.spline([[COCOON.x - 24, COCOON.y + 70], [COCOON.x - 30, COCOON.y + 140], [COCOON.x - 14, COCOON.y + 205]], 0.6);
    // the crack: orange light breaks through
    const crack = ss(4.0, 4.6, t), gape = ss(5.2, 6.6, t);
    if (crack > 0) {
      const zig = [[0, 80], [-6, 104], [5, 126], [-4, 150], [6, 172], [-2, 196]];
      const n = Math.max(2, Math.round(zig.length * crack));
      ink("marker", color(255, 140, 40), 1 + gape * 3);
      brush.spline(zig.slice(0, n).map(([dx, dy]) => [COCOON.x + dx, COCOON.y + dy]), 0.1);
      if (gape > 0) {
        flat(color(238, 125, 31), 255);
        const L = zig.map(([dx, dy]) => [COCOON.x + dx - gape * 10 * Math.sin((dy - 80) / 116 * Math.PI), COCOON.y + dy]);
        const R = zig.map(([dx, dy]) => [COCOON.x + dx + gape * 10 * Math.sin((dy - 80) / 116 * Math.PI), COCOON.y + dy]).reverse();
        brush.polygon(L.concat(R));
      }
      light(COCOON.x, COCOON.y + 140, 90 + 60 * gape, "#ff9a3c", 0.35 * crack + 0.25 * gape);
    }
  } else {
    ink("HB", tone("#8e9c93", 0), 0.7);
    brush.spline([[COCOON.x - 6, COCOON.y + 80], [COCOON.x + 6, COCOON.y + 150], [COCOON.x - 2, COCOON.y + 200]], 0.3);
  }
  pop();

  // the newborn: wings pump, then open for the first time
  if (t >= 5.6) {
    const pump = easeOut(ss(7.2, 10.6, t)), unfold = ss(10.7, 12.6, t);
    const open = t < 10.7 ? 0.22 + 0.04 * Math.sin(t * 5) : mix(0.22, 1, unfold) * (t > 12.6 ? 0.78 + 0.22 * flap(t - 12.6, 0.55) : 1);
    const emerge = ss(5.6, 7.0, t);
    const sat = mix(0.85, 1, ss(10.7, 12.6, t));
    if (t < 7) {
      // a wing tip slides out of the crack
      push(); translate(COCOON.x + 4, COCOON.y + 150); rotate(-12 + 8 * emerge); scale(Math.max(0.05, emerge));
      randomSeed(550); paint(color(238, 125, 31), 225, 0.04, 0.4, 0.6);
      brush.polygon([[0, 0], [16, 22], [6, 46], [-4, 20]]);
      pop();
    } else {
      butterfly(COCOON.x, COCOON.y + COCOON.len + 34, { s: 2.05, heading: -90, open, wingScale: mix(0.34, 1, pump), sat, id: 3 });
      light(COCOON.x, COCOON.y + COCOON.len + 40, 260, "#ff9a3c", 0.18 * unfold + 0.06);
    }
  }
  endCam();

  rain(110, 0.9, 0.06, t, 900, tone("#d9dfe2", 0), 0.75);
}

// =============================================================================
//  SET 2 · THE VALLEY  (0:14–0:46 and 0:58–1:18)
// =============================================================================
const storm = (t) => ss(29.5, 33, t) * (1 - ss(57.5, 62.5, t));
const sun = (t) => ss(58.5, 63.5, t);
const waveR = (t) => (t < 68.1 ? -200 : mix(-60, 2300, Math.pow(clamp((t - 68.1) / 8.4), 1.35)));
const satAt = (d, t) => clamp(1 - ss(waveR(t) - 260, waveR(t), d) + sun(t) * 0.14);
const glowPulse = (t) => 0.5 + 0.5 * Math.sin(TAU * 0.5 * (t - 14) - Math.PI / 2);

function butterflyInValley(t) {
  const PERCH = [362, 470];
  if (t < 22.6) {
    return { x: PERCH[0], y: PERCH[1], heading: -58, open: 0.35 + 0.6 * glowPulse(t), s: 0.55 };
  }
  if (t < 30) {
    const u = easeIO(clamp((t - 22.6) / 7.4));
    const x = mix(PERCH[0], 860, u) + 10 * Math.sin(t * 2.1), y = mix(PERCH[1], 330, Math.pow(u, 0.7)) - 40 * Math.sin(Math.PI * u) + 9 * Math.sin(t * TAU * 1.1);
    const tt = t + 0.05, uu = easeIO(clamp((tt - 22.6) / 7.4));
    const x2 = mix(PERCH[0], 860, uu) + 10 * Math.sin(tt * 2.1), y2 = mix(PERCH[1], 330, Math.pow(uu, 0.7)) - 40 * Math.sin(Math.PI * uu) + 9 * Math.sin(tt * TAU * 1.1);
    const lift = ss(22.6, 23.2, t);
    return { x, y, heading: mix(-58, degrees(Math.atan2(y2 - y, x2 - x)), lift), open: mix(0.95, flap(t, 3.4), lift), s: 0.55 };
  }
  if (t < 46) {
    const keys = [
      [30, 860, 330], [32.5, 960, 312], [34, 935, 345], [35.6, 840, 300], [37.2, 770, 352], [38.5, 815, 325],
      [40, 735, 425], [42, 660, 520], [44, 615, 620], [45.8, 585, 720],
    ];
    const [x0, y0] = track(keys, t), [x1, y1] = track(keys, t + 0.05);
    const st = storm(t), j = st * (1 - ss(38.5, 39, t));
    const x = x0 + j * 22 * (noise(t * 3, 4) - 0.5), y = y0 + j * 30 * (noise(t * 3, 8) - 0.5);
    const fall = ss(38.5, 39.1, t);
    const heading = degrees(Math.atan2(y1 - y0, x1 - x0)) * (1 - fall) + fall * (90 + 520 * (t - 38.5));
    const open = fall > 0 ? 0.3 + 0.5 * Math.abs(Math.sin(t * 9)) : flap(t, 3.4 + 2 * st + 1.5 * noise(t * 2));
    return { x, y, heading, open, s: 0.55 };
  }
  // 0:58 — the ascent
  const keys = [
    [58, 610, 760], [59.6, 650, 660], [61, 780, 540], [62.6, 930, 455], [64.2, 1080, 372], [65.4, FLOWER.x - 22, FLOWER.y - 38], [66.1, FLOWER.x, FLOWER.y - 16],
  ];
  if (t < 66.1) {
    const [x, y] = track(keys, t), [x1, y1] = track(keys, t + 0.05);
    const land = ss(65.4, 66.1, t);
    return { x, y, heading: mix(degrees(Math.atan2(y1 - y, x1 - x)), -80, land), open: mix(flap(t, 3.6), 0.2, land), s: 0.5 };
  }
  // perched on the flower: fold once, then open and breathe
  const open = t < 67.2 ? mix(0.2, 0.12, ss(66.1, 66.6, t)) : mix(0.12, 1, ss(67.2, 68.4, t)) * (0.85 + 0.15 * flap(t, 0.35));
  return { x: FLOWER.x, y: FLOWER.y - 16, heading: -80 + 4 * Math.sin(t * 0.8), open, s: 0.5 };
}

function valleyCamera(t) {
  if (t < 22) return track([[14, 390, 440, 2.15], [16.2, 410, 438, 2.0], [19.6, 820, 400, 1.22], [22, 820, 396, 1.16]], t);
  if (t < 30) return track([[22, 820, 396, 1.16], [23, 760, 410, 1.14], [26.5, 640, 395, 1.12], [30, 830, 360, 1.32]], t);
  if (t < 46) return track([[30, 830, 360, 1.32], [34, 880, 340, 1.42], [38.5, 805, 345, 1.55], [42, 690, 480, 1.75], [46, 610, 640, 2.0]], t);
  if (t < 66) return track([[58, 640, 660, 1.75], [61, 790, 520, 1.45], [64, 1060, 400, 1.6], [66, FLOWER.x, FLOWER.y - 14, 2.35]], t);
  return track([[66, FLOWER.x, FLOWER.y - 14, 2.35], [68.6, FLOWER.x - 10, FLOWER.y - 6, 2.2], [76, 700, 405, 0.98], [78, 690, 400, 0.96]], t);
}

function sceneValley(t) {
  const st = storm(t), su = sun(t), R = waveR(t), skyBloom = clamp(1 - ss(R - 300, R, 1350));
  const grey = (a, b) => lerpHex(a, b, st);
  const sTop = lerpHex(lerpHex(grey("#8d949a", "#3f454d"), "#c4b9a5", su * 0.8), "#6fa3d2", skyBloom);
  const sMid = lerpHex(lerpHex(grey("#b4b9bc", "#5d636b"), "#e2d5bd", su * 0.8), "#f6d29c", skyBloom);
  const sLow = lerpHex(lerpHex(grey("#c8cbcb", "#737980"), "#efe3cc", su * 0.8), "#f4a77e", skyBloom);
  skyGradient([[0, sTop], [H * 0.45, sMid], [H, sLow]]);

  const [cx, cy, cz] = valleyCamera(t);
  beginCam(cx, cy, cz, st * (t < 46 ? 1 : 0.3));
  const hazeHex = sLow;

  // clouds
  const cloudAmt = 0.35 + 0.65 * st;
  CLOUDS.forEach((c, i) => {
    const drift = (t - 14) * (6 + 10 * c.k) - su * 420 * (i % 2 ? 1 : -1);
    const a = cloudAmt * (1 - su * 0.9) * (1 - skyBloom);
    if (a < 0.03) return;
    randomSeed(700 + i);
    paint(tone(st > 0.3 ? "#4a5058" : "#9aa1a6", 0, st * 0.3, 0.2 * (1 - st), hazeHex), 40 + 110 * a, 0.35, 0.25, 0.3);
    // fixed geometry, animated by transform: a fill re-grows its texture if its shape changes
    push(); translate(c.x + drift, c.y - 40 * su); scale(0.8 + 0.4 * st);
    brush.circle(0, 0, c.r, 0.5);
    brush.circle(c.r * 0.7, 20, c.r * 0.7, 0.5);
    pop();
  });
  if (skyBloom > 0.05) {
    // golden-hour cloud streaks
    randomSeed(760); paint(color(247, 168, 120), 70 * skyBloom, 0.4, 0.2, 0.2);
    brush.polygon([[-200, 210], [500, 180], [900, 205], [400, 230]]);
    randomSeed(761); paint(color(250, 200, 140), 60 * skyBloom, 0.4, 0.2, 0.2);
    brush.polygon([[700, 150], [1500, 130], [1600, 160], [1000, 172]]);
  }

  // lightning
  const flash = bump(t, 35.95, 36.15) + bump(t, 36.25, 36.45) * 0.8;
  if (flash > 0) {
    randomSeed(Math.floor(t * 10));
    const bolt = [[1010, 90]];
    for (let i = 1; i <= 7; i++) bolt.push([1010 + i * 10 + random(-22, 22), 90 + i * 46]);
    ink("charcoal", color(245, 247, 255), 2.2);
    brush.spline(bolt, 0);
    light(1050, 260, 300, "#dfe6ff", 0.5 * flash);
  }

  // hills (back to front); colour arrives with the wave
  const hill = (poly, hex, d, seed, darkK, hazeK) => {
    const c = tone(hex, satAt(d, t), st * darkK, hazeK * (1 - satAt(d, t) * 0.6), hazeHex);
    flat(c, 255); brush.polygon(poly);
    randomSeed(seed);
    paint(tone(hex, satAt(d, t), st * darkK + 0.12, hazeK * 0.5, hazeHex), 110, 0.05, 0.55, 0.6);
    brush.polygon(poly);
  };
  hill(FAR, "#86ab95", 650, 801, 0.35, 0.32);
  hill(FLOWER_HILL, "#6f9f55", 60, 802, 0.4, 0.14);
  meadow(t, (m) => m.y < midY(m.x) + 2);

  // the last flower
  flower(t, st);

  hill(MID, "#4a8550", 520, 803, 0.45, 0.06);
  meadow(t, (m) => m.y >= midY(m.x) + 2 && m.y < nearY(m.x));
  hill(NEAR, "#2c6338", 760, 804, 0.5, 0);
  meadow(t, (m) => m.y >= nearY(m.x));

  // the perch twig (foreground, left)
  if (t < 30) {
    flat(tone("#2f2622", 0.15, st * 0.3), 255);
    brush.polygon([[-320, 520], [0, 500], [200, 486], [372, 474], [374, 480], [200, 498], [0, 514], [-320, 540]]);
    randomSeed(821); ink("charcoal", tone("#211a15", 0.2), 1.3);
    brush.spline([[-320, 520], [0, 500], [200, 486], [374, 475]], 0.4);
  }

  // grass, swaying in the wind; grouped into colour buckets
  const wind = 6 + 26 * st;
  const buckets = new Map();
  for (const g of GRASS) {
    if (g.x < CAM.x - W / CAM.z * 0.6 - 60 || g.x > CAM.x + W / CAM.z * 0.6 + 60) continue;
    const k = Math.round(satAt(g.d, t) * 6) / 6;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(g);
  }
  for (const [k, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    ink("2B", tone("#1f4d27", k, st * 0.45), 1.5);
    for (const g of list) {
      const sway = wind * Math.sin(t * (1.6 + st * 3) + g.ph + g.x * 0.01) - st * 18;
      randomSeed(Math.floor(g.x * 13));
      brush.spline([[g.x, g.y, 1.2], [g.x + g.lean * 0.4 + sway * 0.4, g.y - g.h * 0.55, 0.9], [g.x + g.lean + sway, g.y - g.h, 0.3]], 0.6);
    }
  }

  // the hero
  if (!(t > 45.8 && t < 58)) {
    const b = butterflyInValley(t);
    butterfly(b.x, b.y, { ...b, sat: 1, id: 1 });
    if (t >= 66) light(b.x, b.y, 120, "#ffd27a", 0.22 * ss(66, 67, t) * (1 - ss(74, 78, t)));
  }

  // the heavy drop that knocks it down
  if (t > 37.9 && t < 38.9) {
    const b = butterflyInValley(38.5), u = (t - 37.9) / 0.6;
    randomSeed(880);
    paint(color(150, 170, 190), 150, 0.1, 0.1, 0.9);
    if (u < 1) brush.circle(b.x + 30 * (1 - u), b.y - 180 * (1 - u), 6, 0.1);
    else { ink("HB", color(200, 215, 230), 1); brush.arc(b.x, b.y, 14 + 30 * (u - 1), 200, 340); }
  }

  // and then: everything blooms and rises
  for (const f of FLIGHT) {
    if (t < f.t0) continue;
    const a = t - f.t0;
    const x = f.x + f.drift * a + 18 * Math.sin(a * 2 + f.ph), y = f.y0 - 64 * a - 10 * a * a;
    butterfly(x, y, { s: f.s, heading: -95 + f.drift * 0.25 + 12 * Math.sin(a * 3 + f.ph), open: flap(a, f.hz, f.ph), kind: f.kind, sat: 1, cheap: f.s < 0.26, id: f.id });
  }
  endCam();

  // weather in screen space
  if (st > 0.02) {
    windGusts(t, st);
    rain(Math.round(260 * st), 1, -0.38, t, 910, tone("#cfd6dc", 0), 1);
  } else if (t < 30) {
    rain(50, 0.7, 0.05, t, 905, tone("#d8dde0", 0), 0.6);
  }

  // light pass
  const g = glowPulse(t);
  const gA = t < 30 ? 0.22 + 0.33 * g : t < 46 ? 0.3 * (1 - st * 0.7) : 0.25 + 0.4 * ss(66, 67, t) * (1 - 0.6 * ss(72, 78, t));
  light(FLOWER.x, FLOWER.y, 70 + 40 * g * (t < 30 ? 1 : 0.3), "#ffcf5a", gA);
  if (su > 0) for (let i = 0; i < 5; i++) LIGHTS.push(["beam", 760 + i * 130, BAR - 60, 18 + i * 7, su * (1 - skyBloom * 0.7) * (0.2 + 0.08 * Math.sin(t * 0.9 + i * 1.7))]);
  if (flash > 0) LIGHTS.push(["flash", flash * 0.55]);
}

function flower(t, st) {
  const { x, y } = FLOWER;
  const sway = 3 * Math.sin(t * 1.3) - st * 8 * (0.5 + 0.5 * Math.sin(t * 5));
  ink("HB", tone("#3f6e34", 0.7, st * 0.3), 1.4);
  brush.spline([[x - 2, y + 34], [x - 1 + sway * 0.4, y + 16], [x + sway, y]], 0.5);
  randomSeed(840); paint(tone("#4e8a3c", 0.7, st * 0.3), 200, 0.03, 0.3, 0.6);
  brush.polygon([[x - 1, y + 22], [x - 14, y + 12], [x - 20, y + 16], [x - 10, y + 22]]);
  // petals — one goes missing after the storm (it went to find the butterfly)
  const gone = t > 45 ? 1 : 0;
  randomSeed(841); paint(color(242, 177, 52), 225, 0.04, 0.35, 0.7);
  for (let i = 0; i < 7; i++) {
    if (gone && i === 2) continue;
    const a = i * (360 / 7) + 8;
    brush.circle(x + sway + 9 * Math.cos(radians(a)), y + 9 * Math.sin(radians(a)) * 0.65, 6.4, 0.25);
  }
  flat(color(176, 79, 36), 255);
  brush.circle(x + sway, y, 4.2, 0.2);
}

// meadow flowers burst open as the colour wave passes
function meadow(t, filter) {
  const R = waveR(t);
  if (R < 0) return;
  const byColour = new Map();
  for (const m of MEADOW) {
    if (!filter(m)) continue;
    const k = backOut((R - m.d) / 140);
    if (k <= 0.01) continue;
    if (!byColour.has(m.c)) byColour.set(m.c, []);
    byColour.get(m.c).push([m, k]);
  }
  for (const [c, list] of byColour) {
    flat(color(c), 255);
    for (const [m, k] of list) {
      randomSeed(Math.floor(m.x * 7));
      brush.circle(m.x, m.y, m.r * k, 0.35);
    }
  }
  flat(color(120, 60, 30), 255);
  for (const [, list] of byColour) for (const [m, k] of list) if (m.r > 4.5) brush.circle(m.x, m.y, m.r * 0.3 * k, 0.1);
}

// ── Weather (screen space) ───────────────────────────────────────────────────
function rain(n, alpha, slant, t, seed, c, w) {
  if (n <= 0) return;
  randomSeed(seed);
  ink("2H", c, w);
  for (let i = 0; i < n; i++) {
    const x0 = random(-200, W + 300), speed = random(700, 1100), len = random(14, 34) * (1 + Math.abs(slant)), ph = random(1);
    const span = H + 200, y = ((ph * span + t * speed) % span) - 100;
    const x = x0 + (y + 100) * slant;
    if (random() > alpha) continue;
    brush.line(x, y, x + len * slant, y + len);
  }
}

function windGusts(t, st) {
  brush.field("gale");
  brush.refreshField(t * 0.6);
  randomSeed(950);
  ink("HB", tone("#dfe4e8", 0, 0, 0), 0.6);
  for (let i = 0; i < Math.round(9 * st); i++) {
    const speed = random(500, 900), y = random(BAR, H - BAR), ph = random(1);
    const x = W + 300 - ((ph * (W + 900) + t * speed) % (W + 900));
    brush.flowLine(x, y, random(120, 300), 180);
  }
  brush.noField();
}

// =============================================================================
//  SET 3 · THE GRASS  (0:46–0:58)
// =============================================================================
let BLADES = [], BACKBLADES = [];
function buildGrass() {
  randomSeed(31);
  for (let i = 0; i < 34; i++) BACKBLADES.push({ x: random(-60, W + 60), h: random(220, 520), lean: random(-80, 80), w: random(2, 4.5), ph: random(TAU) });
  for (let i = 0; i < 26; i++) {
    let x = random(-40, W + 40);
    if (Math.abs(x - 640) < 170) x += x < 640 ? -170 : 170;
    BLADES.push({ x, h: random(260, 560), lean: random(-120, 120), ph: random(TAU), w: random(3, 5.5) });
  }
}

function leaf(b, s) {
  // a curved, tapering blade of grass as a polygon
  const L = [], R = [], N = 8;
  for (let i = 0; i <= N; i++) {
    const u = i / N, x = b.x + (b.lean + s) * u * u, y = 745 - b.h * u, w = b.w * 2.6 * (1 - u) + 0.4;
    L.push([x - w, y]); R.unshift([x + w, y]);
  }
  return L.concat(R);
}

const PETAL_LAND = [800, 548];
function petalPath(t) {
  const u = clamp((t - 54) / 2.3), e = easeOut(u);
  const x = mix(1010, PETAL_LAND[0], e) + 42 * Math.sin(u * 7) * (1 - u);
  const y = mix(40, PETAL_LAND[1], u < 1 ? 1 - Math.pow(1 - u, 1.6) : 1);
  return [x, y, 40 * Math.sin(u * 7 + 1) * (1 - u) + 20];
}

function sceneGround(t) {
  const hope = ss(56.3, 57.3, t);
  skyGradient([[0, lerpHex("#6c7573", "#8a8f80", hope)], [H * 0.6, lerpHex("#56605c", "#6f7562", hope)], [H, "#3a423e"]]);
  const z = t < 54 ? mix(1.0, 1.1, easeIO((t - 46) / 8)) : 1.1;
  const cy = t < 57 ? 470 : mix(470, 360, easeIO(clamp(t - 57)));
  beginCam(640, cy, z);

  // soft background stems and bokeh
  BACKBLADES.forEach((b, i) => {
    randomSeed(600 + i);
    ink("marker", tone("#8a9a8a", 0.1 + 0.2 * hope), b.w);
    const s = 8 * Math.sin(t * 0.7 + b.ph);
    brush.spline([[b.x, 720, 1], [b.x + b.lean * 0.4 + s * 0.5, 720 - b.h * 0.6, 0.8], [b.x + b.lean + s, 720 - b.h, 0.2]], 0.6);
  });

  // ground
  randomSeed(650); paint(tone("#3e4a3a", 0.15), 240, 0.03, 0.55, 0.4);
  brush.polygon([[-100, 560], [200, 545], [500, 565], [800, 548], [1100, 566], [1400, 552], [1400, 900], [-100, 900]]);
  randomSeed(651); paint(tone("#596652", 0.12), 160, 0.1, 0.5, 0.2);
  brush.polygon([[-100, 600], [400, 590], [900, 605], [1400, 595], [1400, 900], [-100, 900]]);

  // the butterfly: drained, two failed attempts, then reborn by the petal
  const drain = mix(1, 0.18, ss(46.3, 52.5, t));
  const sat = mix(drain, 1, hope);
  const tries = bump(t, 48.0, 48.9) * 14 + bump(t, 50.6, 51.7) * 22;
  const trying = (t > 48 && t < 48.9) || (t > 50.6 && t < 51.7);
  let bx = 640, by = 515 - tries, heading = 200 + tries * 0.6, open = 0.96;
  if (trying) open = 0.96 - 0.75 * Math.abs(Math.sin(TAU * 4.5 * t));
  if (t > 56.6) {
    const r = easeIO(clamp((t - 56.6) / 1.4));
    heading = mix(200, 272, ss(56.6, 57.2, t));
    open = t < 57.0 ? mix(0.96, 1, ss(56.6, 57, t)) : flap(t, 4.2);
    bx = 640 + 90 * r; by = 515 - 560 * Math.pow(r, 1.5);
  }
  butterfly(bx, by, { s: 2.05, heading, open, sat, torn: true, id: 2 });
  if (t < 56.6) {
    flat(color(220, 232, 240), 140);
    [[600, 470, 5], [690, 540, 4], [575, 555, 3.5], [705, 455, 3]].forEach(([x, y, r]) => brush.circle(x, y - tries, r, 0.15));
  }

  // the petal from the last flower
  if (t > 54) {
    const [px, py, rot] = petalPath(t);
    push(); translate(px, py); rotate(rot);
    randomSeed(670); paint(color(242, 177, 52), 230, 0.04, 0.3, 0.7);
    brush.polygon([[0, -16], [9, -8], [10, 4], [3, 15], [-5, 13], [-9, 2], [-7, -9]]);
    ink("HB", color(196, 120, 30), 0.6); brush.spline([[0, -12], [1, 0], [0, 12]], 0.5);
    pop();
    const landed = ss(56.2, 56.5, t);
    light(px, py, 70 + 90 * landed + 20 * Math.sin(t * 4) * landed, "#ffc94a", 0.35 + 0.35 * landed - 0.4 * ss(57.4, 58, t));
    if (hope > 0) light(bx, by, 260, "#ff9a3c", 0.25 * hope * (1 - ss(57.5, 58, t)));
  }

  // foreground blades frame the shot
  flat(tone("#26352a", 0.1 + 0.3 * hope), 255);
  const leaves = BLADES.map((b) => leaf(b, 10 * Math.sin(t * 0.9 + b.ph)));
  leaves.forEach((l) => brush.polygon(l));
  ink("charcoal", tone("#121a14", 0.1 + 0.2 * hope), 0.6);
  leaves.forEach((l, i) => { randomSeed(680 + i); brush.spline(l.slice(0, 9), 0.5); });
  endCam();

  // the rain softens to nothing
  const rn = 1 - ss(46, 56.5, t);
  rain(Math.round(140 * rn), 1, -0.08, t, 920, tone("#d4dade", 0), 0.8);
  // splashes
  randomSeed(930);
  ink("HB", tone("#c9d1d5", 0), 0.7);
  for (let i = 0; i < Math.round(14 * rn); i++) {
    const x = random(0, W), period = random(0.5, 1.1), ph = random(period), a = ((t + ph) % period) / period;
    if (a < 0.4) brush.arc(x, random(560, 640), 4 + a * 30, 200, 340);
  }
}

// =============================================================================
//  SET 4 · TITLE  (1:18–1:24)
// =============================================================================
function sceneTitle(t) {
  skyGradient([[0, "#f7f0e2"], [H, "#efe4d0"]]);
  beginCam(W / 2, H / 2, 1);
  const washes = [[430, 330, 230, "#f2b134", 78.1], [860, 400, 250, "#ec7a8c", 78.5], [650, 470, 150, "#86b77a", 78.9], [960, 250, 120, "#7fb0dd", 79.2]];
  washes.forEach(([x, y, r, c, t0], i) => {
    const k = easeOut((t - t0) / 1.8);
    if (k <= 0) return;
    randomSeed(990 + i); paint(color(c), 55, 0.45, 0.45, 0.5);
    push(); translate(x, y); scale(Math.max(0.02, k)); brush.circle(0, 0, r, 0.55); pop();
  });
  const u = clamp((t - 78.4) / 5.2);
  const bx = mix(-80, 1360, u), by = 420 - 160 * u + 40 * Math.sin(u * 9);
  butterfly(bx, by, { s: 0.62, heading: -15 + 20 * Math.cos(u * 9), open: flap(t, 3.2), id: 9 });
  endCam();
  LIGHTS.push(["title", ss(79.6, 80.8, t)]);
}

// =============================================================================
//  GRADE: lights, flashes, fades, vignette, grain, letterbox
// =============================================================================
function grade(t) {
  brush.load();          // flush pending brush marks before the native lens pass
  push();
  noStroke();
  blendMode(ADD);
  for (const L of LIGHTS) {
    if (L[0] === "beam") {
      const [, x, y, ang, a] = L;
      push(); translate(x, y); rotate(ang); tint(255, 222, 170, 255 * a); image(beamG, -70, 0, 140, 900); pop();
    } else if (typeof L[0] === "number") {
      const [x, y, r, hex, a] = L, [cr, cg, cb] = rgb(hex);
      tint(cr, cg, cb, 255 * clamp(a));
      image(glowG, x - r, y - r, r * 2, r * 2);
    }
  }
  blendMode(BLEND);
  noTint();
  for (const L of LIGHTS) {
    if (L[0] === "flash") { fill(235, 240, 255, 255 * L[1]); rect(0, 0, W, H); }
    if (L[0] === "title" && L[1] > 0) { tint(255, 255 * L[1]); image(titleG, 0, 0, W, H); noTint(); }
  }
  image(vignetteG, 0, 0, W, H);
  tint(255, 34);
  image(grainG, -((T * 997) % 200), -((T * 613) % 200), W + 200, H + 200);
  noTint();

  // fades and cuts
  let black = 1 - ss(0, 1.6, t);
  black = Math.max(black, ss(82.4, 84, t));
  let white = ss(76.8, 78, t) * (1 - ss(78, 78.9, t));
  if (white > 0) { fill(250, 245, 236, 255 * white); rect(0, 0, W, H); }
  if (black > 0) { fill(0, 255 * black); rect(0, 0, W, H); }

  fill(0);
  rect(0, 0, W, BAR); rect(0, H - BAR, W, BAR);
  pop();
}

// =============================================================================
//  p5 lifecycle
// =============================================================================
function makeTextures() {
  glowG = createGraphics(256, 256);
  const gc = glowG.drawingContext, rg = gc.createRadialGradient(128, 128, 0, 128, 128, 128);
  rg.addColorStop(0, "rgba(255,255,255,0.9)"); rg.addColorStop(0.25, "rgba(255,255,255,0.45)"); rg.addColorStop(1, "rgba(255,255,255,0)");
  gc.fillStyle = rg; gc.fillRect(0, 0, 256, 256);

  beamG = createGraphics(64, 512);
  const bc = beamG.drawingContext, lg = bc.createLinearGradient(0, 0, 64, 0);
  lg.addColorStop(0, "rgba(255,255,255,0)"); lg.addColorStop(0.5, "rgba(255,255,255,0.8)"); lg.addColorStop(1, "rgba(255,255,255,0)");
  bc.fillStyle = lg; bc.fillRect(0, 0, 64, 512);
  const fade = bc.createLinearGradient(0, 0, 0, 512);
  fade.addColorStop(0, "rgba(0,0,0,0)"); fade.addColorStop(1, "rgba(0,0,0,1)");
  bc.globalCompositeOperation = "destination-out"; bc.fillStyle = fade; bc.fillRect(0, 0, 64, 512);

  vignetteG = createGraphics(W / 2, H / 2);
  const vc = vignetteG.drawingContext, vg = vc.createRadialGradient(W / 4, H / 4, H * 0.18, W / 4, H / 4, W * 0.36);
  vg.addColorStop(0, "rgba(10,8,6,0)"); vg.addColorStop(1, "rgba(10,8,6,0.55)");
  vc.fillStyle = vg; vc.fillRect(0, 0, W / 2, H / 2);

  grainG = createGraphics(W + 200, H + 200);
  grainG.pixelDensity(1);
  grainG.loadPixels();
  randomSeed(3);
  for (let i = 0; i < grainG.pixels.length; i += 4) {
    const v = random() < 0.5 ? 0 : 255, a = random(0, 90);
    grainG.pixels[i] = grainG.pixels[i + 1] = grainG.pixels[i + 2] = v; grainG.pixels[i + 3] = a;
  }
  grainG.updatePixels();

  titleG = createGraphics(W, H);
  titleG.pixelDensity(2);
  const tc = titleG.drawingContext;
  tc.textAlign = "center"; tc.textBaseline = "middle";
  tc.fillStyle = "#2b2220";
  tc.font = "300 132px 'Cormorant Garamond', Georgia, serif";
  tc.letterSpacing = "26px";
  tc.fillText("BLOOM", W / 2 + 13, H / 2 - 10);
  tc.font = "italic 300 26px 'Cormorant Garamond', Georgia, serif";
  tc.letterSpacing = "3px";
  tc.fillStyle = "#5a4a44";
  tc.fillText("a small life carries the colour home", W / 2, H / 2 + 78);
}

async function setup() {
  const c = createCanvas(W, H, WEBGL);
  pixelDensity(1);
  angleMode(DEGREES);
  brush.scaleBrushes(1.6);
  brush.addField("gale", (t, field) => {
    for (let i = 0; i < field.length; i++)
      for (let j = 0; j < field[0].length; j++)
        field[i][j] = 14 * Math.sin(i * 0.25 + t * 2) + 10 * Math.cos(j * 0.3 - t * 1.5);
    return field;
  });
  if (document.fonts) { try { await document.fonts.load("300 132px 'Cormorant Garamond'"); await document.fonts.load("italic 300 26px 'Cormorant Garamond'"); } catch (e) {} }
  makeTextures();
  buildWorld();
  buildGrass();
  frameRate(FPS);
  clock0 = millis();
  if (RECORD) {
    noLoop();
    T = 0; await redraw();
    window.renderAt = async (seconds) => { T = seconds; await redraw(); return c.elt.toDataURL("image/png"); };
    window.filmReady = true;
  }
  c.elt.addEventListener("click", () => {
    if (pausedAt === null) pausedAt = T; else { clock0 = millis() - (pausedAt - START) * 1000; pausedAt = null; }
  });
}

function draw() {
  if (!RECORD) T = pausedAt !== null ? pausedAt : (START + (millis() - clock0) / 1000) % DURATION;
  LIGHTS = [];
  translate(-W / 2, -H / 2);
  const t = T;
  if (t < 14) sceneCocoon(t);
  else if (t < 46) sceneValley(t);
  else if (t < 58) sceneGround(t);
  else if (t < 78) sceneValley(t);
  else sceneTitle(t);
  grade(t);
}
