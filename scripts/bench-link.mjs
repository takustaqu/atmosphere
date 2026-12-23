// How long a sky takes to appear on a cold shader cache, working tree against a Git revision.
// node scripts/bench-link.mjs --baseline main --scenes summer,thunderstorm --repeats 3
// node scripts/bench-link.mjs --baseline none            (the working tree alone)
// node scripts/bench-link.mjs --baseline none --profile build/link/profile --repeats 3
//                                (one profile kept between runs: a first visit, then later ones)
//
// What it costs is the driver's compile, so every measurement is a browser of
// its own on a fresh profile (nothing cached on disk or in memory), one at a
// time (links side by side slow each other), and nothing is asked of the
// context beyond what the renderer asks itself (a watcher's queries are
// answered by the same thread that compiles).
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const { values } = parseArgs({ options: {
  baseline: { type: 'string', default: 'main' },
  out: { type: 'string', default: 'build/link' },
  scenes: { type: 'string' },
  repeats: { type: 'string', default: '2' },
  width: { type: 'string', default: '1280' },
  height: { type: 'string', default: '720' },
  timeout: { type: 'string', default: '240' },
  angle: { type: 'string', default: process.platform === 'win32' ? 'd3d11' : 'metal' },
  profile: { type: 'string' },
} });
const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = values.baseline === 'none' ? null : git('rev-parse', '--verify', `${values.baseline}^{commit}`);
const repeats = Number(values.repeats), width = Number(values.width), height = Number(values.height);
const timeoutMs = Number(values.timeout) * 1000;
const out = resolve(root, values.out);
await mkdir(out, { recursive: true });

async function bundle(baseline) {
  const result = await build({
    entryPoints: [resolve(root, 'src/index.ts')], bundle: true, write: false,
    format: 'iife', globalName: 'A', target: 'es2022',
    plugins: baseline ? [{ name: 'git-baseline', setup(b) {
      b.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
        contents: git('show', `${revision}:${relative(root, path).replaceAll('\\', '/')}`), loader: 'ts',
        resolveDir: resolve(path, '..'),
      }));
    } }] : [],
  });
  return result.outputFiles[0].text;
}
const sides = revision
  ? [{ name: 'before', code: await bundle(true) }, { name: 'after', code: await bundle(false) }]
  : [{ name: 'after', code: await bundle(false) }];

const scenes = [
  ...['clear', 'fair', 'summer', 'overcast', 'fog', 'rain', 'thunderstorm', 'snow', 'typhoon', 'dappled']
    .map(weather => ({ name: weather, conditions: { time: 14, weather } })),
  { name: 'night', conditions: { time: 23, weather: 'clear', celestial: 'dark-sky' } },
  { name: 'aurora', conditions: { time: 23, weather: 'clear', celestial: 'aurora' } },
  { name: 'sunset', conditions: { time: 18.2, weather: 'fair' }, camera: { yaw: 4.7, pitch: 0.15, fov: 1.1 } },
  { name: 'sea', conditions: { time: 14, weather: 'fair', ground: 'sea' }, camera: { pitch: 0, fov: 1 } },
  { name: 'tower-near', conditions: { time: 14, weather: { cloudCover: 0.3, convection: 0.9, features: { distance: 0.2 } } } },
  { name: 'tower-crossfade', conditions: { time: 14, weather: { cloudCover: 0.3, convection: 0.9, features: { distance: 0.47 } } } },
  { name: 'split', conditions: { time: 14, weather: 'summer' }, options: { cloudScale: 0.5 } },
  { name: 'rays', conditions: { time: 16, weather: 'fair' }, options: { cloudScale: 0.75, rays: 1 }, camera: { yaw: 4.3, pitch: 0.3 } },
  { name: 'cache', conditions: { time: 14, weather: 'summer' }, options: { skyCache: true } },
  { name: 'fair-sync', conditions: { time: 14, weather: 'fair' }, options: { compile: 'sync' } },
  { name: 'fair-split', conditions: { time: 14, weather: 'fair' }, options: { cloudScale: 0.5 } },
  { name: 'fair-cache', conditions: { time: 14, weather: 'fair' }, options: { skyCache: true } },
  { name: 'fair-cache-still', conditions: { time: 14, weather: 'fair' }, options: { skyCache: { motion: false } } },
  { name: 'shared', conditions: { time: 14, weather: 'summer' }, options: { variants: 'shared' } },
  { name: 'shared-snow', conditions: { time: 14, weather: 'snow' }, options: { variants: 'shared' } },
  { name: 'shared-clear', conditions: { time: 14, weather: 'clear' }, options: { variants: 'shared' } },
  { name: 'single', conditions: { time: 14, weather: 'summer' }, options: { variants: false } },
];
const chosen = values.scenes ? scenes.filter(s => values.scenes.split(',').includes(s.name)) : scenes;
if (!chosen.length) throw new Error('No scenes selected');

async function measure(code, scene, profile) {
  const args = [`--use-angle=${values.angle}`, '--ignore-gpu-blocklist', '--enable-webgl'];
  // (a profile of its own for each measurement, unless one is kept to see what a later visit costs)
  const browser = profile
    ? await chromium.launchPersistentContext(profile, { channel: 'chrome', args, viewport: { width: 1280, height: 800 } })
    : await chromium.launch({ channel: 'chrome', args });
  try {
    const page = profile ? browser.pages()[0] ?? await browser.newPage() : await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setContent('<!doctype html><body style="margin:0;background:#222"></body>');
    await page.addScriptTag({ content: code });
    const result = await page.evaluate(async ({ scene, width, height, timeoutMs }) => {
      // (let the browser's own start-up settle before the clock starts)
      await new Promise(go => setTimeout(go, 500));
      const canvas = document.body.appendChild(document.createElement('canvas'));
      canvas.style.cssText = 'width:480px;height:270px;display:block';
      // Each program's link, timed from the renderer's own calls: when it asks
      // for the link, and when its own poll first hears that it is done.
      const proto = WebGLRenderingContext.prototype, programs = [];
      const link = proto.linkProgram, ask = proto.getProgramParameter;
      proto.linkProgram = function (p) {
        const fs = (this.getAttachedShaders(p) ?? []).find(s => this.getShaderParameter(s, this.SHADER_TYPE) === this.FRAGMENT_SHADER);
        const src = fs ? this.getShaderSource(fs) : '';
        programs.push({ p, chars: src.length, defines: (src.slice(0, 4000).match(/^#define (FEAT_\w+|CLOUD_SPLIT|CACHE_\w+|NO_ANVIL_OR_LENTICULAR)\b/gm) ?? []).map(d => d.slice(8)).join(' '), began: performance.now(), done: null });
        return link.call(this, p);
      };
      proto.getProgramParameter = function (p, what) {
        const r = ask.call(this, p, what);
        if (what === 0x91B1 /* COMPLETION_STATUS_KHR */ && r) {
          const e = programs.find(x => x.p === p);
          if (e && e.done === null) e.done = performance.now();
        }
        return r;
      };
      let lost = false;
      canvas.addEventListener('webglcontextlost', () => { lost = true; });
      const { AtmosphereRenderer, resolveConditions, DEFAULT_CAMERA } = window.A;
      const t0 = performance.now();
      let readyAt = null;
      const r = new AtmosphereRenderer(canvas, { ...scene.options, onReady: ok => { if (ok && readyAt === null) readyAt = performance.now(); } });
      r.resize(width, height);
      // (as Atmosphere does on construction: the view's program first, the rest queued behind it)
      const s = resolveConditions(scene.conditions);
      const camera = { ...DEFAULT_CAMERA, ...scene.camera };
      r.prepare(s, camera);
      const gl = canvas.getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
      let settledAt = null, frames = 0, worstGap = 0, last = performance.now();
      // a page's own loop goes on drawing while the programs link
      while (performance.now() - t0 < timeoutMs) {
        r.render(100 + frames / 30, s, camera, 41.7 + frames * 0.001, 7.3 + frames * 0.002);
        frames++;
        if (readyAt === null && r.ready) readyAt = performance.now();
        if (r.isSettled(s)) { settledAt = performance.now(); break; }
        await new Promise(go => requestAnimationFrame(go));
        const now = performance.now();
        if (frames > 2) worstGap = Math.max(worstGap, now - last);
        last = now;
      }
      proto.linkProgram = link;
      proto.getProgramParameter = ask;
      const out = {
        gpu, lost, frames, worstGapMs: worstGap,
        readyMs: readyAt === null ? null : readyAt - t0,
        settledMs: settledAt === null ? null : settledAt - t0,
        programs: programs.map(x => ({ chars: x.chars, defines: x.defines, startMs: x.began - t0, linkMs: x.done === null ? null : x.done - x.began })),
      };
      r.dispose({ loseContext: true });
      return out;
    }, { scene, width, height, timeoutMs });
    if (errors.length) result.errors = errors;
    // (a kept profile: let the browser write what it compiled to its cache before it goes)
    if (profile) await page.waitForTimeout(Number(process.env.BENCH_LINK_FLUSH_MS ?? 25000));
    return result;
  } finally { await browser.close(); }
}

const report = { revision, node: process.version, measuredAt: new Date().toISOString(), angle: values.angle, width, height, repeats, gpu: null, scenes: [] };
const median = a => { const v = a.filter(x => x !== null).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
const fmt = v => v === null ? '   never' : (v / 1000).toFixed(2).padStart(7) + 's';
for (const scene of chosen) {
  const entry = { name: scene.name, runs: {} };
  for (const side of sides) entry.runs[side.name] = [];
  for (let i = 0; i < repeats; i++) {
    // (reversed on alternate repeats, to balance whatever drifts)
    for (const side of i % 2 ? [...sides].reverse() : sides) {
      const run = await measure(side.code, scene, values.profile && resolve(root, values.profile, `${scene.name}-${side.name}`));
      report.gpu = run.gpu;
      entry.runs[side.name].push(run);
    }
  }
  report.scenes.push(entry);
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  const cols = sides.map(side => {
    const runs = entry.runs[side.name];
    const all = runs.map(r => fmt(r.settledMs).trim()).join(' ');
    return `${side.name}: first frame ${fmt(median(runs.map(r => r.readyMs)))}, settled ${fmt(median(runs.map(r => r.settledMs)))} [${all}], ${runs[0].programs.length} programs`
      + (runs.some(r => r.lost || r.errors) ? ' (!)' : '');
  });
  console.log(`${scene.name.padEnd(16)} ${cols.join('  |  ')}`);
}
console.log(`${report.gpu}\nReport: ${resolve(out, 'report.json')}`);
