import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import type { Atmosphere, AtmosphereRenderer, Conditions, resolveConditions } from '../src/index.js';
import type { AtmosphereCanvasProps } from '../examples/react/index.js';

declare global {
  interface Window {
    Atmosphere: typeof Atmosphere;
    AtmosphereRenderer: typeof AtmosphereRenderer;
    resolveConditions: typeof resolveConditions;
    emulateParallelLinks(gl: WebGLRenderingContext): void;
    renderSky(id: string, props: AtmosphereCanvasProps): void;
    sky: Atmosphere;
  }
}

let bundle = '';

test.beforeAll(async () => {
  const out = await build({
    entryPoints: ['e2e/fixture.tsx'],
    bundle: true,
    format: 'iife',
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  bundle = out.outputFiles[0].text;
});

// a blank canvas shows the page's magenta, or the black of a cleared one
const PAGE = `<!doctype html><style>
  body { margin: 0; background: #f0f; }
  canvas { display: block; width: 320px; height: 200px; }
</style><canvas id="c"></canvas><div id="a"></div><div id="b"></div>`;

async function open(page: Page, reducedMotion: 'reduce' | 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.setContent(PAGE);
  await page.addScriptTag({ content: bundle });
}

interface Picture { r: number; g: number; b: number; spread: number }

/** what is really on the screen where the selector is: a screenshot, not the drawing buffer */
async function picture(page: Page, selector: string): Promise<Picture> {
  const png = (await page.locator(selector).screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d')!;
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let r = 0, g = 0, b = 0, l2 = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
      const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
      l2 += l * l;
    }
    r /= n;
    g /= n;
    b /= n;
    const m = (r + g + b) / 3;
    return { r, g, b, spread: Math.sqrt(Math.max(l2 / n - m * m, 0)) };
  }, png);
}

// a daytime sky, not magenta or black: blue over red, bright, and not one flat color
const isDaylight = (p: Picture) => p.b > p.r && p.g > 60 && p.spread > 2;
const apart = (a: Picture, b: Picture) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));

async function daylightOn(page: Page, selector: string) {
  await expect.poll(async () => isDaylight(await picture(page, selector)), { timeout: 30_000 }).toBe(true);
}

/** the picture once a few frames' worth of compile and draw have gone by and it has stopped changing */
async function settled(page: Page, selector: string): Promise<Picture> {
  let last = await picture(page, selector);
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    const now = await picture(page, selector);
    if (apart(now, last) < 0.5) return now;
    last = now;
  }
  return last;
}

test.describe('a still frame', () => {
  test('keeps the display size of an intrinsic canvas and follows responsive CSS', async ({ page }) => {
    await open(page, 'no-preference');
    const sizes = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      document.querySelector('style')!.remove();
      canvas.width = 640;
      canvas.height = 360;
      const sky = new window.Atmosphere(canvas, { autoStart: false, resolutionScale: 0.5 });
      const measure = async () => {
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        return [canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height];
      };
      const intrinsic = await measure();
      sky.dispose();
      canvas.style.cssText = 'width: 100%; height: 180px';
      document.body.style.width = '320px';
      const responsive = new window.Atmosphere(canvas, { autoStart: false, resolutionScale: 0.5 });
      const before = await measure();
      document.body.style.width = '480px';
      const after = await measure();
      responsive.dispose({ loseContext: true });
      return { intrinsic, before, after };
    });
    expect(sizes.intrinsic).toEqual([640, 360, 320, 180]);
    expect(sizes.before).toEqual([320, 180, 160, 90]);
    expect(sizes.after).toEqual([480, 180, 240, 90]);
  });

  test('under reduced motion stays up through a resize', async ({ page }) => {
    await open(page, 'reduce');
    await page.evaluate(() => {
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'fair', resolutionScale: 1 });
    });
    await daylightOn(page, 'canvas');
    await page.evaluate(() => { document.querySelector('canvas')!.style.width = '400px'; });
    await page.waitForFunction(() => document.querySelector('canvas')!.width === 400);
    await daylightOn(page, 'canvas');
  });

  test('from a jump() before the shader has compiled is drawn when it has', async ({ page }) => {
    await open(page, 'no-preference');
    await page.evaluate(() => {
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'fair', resolutionScale: 1, autoStart: false });
      window.sky.jump();
    });
    await daylightOn(page, 'canvas');
  });

  test('takes the new weather under reduced motion, once its variant has linked', async ({ page }) => {
    await open(page, 'reduce');
    await page.evaluate(() => {
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'clear', resolutionScale: 1 });
    });
    await daylightOn(page, 'canvas');
    const clear = await settled(page, 'canvas');
    await page.evaluate(() => window.sky.set({ weather: 'overcast' }));
    await expect.poll(async () => {
      const p = await picture(page, 'canvas');
      return p.b - p.r < (clear.b - clear.r) / 2;
    }, { timeout: 30_000 }).toBe(true);
  });
});

test.describe('a canvas out of view', () => {
  /** how many draws the page's WebGL has made so far */
  const draws = (page: Page) => page.evaluate(() => (window as unknown as { draws: number }).draws);
  const counting = (page: Page) => page.evaluate(() => {
    const w = window as unknown as { draws: number };
    w.draws = 0;
    const proto = WebGLRenderingContext.prototype, orig = proto.drawArrays;
    proto.drawArrays = function (...a) { w.draws++; return orig.apply(this, a); };
  });

  test('is not drawn, and is drawn again with the sky moved on when it comes back', async ({ page }) => {
    await open(page, 'no-preference');
    await counting(page);
    await page.evaluate(() => {
      document.body.append(Object.assign(document.createElement('div'), { style: 'height:3000px' }));
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'fair', resolutionScale: 1 });
    });
    await daylightOn(page, 'canvas');
    await expect.poll(() => draws(page)).toBeGreaterThan(0);

    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForTimeout(300);
    const out = await draws(page);
    await page.waitForTimeout(700);
    expect(await draws(page)).toBe(out);

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => draws(page)).toBeGreaterThan(out);
    await daylightOn(page, 'canvas');
  });

  test('comes back from under display: none, at its new size', async ({ page }) => {
    await open(page, 'no-preference');
    await page.evaluate(() => {
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'fair', resolutionScale: 1 });
    });
    await daylightOn(page, 'canvas');
    await page.evaluate(() => { document.querySelector('canvas')!.style.display = 'none'; });
    await page.waitForTimeout(300);
    await page.evaluate(() => { document.querySelector('canvas')!.style.cssText = 'display:block;width:400px'; });
    await page.waitForFunction(() => document.querySelector('canvas')!.width === 400);
    await daylightOn(page, 'canvas');
  });

  test('is drawn on under pauseOffscreen: false', async ({ page }) => {
    await open(page, 'no-preference');
    await counting(page);
    await page.evaluate(() => {
      document.body.append(Object.assign(document.createElement('div'), { style: 'height:3000px' }));
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, { time: 14, weather: 'fair', resolutionScale: 1, pauseOffscreen: false });
      window.scrollTo(0, 2000);
    });
    await expect.poll(() => draws(page), { timeout: 30_000 }).toBeGreaterThan(0);
    const before = await draws(page);
    await expect.poll(() => draws(page)).toBeGreaterThan(before);
  });
});

test.describe('AtmosphereCanvas', () => {
  const cases: [string, AtmosphereCanvasProps, AtmosphereCanvasProps][] = [
    ['tone', { time: 14, weather: 'fair' }, { tone: { exposure: 1.5 } }],
    ['polarizer', { time: 14, weather: 'clear', camera: { yaw: 0, pitch: 0.7 } }, { polarizer: { strength: 1 } }],
    ['celestial', { time: 23, weather: 'clear', camera: { yaw: 0, pitch: 0.5 }, location: { latitude: 65, longitude: 25 } }, { celestial: 'aurora' }],
    ['lens', { time: 14, weather: 'fair' }, { lens: { vignette: false } }],
  ];

  for (const [name, base, prop] of cases) {
    test(`takes ${name}, when mounted and when it changes`, async ({ page }) => {
      await open(page, 'reduce');
      await page.evaluate((b) => window.renderSky('a', b), base);
      await page.waitForSelector('#a canvas');
      await page.waitForTimeout(500);
      const without = await settled(page, '#a canvas');
      await page.evaluate(([b, p]) => window.renderSky('a', { ...b, ...p }), [base, prop] as const);
      await expect.poll(async () => apart(await picture(page, '#a canvas'), without), { timeout: 30_000 })
        .toBeGreaterThan(1);
      // mounted with it from the start, the same picture: polled, as either may
      // still be going without a variant that is linking
      await page.evaluate(([b, p]) => window.renderSky('b', { ...b, ...p }), [base, prop] as const);
      await page.waitForSelector('#b canvas');
      await expect.poll(async () => {
        const [changed, mounted] = [await picture(page, '#a canvas'), await picture(page, '#b canvas')];
        return apart(changed, mounted) < 1.5 && apart(changed, without) > 4;
      }, { timeout: 30_000 }).toBe(true);
    });
  }
});

/** what is really on the screen there, every pixel: rgba rows from the top */
async function pixels(page: Page, selector: string): Promise<{ width: number; height: number; data: number[] }> {
  const png = (await page.locator(selector).screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d')!;
    x.drawImage(img, 0, 0);
    return { width: c.width, height: c.height, data: Array.from(x.getImageData(0, 0, c.width, c.height).data) };
  }, png);
}

type Pixels = Awaited<ReturnType<typeof pixels>>;

/** how many pixels are near white, and the mean level of those `from`..`to` px from a point */
function aroundSun(p: Pixels, x: number, y: number, from: number, to: number) {
  let white = 0, sum = 0, n = 0;
  for (let j = 0; j < p.height; j++) for (let i = 0; i < p.width; i++) {
    const k = (j * p.width + i) * 4, d = p.data;
    if (Math.min(d[k], d[k + 1], d[k + 2]) >= 250) white++;
    const r = Math.hypot(i - x, j - y);
    if (r >= from && r <= to) { sum += (d[k] + d[k + 1] + d[k + 2]) / 3; n++; }
  }
  return { white, ring: sum / Math.max(1, n) };
}

/** how many pixels of two pictures differ by more than a few levels */
function changed(a: Pixels, b: Pixels): number {
  let n = 0;
  for (let k = 0; k < a.data.length; k += 4) {
    if (Math.max(Math.abs(a.data[k] - b.data[k]), Math.abs(a.data[k + 1] - b.data[k + 1]), Math.abs(a.data[k + 2] - b.data[k + 2])) > 4) n++;
  }
  return n;
}

test.describe('the lens and the sun', () => {
  // a still noon sky looking just off the sun, the canvas drawn at 480×300
  async function sunInShot(page: Page): Promise<{ x: number; y: number }> {
    await open(page, 'reduce');
    return page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      canvas.style.cssText = 'width:480px;height:300px';
      const s = window.resolveConditions({ time: 12, weather: 'clear' });
      const camera = { yaw: s.sunAzimuth + 0.12, pitch: s.sunElevation - 0.08, fov: 1.05 };
      window.sky = new window.Atmosphere(canvas, { time: 12, weather: 'clear', camera, resolutionScale: 1 });
      await window.sky.whenSettled();
      const { x, y } = window.sky.light.sun.screen;
      return { x: x * 480, y: y * 300 };
    });
  }

  /** the still frame once these conditions are on it */
  async function under(page: Page, c: Conditions): Promise<Pixels> {
    await page.evaluate(async (c) => { window.sky.set(c); await window.sky.whenSettled(); }, c);
    await settled(page, 'canvas');
    return pixels(page, 'canvas');
  }

  test('switches the flare and the vignette off on their own', async ({ page }) => {
    await sunInShot(page);
    const base = await under(page, {});
    const noFlare = await under(page, { lens: { flare: false } });
    const noVignette = await under(page, { lens: { flare: true, vignette: false } });
    const back = await under(page, { lens: { vignette: true } });
    const [flare, vignette, again] = [changed(base, noFlare), changed(base, noVignette), changed(base, back)];
    console.log(`pixels changed: flare off ${flare}, vignette off ${vignette}, both back on ${again} (of ${base.data.length / 4})`);
    expect(flare).toBeGreaterThan(300);
    expect(vignette).toBeGreaterThan(5000);
    expect(again).toBeLessThan(50);
    // the vignette darkens the corners: without it they are brighter
    const corner = (p: Pixels) => p.data[0] + p.data[1] + p.data[2];
    expect(corner(noVignette)).toBeGreaterThan(corner(base) + 6);
  });

  test('draws the sun smaller, and without its glare', async ({ page }) => {
    const { x, y } = await sunInShot(page);
    const at = (p: Pixels) => aroundSun(p, x, y, 25, 80);
    const base = at(await under(page, {}));
    const small = at(await under(page, { sun: { disc: 0.53 } }));
    const bare = at(await under(page, { sun: { disc: 0.53, glare: 0 } }));
    // (a set() replaces the whole of the sun's settings: the disc goes back to its default)
    const glareless = at(await under(page, { sun: { glare: 0 } }));
    console.log(`near-white px / mean level 25-80 px out: default ${base.white} / ${base.ring.toFixed(1)}, `
      + `disc 0.53 ${small.white} / ${small.ring.toFixed(1)}, disc 0.53 glare 0 ${bare.white} / ${bare.ring.toFixed(1)}, `
      + `glare 0 ${glareless.white} / ${glareless.ring.toFixed(1)}`);
    expect(base.white).toBeGreaterThan(400);
    expect(small.white).toBeLessThan(base.white / 10);
    expect(small.white).toBeGreaterThan(0);
    expect(glareless.ring).toBeLessThan(base.ring - 10);
    expect(bare.ring).toBeLessThan(small.ring - 10);
  });
});

test.describe('settling', () => {
  test('reports a linked fallback after the first feature program fails', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      const gl = canvas.getContext('webgl')!;
      // SwiftShader links synchronously. Emulate the completion flag for
      // this failure-path test so it still exercises the renderer's poll.
      const parallel = gl.getExtension('KHR_parallel_shader_compile');
      const completion = 0x91B1;
      if (!parallel) {
        const extension = gl.getExtension.bind(gl);
        gl.getExtension = ((name: string) => name === 'KHR_parallel_shader_compile'
          ? { COMPLETION_STATUS_KHR: completion } : extension(name)) as typeof gl.getExtension;
      }
      const get = gl.getProgramParameter.bind(gl);
      let links = 0;
      gl.getProgramParameter = (program, name) => {
        if (!parallel && name === completion) return true;
        if (name === gl.LINK_STATUS && ++links === 1) return false;
        return get(program, name);
      };
      const events: boolean[] = [];
      const sky = new window.Atmosphere(canvas, {
        autoStart: false, time: 14, weather: 'clear', ground: 'sea', onReady: ok => events.push(ok),
      });
      sky.jump();
      const settled = await sky.whenSettled();
      const ready = sky.ready;
      sky.dispose({ loseContext: true });
      return { links, events, settled, ready };
    });
    expect(result).toEqual({ links: 2, events: [true], settled: true, ready: true });
  });

  test('is said after the start and again after a set() that needs a new variant', async ({ page }) => {
    await open(page, 'no-preference');
    const said = () => page.evaluate(() => (window as unknown as { said: boolean[] }).said);
    await page.evaluate(() => {
      const w = window as unknown as { said: boolean[] };
      w.said = [];
      window.sky = new window.Atmosphere(document.querySelector('canvas')!, {
        time: 14, weather: 'clear', resolutionScale: 1, onSettled: (ok) => w.said.push(ok),
      });
    });
    await expect.poll(said, { timeout: 30_000 }).toEqual([true]);
    expect(await page.evaluate(() => window.sky.settled)).toBe(true);
    await daylightOn(page, 'canvas');

    // the sea is a variant of its own, not linked until asked for
    const parallel = await page.evaluate(() =>
      !!document.querySelector('canvas')!.getContext('webgl')!.getExtension('KHR_parallel_shader_compile'));
    expect(await page.evaluate(() => { window.sky.set({ ground: 'sea' }); return window.sky.settled; })).toBe(!parallel);
    expect(await page.evaluate(() => window.sky.whenSettled())).toBe(true);
    const expected = parallel ? [true, true] : [true];
    expect(await said()).toEqual(expected);

    // and a set() that needs nothing new says nothing
    expect(await page.evaluate(() => { window.sky.set({ time: 14.5 }); return window.sky.settled; })).toBe(true);
    await page.waitForTimeout(500);
    expect(await said()).toEqual(expected);
  });

  test('on the renderer: at once under compile: sync, and from prepare() to the link under auto', async ({ page }) => {
    await open(page, 'no-preference');
    const r = await page.evaluate(async () => {
      const until = async (f: () => boolean) => {
        const t0 = performance.now();
        while (!f() && performance.now() - t0 < 30_000) await new Promise((go) => setTimeout(go, 20));
        return f();
      };
      const fair = window.resolveConditions({ time: 14, weather: 'fair' });
      const sea = window.resolveConditions({ time: 14, weather: 'fair', ground: 'sea' });

      const sync = new window.AtmosphereRenderer(document.createElement('canvas'), { compile: 'sync' });
      sync.prepare(fair);
      const syncFair = sync.isSettled(fair);
      sync.prepare(sea);
      const syncSea = sync.isSettled(sea);
      sync.dispose({ loseContext: true });

      const canvas = document.createElement('canvas');
      const auto = new window.AtmosphereRenderer(canvas);
      const parallel = !!canvas.getContext('webgl')!.getExtension('KHR_parallel_shader_compile');
      auto.prepare(fair);
      const autoBefore = auto.isSettled(fair);
      const autoAfter = await until(() => auto.isSettled(fair));
      auto.prepare(sea);
      const seaBefore = auto.isSettled(sea);
      const seaAfter = await until(() => auto.isSettled(sea));
      auto.dispose({ loseContext: true });
      return { syncFair, syncSea, autoBefore, autoAfter, seaBefore, seaAfter, parallel };
    });
    expect(r).toMatchObject({ syncFair: true, syncSea: true, autoBefore: !r.parallel, autoAfter: true, seaBefore: !r.parallel, seaAfter: true });
  });

  test('says false where there is no WebGL, as onReady does', async ({ page }) => {
    await open(page, 'no-preference');
    const r = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.getContext = (() => null) as typeof canvas.getContext;
      const ready: boolean[] = [], said: boolean[] = [];
      const sky = new window.Atmosphere(canvas, { onReady: (ok) => ready.push(ok), onSettled: (ok) => said.push(ok) });
      return { ready, said, settled: sky.settled, when: await sky.whenSettled() };
    });
    expect(r).toEqual({ ready: [false], said: [false], settled: false, when: false });
  });

  test('does not take a context lost during a link for a shader that failed', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
      const canvas = document.querySelector('canvas')!;
      const said: boolean[] = [];
      window.emulateParallelLinks(canvas.getContext('webgl')!);
      const r = new window.AtmosphereRenderer(canvas, { onReady: ok => said.push(ok) });
      r.resize(320, 200);
      const gl = canvas.getContext('webgl')!;
      const ext = gl.getExtension('WEBGL_lose_context');
      const s = window.resolveConditions({ time: 14, weather: 'fair' });
      r.render(100, s, undefined, 41.7, 7.3);
      if (!ext) { r.dispose(); return null; }
      // A lost context says every link has completed and none succeeded, and
      // says so before its event arrives: hold it in between the two
      const query = gl.getProgramParameter.bind(gl);
      gl.isContextLost = () => true;
      gl.getProgramParameter = (p: WebGLProgram, what: number) => (what === gl.LINK_STATUS ? null : what === 0x91b1 ? true : query(p, what));
      await wait(100);
      // (and one asked for a program it does not have yet)
      r.render(100, window.resolveConditions({ time: 14, weather: 'snow' }), undefined, 41.7, 7.3);
      await wait(50);
      const during = [...said];
      Reflect.deleteProperty(gl, 'isContextLost');
      gl.getProgramParameter = query;
      const lost = new Promise<void>(done => canvas.addEventListener('webglcontextlost', () => done(), { once: true }));
      ext.loseContext();
      await lost;
      await wait(0);
      const restored = new Promise<void>(done => canvas.addEventListener('webglcontextrestored', () => done(), { once: true }));
      ext.restoreContext();
      await restored;
      for (let i = 0; i < 1000 && said.length === 0; i++) {
        r.render(100, s, undefined, 41.7, 7.3);
        await wait(30);
      }
      r.dispose({ loseContext: true });
      return { during, said };
    });
    test.skip(result === null, 'WEBGL_lose_context unavailable');
    expect(result).toEqual({ during: [], said: [true] });
    expect(errors.filter(e => e.includes('atmosphere'))).toEqual([]);
  });

  test('says false on a canvas whose context is already lost, and draws once it is back', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      const gl = canvas.getContext('webgl')!;
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext) return null;
      // (a context is only restored if someone kept its loss from being final)
      canvas.addEventListener('webglcontextlost', e => e.preventDefault(), { once: true });
      const lost = new Promise<void>(done => canvas.addEventListener('webglcontextlost', () => done(), { once: true }));
      ext.loseContext();
      await lost;
      await new Promise(done => setTimeout(done, 0));
      const said: boolean[] = [];
      let links = 0;
      const link = gl.linkProgram.bind(gl);
      gl.linkProgram = p => { links++; link(p); };
      const sky = new window.Atmosphere(canvas, { time: 14, weather: 'clear', onReady: ok => said.push(ok) });
      await new Promise(done => setTimeout(done, 200));
      const during = { said: [...said], ready: sky.ready, settled: sky.settled };
      ext.restoreContext();
      const settled = await sky.whenSettled();
      await new Promise(done => setTimeout(done, 300));
      sky.dispose({ loseContext: true });
      return { during, said, settled, links };
    });
    test.skip(result === null, 'WEBGL_lose_context unavailable');
    expect(result).toEqual({ during: { said: [false], ready: false, settled: false }, said: [false, true], settled: true, links: 1 });
  });

  test("is drawn by a sky's own program while the one every weather shares is still linking", async ({ page }) => {
    // (the shared program alone takes 14–45 s to link under Direct3D)
    test.setTimeout(150_000);
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      const gl = canvas.getContext('webgl')!;
      window.emulateParallelLinks(gl);
      // the shared program, which is the first asked for, is made to take its time
      const programs: WebGLProgram[] = [];
      const link = gl.linkProgram.bind(gl), query = gl.getProgramParameter.bind(gl);
      let held = true;
      gl.linkProgram = p => { programs.push(p); link(p); };
      gl.getProgramParameter = (p, what) => (what === 0x91b1 && held && p === programs[0] ? false : query(p, what));
      const said: boolean[] = [];
      const r = new window.AtmosphereRenderer(canvas, { variants: 'shared', onReady: ok => said.push(ok) });
      r.resize(320, 200);
      const s = window.resolveConditions({ time: 14, weather: 'overcast' });
      const shot = () => {
        r.render(100, s, undefined, 41.7, 7.3);
        const data = new Uint8Array(320 * 200 * 4);
        gl.readPixels(0, 0, 320, 200, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const until = async (done: () => boolean) => {
        for (let i = 0; i < 5000 && !done(); i++) { r.render(100, s, undefined, 41.7, 7.3); await new Promise(go => setTimeout(go, 20)); }
      };
      await until(() => r.ready);
      const early = { said: [...said], programs: programs.length, settled: r.isSettled(s) };
      shot();
      const own = shot();
      held = false;
      await until(() => r.isSettled(s));
      shot();
      const shared = shot();
      let max = 0;
      own.forEach((v, i) => { max = Math.max(max, Math.abs(v - shared[i])); });
      const out = { early, said, settled: r.isSettled(s), programs: programs.length, max, error: gl.getError() };
      r.dispose({ loseContext: true });
      return out;
    });
    expect(result.early).toEqual({ said: [true], programs: 2, settled: false });
    expect(result).toMatchObject({ said: [true], settled: true, programs: 2, error: 0 });
    // (the finished picture from the start: two programs, so a level or two of rounding)
    expect(result.max).toBeLessThanOrEqual(2);
  });
});

test.describe('render state reuse', () => {
  test('uploads no unchanged uniforms, and restores the frame after a light probe', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      const r = new window.AtmosphereRenderer(canvas, { compile: 'sync', cloudScale: 0.5 });
      r.resize(320, 200);
      const gl = canvas.getContext('webgl')!;
      const s = window.resolveConditions({ time: 14, weather: 'fair' });
      const camera = { yaw: Math.PI, pitch: 0.45, fov: 0.86 };
      const read = () => {
        const data = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const draw = () => r.render(100, s, camera, 41.7, 7.3);
      draw();
      const before = read();
      const measured = r.probe(100, s, camera, 41.7, 7.3);
      draw();
      const after = read();
      let max = 0;
      before.forEach((v, i) => { max = Math.max(max, Math.abs(v - after[i])); });
      const error = gl.getError();
      r.dispose();

      // The single-pass renderer should not resend a constant sky's inputs.
      // (A split frame intentionally changes its viewport/mode twice.)
      const ready: boolean[] = [];
      const still = new window.AtmosphereRenderer(canvas, { compile: 'sync', onReady: ok => ready.push(ok) });
      let calls = 0;
      for (const name of ['uniform1f', 'uniform2f', 'uniform3f', 'uniform4f'] as const) {
        const original = gl[name].bind(gl);
        Object.defineProperty(gl, name, { configurable: true, value: (...args: unknown[]) => { calls++; Reflect.apply(original, gl, args); } });
      }
      still.render(100, s, camera, 41.7, 7.3);
      const first = calls;
      calls = 0;
      still.render(100, s, camera, 41.7, 7.3);
      const repeated = calls;
      still.render(100.1, s, camera, 41.8, 7.4);
      const advancing = calls;
      still.dispose({ loseContext: true });
      return { max, measured: measured !== null, error, first, repeated, advancing, ready };
    });
    expect(result.measured).toBe(true);
    expect(result.error).toBe(0);
    expect(result.max).toBe(0);
    expect(result.first).toBeGreaterThan(10);
    expect(result.ready).toEqual([true]);
    expect(result.repeated).toBe(0);
    expect(result.advancing).toBeGreaterThan(0);
    expect(result.advancing).toBeLessThan(8);
  });

  test('restores uniform values after a WebGL context loss', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      const r = new window.AtmosphereRenderer(canvas, { compile: 'sync' });
      r.resize(320, 200);
      const gl = canvas.getContext('webgl')!;
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext) { r.dispose(); return null; }
      const s = window.resolveConditions({ time: 14, weather: 'fair' });
      const draw = () => {
        r.render(100, s, undefined, 41.7, 7.3);
        const data = new Uint8Array(320 * 200 * 4);
        gl.readPixels(0, 0, 320, 200, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      // (a Radeon under Direct3D draws the first frame of a program it has
      // just compiled a level out in a channel or two: not the one to compare)
      draw();
      const before = draw();
      const lost = new Promise<void>(done => canvas.addEventListener('webglcontextlost', () => done(), { once: true }));
      ext.loseContext();
      await lost;
      // Restoration is allowed after dispatch of the lost event completes;
      // its promise continuation can still be inside that dispatch.
      await new Promise(done => setTimeout(done, 0));
      const restored = new Promise<void>(done => canvas.addEventListener('webglcontextrestored', () => done(), { once: true }));
      ext.restoreContext();
      await restored;
      draw();
      const after = draw();
      let max = 0;
      before.forEach((v, i) => { max = Math.max(max, Math.abs(v - after[i])); });
      const error = gl.getError();
      r.dispose({ loseContext: true });
      return { max, error };
    });
    test.skip(result === null, 'WEBGL_lose_context unavailable');
    expect(result).toEqual({ max: 0, error: 0 });
  });
});

test.describe('the sky cache', () => {
  test("draws one picture whichever way its keyframes' motion is written", async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(() => {
      const s = window.resolveConditions({ time: 14, weather: 'fair' });
      const camera = { yaw: Math.PI, pitch: 0.45, fov: 0.86 };
      const shoot = (motion: 'targets' | 'passes') => {
        const canvas = document.body.appendChild(document.createElement('canvas'));
        const r = new window.AtmosphereRenderer(canvas, { compile: 'sync', skyCache: { motion, frames: 6 } });
        r.resize(320, 200);
        const gl = canvas.getContext('webgl')!;
        // long enough for keyframes to have been built, moved on and mixed
        for (let i = 0; i < 40; i++) r.render(100 + i / 60, s, camera, 41.7 + i * 0.01, 7.3 + i * 0.002);
        const data = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        const stats = r.takeSkyCacheStats();
        const out = { data, cached: r.skyCache, from: stats?.reason, error: gl.getError() };
        r.dispose({ loseContext: true });
        return out;
      };
      const a = shoot('targets'), b = shoot('passes');
      let max = 0, blue = 0, red = 0;
      a.data.forEach((v, i) => {
        max = Math.max(max, Math.abs(v - b.data[i]));
        if (i % 4 === 0) red += v;
        if (i % 4 === 2) blue += v;
      });
      return { max, sky: blue > red, cached: [a.cached, b.cached], from: [a.from, b.from], errors: [a.error, b.error] };
    });
    test.skip(!result.cached[0] || !result.cached[1], 'no half-float targets, or no second one, to cache the sky in');
    expect(result.errors).toEqual([0, 0]);
    // (drawn from the keyframes, and not directly with the cache's programs refused)
    expect(result.from).toEqual(['ok', 'ok']);
    expect(result.sky).toBe(true);
    // (two programs, so not to the bit on every compiler; without its motion this sky is 13 levels out)
    expect(result.max).toBeLessThanOrEqual(2);
  });

  test('is drawn the same after each program has been drawn once for the disk cache', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const s = window.resolveConditions({ time: 14, weather: 'fair' });
      const camera = { yaw: Math.PI, pitch: 0.45, fov: 0.86 };
      const proto = WebGLRenderingContext.prototype;
      const { getParameter, getExtension, getProgramParameter, linkProgram, vertexAttribPointer } = proto;
      const shoot = async (persists: boolean) => {
        let links = 0, bytes = 0;
        if (persists) {
          // Chrome on Windows, as the renderer knows it, wherever this runs
          proto.getParameter = function (what) { return what === 0x9246 ? 'ANGLE (Test, Direct3D11)' : what === this.VERSION ? 'WebGL 1.0 (OpenGL ES 2.0 Chromium)' : what === this.RENDERER ? 'WebKit WebGL' : getParameter.call(this, what); };
          proto.getExtension = function (this: WebGLRenderingContext, name: string) {
            return getExtension.call(this, name as 'WEBGL_multi_draw') ?? (name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
              : name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 0x91b1 } : null);
          } as typeof getExtension;
          proto.getProgramParameter = function (p, what) { return getProgramParameter.call(this, p, what) ?? (what === 0x91b1 ? true : null); };
          proto.linkProgram = function (p) { links++; linkProgram.call(this, p); };
          proto.vertexAttribPointer = function (...a) { if (a[2] === this.BYTE) bytes++; vertexAttribPointer.apply(this, a); };
        }
        const canvas = document.body.appendChild(document.createElement('canvas'));
        const r = new window.AtmosphereRenderer(canvas, { compile: persists ? 'auto' : 'sync', skyCache: { motion: 'passes', frames: 6 } });
        r.resize(320, 200);
        r.prepare(s, camera);
        for (let i = 0; i < 1500 && !r.isSettled(s); i++) await new Promise(go => setTimeout(go, 20));
        const gl = canvas.getContext('webgl')!;
        const frame = () => new Promise(go => requestAnimationFrame(go));
        for (let i = 0; i < 60; i++) { r.render(100 + i / 60, s, camera, 41.7 + i * 0.01, 7.3 + i * 0.002); if (i % 4 === 0) await frame(); }
        r.render(101, s, camera, 42.3, 7.42);
        const data = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        const out = { data, cached: r.skyCache, from: r.takeSkyCacheStats()?.reason, error: gl.getError(), links, bytes };
        r.dispose({ loseContext: true });
        Object.assign(proto, { getParameter, getExtension, getProgramParameter, linkProgram, vertexAttribPointer });
        return out;
      };
      const plain = await shoot(false), stored = await shoot(true);
      let max = 0;
      plain.data.forEach((v, i) => { max = Math.max(max, Math.abs(v - stored.data[i])); });
      return { max, cached: plain.cached && stored.cached, from: [plain.from, stored.from], errors: [plain.error, stored.error], links: stored.links, bytes: stored.bytes };
    });
    test.skip(!result.cached, 'no half-float targets to cache the sky in');
    expect(result.errors).toEqual([0, 0]);
    expect(result.from).toEqual(['ok', 'ok']);
    expect(result.links).toBeGreaterThan(4);
    expect(result.bytes).toBe(result.links);
    expect(result.max).toBeLessThanOrEqual(2);
  });
});
