// build.mjs — generates index.html: a real SPH fluid sim that runs entirely in CSS.
//
// the whole trick: registered custom props (@property, syntax "<number>") inherit
// as *computed values*, not token soup. so a chain of nested divs can each compute
// one physics timestep from the parent's state without the expressions exploding.
// nesting depth = time axis. every div is one tick of the universe.
//
// this file also contains a plain-js mirror of the exact same update equations.
// it does NOT feed results into the css — the browser integrates everything from
// the initial conditions alone. the mirror exists so i can tune constants in the
// terminal and check the cascade's numbers against a known-good sim.
//
// run: node build.mjs

import { writeFileSync } from 'node:fs';

// ---------------------------------------------------------------- knobs

const P = 24;            // particles (4 x 6 dam column). cost is O(P^2) per level
const FRAMES = 120;      // displayed frames
const SUB = 2;           // physics substeps per displayed frame
const DT = 1 / 110;      // seconds per physics step
const FDUR = 0.045;      // seconds per displayed frame (~22fps playback)

const H = 8.6;           // smoothing radius
const M = 1;             // particle mass
const RHO0 = 0.048;      // rest density (see diagnostics — keep just under interior density)
const K = 70000;         // pressure stiffness (equation of state: P = K * max(rho - rho0, 0))
const MU = 3.0;          // dynamic viscosity
const G = 320;           // gravity, y-down because screen coords
const BOUNCE = 0.35;     // wall restitution... well, (1 - damping). v *= -(this) on hit
// tank is narrower than the canvas on purpose: the pool can only stay ~2 deep
// if the particles don't fit on the floor in a single layer
const WALL = [14, 86];
const REPS = 0.03;       // min distance guard so nothing divides by ~zero

// 2d kernel constants (mueller sca03, 2d variants)
const H2 = H * H;
const CP = (4 / (Math.PI * H ** 8)) * M;          // poly6, mass folded in
const SELF = CP * H ** 6;                          // density contribution of yourself
const SPK = (30 / (Math.PI * H ** 5)) * M;         // spiky gradient, mass folded in
const CV = (40 / (Math.PI * H ** 5)) * M * MU;     // visc laplacian, mass+mu folded in

// dam column, but airborne: dropped from height so it splashes on impact.
// a splash reads as "fluid" way faster than a slumping block does
const SPACING = 4.2;
const init = [];
for (let r = 0; r < 6; r++)
  for (let c = 0; c < 4; c++)
    init.push({
      x: 16.5 + c * SPACING + (r % 2) * 0.4, // tiny stagger so columns don't fall in lockstep
      y: 58 - r * SPACING,
      u: 0, v: 0,
    });
if (init.length !== P) throw new Error('particle count mismatch');

// ---------------------------------------------------------------- reference sim
// mirror of the css math, formula for formula. if you change one, change both.

function step(s) {
  const n = s.map(p => ({ ...p }));
  const dn = [], q = [];
  for (let i = 0; i < P; i++) {
    let d = SELF;
    for (let j = 0; j < P; j++) {
      if (j === i) continue;
      const r2 = (s[i].x - s[j].x) ** 2 + (s[i].y - s[j].y) ** 2;
      d += CP * Math.max(0, H2 - r2) ** 3;
    }
    dn.push(d);
    q.push((K * Math.max(0, d - RHO0)) / (d * d));
  }
  for (let i = 0; i < P; i++) {
    let ax = 0, ay = 0, vx = 0, vy = 0;
    for (let j = 0; j < P; j++) {
      if (j === i) continue;
      const dx = s[i].x - s[j].x, dy = s[i].y - s[j].y;
      const rr = Math.max(REPS, Math.sqrt(dx * dx + dy * dy));
      const w = Math.max(0, H - rr);
      const pc = SPK * (q[i] + q[j]) * w * w / rr;   // pressure, pushes i away from j
      ax += pc * dx;
      ay += pc * dy;
      vx += CV * (s[j].u - s[i].u) / dn[j] * w;      // viscosity, drags toward neighbors
      vy += CV * (s[j].v - s[i].v) / dn[j] * w;
    }
    const uh = s[i].u + DT * (ax + vx / dn[i]);
    const vh = s[i].v + DT * (ay + vy / dn[i] + G);
    const xt = s[i].x + DT * uh;
    const yt = s[i].y + DT * vh;
    const xc = Math.min(Math.max(xt, WALL[0]), WALL[1]);
    const yc = Math.min(Math.max(yt, WALL[0]), WALL[1]);
    // branchless wall bounce, same shape the css uses: sign(abs(pen)) is 0 or 1
    n[i].u = uh * (1 - (1 + BOUNCE) * Math.sign(Math.abs(xt - xc)));
    n[i].v = vh * (1 - (1 + BOUNCE) * Math.sign(Math.abs(yt - yc)));
    n[i].x = xc;
    n[i].y = yc;
  }
  return n;
}

const LEVELS = FRAMES * SUB;
const states = [init];
for (let t = 0; t < LEVELS; t++) states.push(step(states[t]));

// ---------------------------------------------------------------- diagnostics

function ascii(s, label) {
  const W = 46, Hh = 20;
  const g = Array.from({ length: Hh }, () => Array(W).fill(' '));
  for (const p of s) {
    const cx = Math.min(W - 1, Math.max(0, Math.round((p.x / 100) * (W - 1))));
    const cy = Math.min(Hh - 1, Math.max(0, Math.round((p.y / 100) * (Hh - 1))));
    g[cy][cx] = g[cy][cx] === ' ' ? 'o' : '8';
  }
  console.log(label + '\n' + g.map(r => '|' + r.join('') + '|').join('\n'));
}

{
  let vmax = 0, dmin = 1e9, dmax = 0;
  for (const s of states) for (const p of s) vmax = Math.max(vmax, Math.hypot(p.u, p.v));
  const d0 = states[0].map((_, i) => {
    let d = SELF;
    for (let j = 0; j < P; j++) {
      if (j === i) continue;
      const r2 = (states[0][i].x - states[0][j].x) ** 2 + (states[0][i].y - states[0][j].y) ** 2;
      d += CP * Math.max(0, H2 - r2) ** 3;
    }
    return d;
  });
  for (const d of d0) { dmin = Math.min(dmin, d); dmax = Math.max(dmax, d); }
  console.log(`levels=${LEVELS}  vmax=${vmax.toFixed(1)}  rho0 set=${RHO0}  initial rho range=[${dmin.toFixed(4)}, ${dmax.toFixed(4)}]`);
  for (const f of [0, 30, 60, 120, 180, 239]) ascii(states[Math.min(f, LEVELS)], `--- level ${f}`);
}

// probe table for browser-side verification (compare against getComputedStyle)
const PROBES = [[1, 0], [10, 7], [60, 13], [120, 19], [LEVELS, 4]];
console.log('\nprobe table (level, particle, x, y):');
for (const [lv, i] of PROBES)
  console.log(`  L${lv} p${i}  x=${states[lv][i].x.toFixed(4)}  y=${states[lv][i].y.toFixed(4)}`);

// ---------------------------------------------------------------- css emit

const fmt = x => {
  const s = Number(x.toPrecision(8)).toString();
  return s.includes('e') ? x.toFixed(12) : s; // css is fine with e-notation but let's be boring
};

const props = [];
const reg = (name, inherits) =>
  props.push(`@property ${name}{syntax:"<number>";inherits:${inherits};initial-value:0}`);

// state, two name sets so levels never self-reference (that'd be a cycle)
for (const set of ['a', 'b'])
  for (let i = 0; i < P; i++)
    for (const f of ['x', 'y', 'u', 'v']) reg(`--${f}${set}${i}`, true);
// scratch, recomputed fresh at every level. inherits:false so a bad value
// falls back to 0 instead of silently reading the parent's stale number
for (let i = 0; i < P; i++)
  for (const f of ['dn', 'q', 'uh', 'vh', 'xt', 'yt']) reg(`--${f}${i}`, false);
for (let i = 0; i < P; i++)
  for (let j = i + 1; j < P; j++)
    for (const f of ['dx', 'dy', 'r2', 'rr']) reg(`--${f}${i}-${j}`, false);

// one physics tick, reading state set R and writing state set W.
// identical for every level of the same parity, so the whole sim is two rule blocks.
function tick(R, W) {
  const d = [];
  for (let i = 0; i < P; i++)
    for (let j = i + 1; j < P; j++) {
      d.push(`--dx${i}-${j}:calc(var(--x${R}${i}) - var(--x${R}${j}))`);
      d.push(`--dy${i}-${j}:calc(var(--y${R}${i}) - var(--y${R}${j}))`);
      d.push(`--r2${i}-${j}:calc(var(--dx${i}-${j})*var(--dx${i}-${j}) + var(--dy${i}-${j})*var(--dy${i}-${j}))`);
      d.push(`--rr${i}-${j}:max(${REPS},sqrt(var(--r2${i}-${j})))`);
    }
  const pair = (i, j) => (i < j ? `${i}-${j}` : `${j}-${i}`);
  const sgn = (i, j) => (i < j ? '' : '-1*');
  for (let i = 0; i < P; i++) {
    const terms = [];
    for (let j = 0; j < P; j++)
      if (j !== i) terms.push(`pow(max(0,${fmt(H2)} - var(--r2${pair(i, j)})),3)`);
    d.push(`--dn${i}:calc(${fmt(SELF)} + ${fmt(CP)}*(${terms.join(' + ')}))`);
    d.push(`--q${i}:calc(${fmt(K)}*max(0,var(--dn${i}) - ${fmt(RHO0)})/(var(--dn${i})*var(--dn${i})))`);
  }
  for (let i = 0; i < P; i++) {
    const px = [], py = [], vx = [], vy = [];
    for (let j = 0; j < P; j++) {
      if (j === i) continue;
      const pr = pair(i, j), s = sgn(i, j);
      const wsp = `pow(max(0,${fmt(H)} - var(--rr${pr})),2)`;
      px.push(`(var(--q${i}) + var(--q${j}))*${wsp}/var(--rr${pr})*${s}var(--dx${pr})`);
      py.push(`(var(--q${i}) + var(--q${j}))*${wsp}/var(--rr${pr})*${s}var(--dy${pr})`);
      vx.push(`(var(--u${R}${j}) - var(--u${R}${i}))/var(--dn${j})*max(0,${fmt(H)} - var(--rr${pr}))`);
      vy.push(`(var(--v${R}${j}) - var(--v${R}${i}))/var(--dn${j})*max(0,${fmt(H)} - var(--rr${pr}))`);
    }
    d.push(`--uh${i}:calc(var(--u${R}${i}) + ${fmt(DT)}*(${fmt(SPK)}*(${px.join(' + ')}) + ${fmt(CV)}*(${vx.join(' + ')})/var(--dn${i})))`);
    d.push(`--vh${i}:calc(var(--v${R}${i}) + ${fmt(DT)}*(${fmt(SPK)}*(${py.join(' + ')}) + ${fmt(CV)}*(${vy.join(' + ')})/var(--dn${i}) + ${fmt(G)}))`);
    d.push(`--xt${i}:calc(var(--x${R}${i}) + ${fmt(DT)}*var(--uh${i}))`);
    d.push(`--yt${i}:calc(var(--y${R}${i}) + ${fmt(DT)}*var(--vh${i}))`);
    d.push(`--x${W}${i}:clamp(${WALL[0]},var(--xt${i}),${WALL[1]})`);
    d.push(`--y${W}${i}:clamp(${WALL[0]},var(--yt${i}),${WALL[1]})`);
    d.push(`--u${W}${i}:calc(var(--uh${i})*(1 - ${fmt(1 + BOUNCE)}*sign(abs(var(--xt${i}) - var(--x${W}${i})))))`);
    d.push(`--v${W}${i}:calc(var(--vh${i})*(1 - ${fmt(1 + BOUNCE)}*sign(abs(var(--yt${i}) - var(--y${W}${i})))))`);
  }
  return d.join(';');
}

// dots read whichever set their level just wrote
const dotRules = [];
for (let i = 0; i < P; i++) {
  dotRules.push(`.ea>.d${i}{left:calc(var(--xa${i})*1%);top:calc(var(--ya${i})*1%)}`);
  dotRules.push(`.ob>.d${i}{left:calc(var(--xb${i})*1%);top:calc(var(--yb${i})*1%)}`);
}

const NF = FRAMES + 1;   // displayed frames incl. frame 0 on the root level
const GATE = 100 / NF;

// two playback modes over the same physics:
//   auto  — visibility keyframes, one per level, offset by --k. plays itself.
//   scrub — scroll-driven animations. scroll position IS the time axis,
//           each level is visible inside its own animation-range slice.
function makePage(scrub) {
  const playback = scrub
    ? `.fr{visibility:hidden;animation-name:show;animation-timing-function:linear;animation-timeline:scroll(root);animation-range:calc(var(--k)*${fmt(GATE)}%) calc((var(--k) + 1)*${fmt(GATE)}%)}
@keyframes show{from,to{visibility:visible}}`
    : `.fr{visibility:hidden;animation:gate ${fmt(NF * FDUR)}s linear infinite;animation-delay:calc(var(--k)*${fmt(FDUR)}s)}
@keyframes gate{0%,${fmt(GATE - 0.0001)}%{visibility:visible}${fmt(GATE)}%,100%{visibility:hidden}}
#pp:checked~.wrap .fr{animation-play-state:paused}
@media (prefers-reduced-motion:reduce){.fr{animation-play-state:paused}}`;

  const layout = scrub
    ? `body{height:1000vh;background:#06070d;font:14px/1.4 ui-monospace,monospace;color:#8b93b8}
.wrap{position:fixed;top:50%;left:50%;translate:-50% -50%;width:min(88vmin,640px);aspect-ratio:1}`
    : `html,body{height:100%}
body{display:grid;place-items:center;background:#06070d;font:14px/1.4 ui-monospace,monospace;color:#8b93b8;overflow:hidden}
.wrap{position:relative;width:min(88vmin,640px);aspect-ratio:1}`;

  const css = `
${props.join('\n')}
@property --k{syntax:"<number>";inherits:false;initial-value:0}
*{margin:0;padding:0;box-sizing:border-box}
${layout}
.stage{position:absolute;inset:0;border-radius:14px;overflow:hidden;background:#000;outline:1px solid #1c2340}
.goo{position:absolute;inset:0;background:#000;filter:blur(7px) contrast(19)}
.tint{position:absolute;inset:0;background:linear-gradient(160deg,#7de8ff,#2f6bff 55%,#1637b8);mix-blend-mode:multiply}
.shine{position:absolute;inset:0;background:radial-gradient(120% 90% at 30% 0%,rgba(255,255,255,.14),transparent 60%)}
.tank{position:absolute;left:${WALL[0] - 5.6}%;right:${100 - WALL[1] - 5.6}%;top:16%;bottom:${100 - WALL[1] - 5.5}%;border:1px solid rgba(160,190,255,.22);border-top:0;border-radius:0 0 10px 10px;box-shadow:inset 0 -14px 30px rgba(90,140,255,.08)}
.lv{position:absolute;inset:0}
${playback}
.d{position:absolute;width:8.5%;aspect-ratio:1;border-radius:50%;background:#fff;translate:-50% -50%}
.ea{${tick('b', 'a')}}
.ob{${tick('a', 'b')}}
${dotRules.join('\n')}
.hud{position:absolute;left:0;right:0;top:calc(100% + 12px);display:flex;justify-content:space-between;align-items:center;gap:8px}
.hud b{color:#c9d2f8;font-weight:600}
#pp{position:absolute;opacity:0;pointer-events:none}
.btn{cursor:pointer;border:1px solid #2a3358;border-radius:8px;padding:5px 12px;user-select:none;color:inherit;text-decoration:none}
.btn:hover{border-color:#48549a}
label.btn::after{content:"pause"}
#pp:checked~.wrap label.btn::after{content:"play"}
`.replace(/\n\s*/g, '\n');

  const dots = Array.from({ length: P }, (_, i) => `<i class="d d${i}"></i>`).join('');
  const initStyle = init
    .map((p, i) => `--xb${i}:${fmt(p.x)};--yb${i}:${fmt(p.y)};--ub${i}:0;--vb${i}:0`)
    .join(';');

  let open = '', close = '';
  let k = 1; // frame counter; root shows frame 0
  for (let t = 1; t <= LEVELS; t++) {
    const cls = t % 2 ? 'ea' : 'ob';
    const isFrame = t % SUB === 0;
    open += `<div class="lv ${cls}${isFrame ? ' fr' : ''}"${isFrame ? ` style="--k:${k++}"` : ''}>${isFrame ? dots : ''}`;
    close += '</div>';
  }

  const hud = scrub
    ? `<span><b>pure css fluid sim</b> — sph, ${P} particles x ${NF} frames, scroll = time</span><a class="btn" href="index.html">autoplay</a>`
    : `<span><b>pure css fluid sim</b> — sph, ${P} particles x ${NF} frames, 0 js</span><span style="display:flex;gap:8px"><a class="btn" href="scrub.html">scrub</a><label class="btn" for="pp"></label></span>`;

  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="the first real SPH fluid simulation in pure css — no javascript, no canvas, no webgl. the style engine integrates ~240 timesteps of weakly compressible navier–stokes down a chain of nested divs.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%8C%8A%3C/text%3E%3C/svg%3E">
<title>pure css fluid sim${scrub ? ' — scrub' : ''}</title>
<style>${css}</style>
${scrub ? '' : '<input type="checkbox" id="pp">\n'}<div class="wrap">
<div class="stage">
<div class="goo">
<div class="lv fr ob" style="--k:0;${initStyle}">${dots}${open}${close}</div>
</div>
<div class="tint"></div><div class="shine"></div><div class="tank"></div>
</div>
<div class="hud">${hud}</div>
</div>
`;
}

for (const [file, scrub] of [['index.html', false], ['scrub.html', true]]) {
  const html = makePage(scrub);
  writeFileSync(file, html);
  console.log(`wrote ${file}  total=${(html.length / 1024).toFixed(0)}kb`);
}
