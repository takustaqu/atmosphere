import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import type { Atmosphere, AtmosphereRenderer, Conditions, CUBE_FACE_CAMERAS, renderCubeFaces, resolveConditions } from '../src/index.js';
import type { AtmosphereCanvasProps } from '../examples/react/index.js';

declare global {
  interface Window {
    Atmosphere: typeof Atmosphere;
    AtmosphereRenderer: typeof AtmosphereRenderer;
    CUBE_FACE_CAMERAS: typeof CUBE_FACE_CAMERAS;
    renderCubeFaces: typeof renderCubeFaces;
    resolveConditions: typeof resolveConditions;
    enableLinkPolling(gl: WebGLRenderingContext): void;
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

  test('excludes padding and borders from the drawing buffer without a resize loop', async ({ page }) => {
    await open(page, 'no-preference');
    const sizes = await page.evaluate(async () => {
      document.querySelector('style')!.remove();
      const errors: string[] = [];
      window.addEventListener('error', e => errors.push(e.message));
      const measure = async (scale: number, box: string, padding = 8) => {
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = 360;
        c.style.cssText = 'padding:' + padding + 'px; border:2px solid; box-sizing:' + box;
        document.body.append(c);
        const sky = new window.Atmosphere(c, { autoStart: false, resolutionScale: scale });
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
        const size = [c.clientWidth, c.clientHeight, c.width, c.height];
        sky.dispose({ loseContext: true });
        c.remove();
        return size;
      };
      return {
        full: await measure(1, 'content-box'), half: await measure(0.5, 'content-box'),
        border: await measure(0.5, 'border-box'), fractional: await measure(1, 'content-box', 1.25), errors,
      };
    });
    expect(sizes).toEqual({
      full: [656, 376, 640, 360], half: [656, 376, 320, 180], border: [656, 376, 320, 180],
      fractional: [643, 363, 640, 360], errors: [],
    });
  });

  test('preserves auto height across parent resizes and rounded buffer sizes', async ({ page }) => {
    await open(page, 'no-preference');
    const sizes = await page.evaluate(async () => {
      document.querySelector('style')!.remove();
      const measure = async (css: string, resolutionScale: number, gradual = false) => {
        document.body.style.width = '320px';
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = 360;
        c.style.cssText = css + '; height:auto';
        document.body.append(c);
        const sky = new window.Atmosphere(c, { autoStart: false, resolutionScale });
        const read = async () => {
          for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
          return [c.clientWidth, c.clientHeight, c.width, c.height];
        };
        const before = await read();
        if (gradual) {
          for (let w = 321; w < 480; w++) {
            document.body.style.width = w + 'px';
            sky.resize();
          }
        }
        document.body.style.width = '480px';
        const after = await read();
        sky.dispose({ loseContext: true });
        c.remove();
        return [before, after];
      };
      return [
        await measure('max-width:100%', 0.5), await measure('width:100%', 0.55),
        await measure('max-width:100%', 1), await measure('width:80%;max-width:100%', 1),
        await measure('width:100%', 1, true),
        await measure('width:100%;box-sizing:border-box;padding:8px;border:2px solid', 1, true),
        await measure('max-width:100%;max-height:160px', 0.5),
      ];
    });
    expect(sizes).toEqual([
      [[320, 180, 160, 90], [480, 270, 240, 135]],
      [[320, 180, 176, 99], [480, 270, 264, 149]],
      [[320, 180, 320, 180], [480, 270, 480, 270]],
      [[256, 144, 256, 144], [384, 216, 384, 216]],
      [[320, 180, 320, 180], [480, 270, 480, 270]],
      [[316, 185, 300, 169], [476, 275, 460, 259]],
      [[284, 160, 142, 80], [284, 160, 142, 80]],
    ]);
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
  test('stays idle when mounted disabled and honors the configured fade', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      let starts = 0;
      const start = window.Atmosphere.prototype.start;
      window.Atmosphere.prototype.start = function () { starts++; start.call(this); };
      window.renderSky('a', { enabled: false, fadeMs: 70 });
      const frame = () => new Promise(requestAnimationFrame);
      while (!document.querySelector('#a canvas')) await frame();
      await frame();
      await frame();
      const off = starts;
      const duration = getComputedStyle(document.querySelector('#a canvas')!).transitionDuration;
      window.renderSky('a', { enabled: true, fadeMs: 70 });
      while (!starts) await frame();
      return { off, starts, duration };
    });
    expect(result).toEqual({ off: 0, starts: 1, duration: '0.07s' });
  });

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
      window.enableLinkPolling(gl);
      const get = gl.getProgramParameter.bind(gl);
      let links = 0;
      gl.getProgramParameter = (program, name) => {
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
});

test.describe('scene preparation', () => {
  test('aborts submissions, fills only idle slots and reuses the predicted view without drawing', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const c = document.querySelector('canvas')!;
      const gl = c.getContext('webgl')!;
      window.enableLinkPolling(gl);
      const link = gl.linkProgram.bind(gl), draw = gl.drawArrays.bind(gl);
      let links = 0, draws = 0, cancel: AbortController | undefined;
      gl.linkProgram = p => { link(p); links++; cancel?.abort(); };
      gl.drawArrays = (...args) => { draws++; draw(...args); };
      const sky = new window.Atmosphere(c, { autoStart: false, weather: 'clear', time: 14 });
      sky.jump();
      await sky.whenSettled();
      const head = { links, draws, state: JSON.stringify(sky.state), camera: sky.camera };
      const bound = gl.getParameter(gl.CURRENT_PROGRAM);
      const alternatives = Array.from({ length: 12 }, (_, i) => {
        const bits = i + 1;
        const conditions: Conditions = {
          ground: bits & 1 ? 'sea' : undefined, polarizer: bits & 2 ? 'strong' : undefined,
          celestial: { aurora: bits & 4 ? 0.5 : 0, milkyWay: bits & 8 ? 1 : 0 },
          camera: { yaw: i / 10 },
        };
        return [{ conditions, seconds: i }];
      });
      cancel = new AbortController();
      await sky.prefetchFrames([], cancel.signal, alternatives);
      const abortedLinks = links - head.links;
      cancel = undefined;
      await sky.prefetchFrames([], new AbortController().signal, alternatives);
      const warm = links;
      const untouched = draws === head.draws && JSON.stringify(sky.state) === head.state && sky.camera === head.camera
        && sky.settled && bound === gl.getParameter(gl.CURRENT_PROGRAM);
      sky.jump(alternatives[0][0].conditions);
      await sky.whenSettled();
      const error = gl.getError();
      sky.dispose({ loseContext: true });
      return { abortedLinks, warm, untouched, links, error };
    });
    expect(result).toEqual({ abortedLinks: 1, warm: 8, untouched: true, links: 8, error: 0 });
  });

  test('reserves and reuses a cloud target without disturbing the active frame, then clears it on loss', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const c = document.querySelector('canvas')!;
      c.style.padding = '8px';
      const gl = c.getContext('webgl')!;
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext || !gl.getExtension('OES_texture_half_float') || !gl.getExtension('OES_texture_half_float_linear')) return null;
      const events: string[] = [];
      const options = {
        autoStart: false, time: 14, weather: 'fair' as const, resolutionScale: 1, cloudScale: 0.5,
        cloudTargetCacheBytes: 160 * 100 * 8,
        onCloudTarget: (e: { action: string; width: number }) => events.push(e.action + ' ' + e.width),
      };
      const sky = new window.Atmosphere(c, options);
      sky.jump();
      await sky.whenSettled();
      const fbo = gl.createFramebuffer(), tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      sky.prepareCloudTargets([0.8]);
      sky.prepareCloudTargets([0.8]);
      const preserved = gl.getParameter(gl.ACTIVE_TEXTURE) === gl.TEXTURE1
        && gl.getParameter(gl.FRAMEBUFFER_BINDING) === fbo && gl.getParameter(gl.TEXTURE_BINDING_2D) === tex
        && c.width === 320 && c.height === 200;
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      gl.activeTexture(gl.TEXTURE0);
      options.resolutionScale = 0.8;
      sky.resize();
      options.resolutionScale = 1;
      sky.resize();
      const before = events.splice(0);
      const event = (name: string) => new Promise<void>(done => c.addEventListener(name, () => done(), { once: true }));
      const lost = event('webglcontextlost');
      ext.loseContext();
      await lost;
      sky.prepareCloudTargets([0.8]);
      const during = events.splice(0);
      await new Promise(done => setTimeout(done, 0));
      const restored = event('webglcontextrestored');
      ext.restoreContext();
      await restored;
      sky.jump();
      await sky.whenSettled();
      sky.prepareCloudTargets([0.8]);
      const error = gl.getError();
      sky.dispose({ loseContext: true });
      return { before, during, after: events, preserved, error };
    });
    test.skip(result === null, 'Cloud targets or WEBGL_lose_context unavailable');
    expect(result).toEqual({
      before: ['allocate 160', 'use 160', 'allocate 128', 'reuse 128', 'use 128', 'reuse 160'],
      during: ['clear 0'], after: ['allocate 160', 'use 160', 'allocate 128', 'clear 0'],
      preserved: true, error: 0,
    });
  });
});

test.describe('WebGL recovery', () => {
  test('resolves waiters registered while a stopped canvas has lost its context', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('canvas')!;
      const ext = canvas.getContext('webgl')!.getExtension('WEBGL_lose_context');
      if (!ext) return null;
      const reports: boolean[] = [];
      const sky = new window.Atmosphere(canvas, {
        autoStart: false, time: 14, weather: 'clear', onSettled: ok => reports.push(ok),
      });
      const before = await sky.whenSettled();
      const event = (name: string) => new Promise<void>(done =>
        canvas.addEventListener(name, () => done(), { once: true }));
      const lost = event('webglcontextlost');
      ext.loseContext();
      await lost;
      const during = sky.settled;
      const waiting = sky.whenSettled();
      // Let dispatch finish so WebGL permits restoration.
      await new Promise(done => setTimeout(done, 0));
      const restored = event('webglcontextrestored');
      ext.restoreContext();
      await restored;
      const after = await waiting;
      const settled = sky.settled;
      sky.dispose({ loseContext: true });
      return { before, during, after, settled, reports };
    });
    test.skip(result === null, 'WEBGL_lose_context unavailable');
    expect(result).toEqual({ before: true, during: false, after: true, settled: true, reports: [true, true] });
  });

  test('draws a resized cached frame while the new ground is still linking', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(async () => {
      const c = document.querySelector('canvas')!;
      const gl = c.getContext('webgl')!;
      window.enableLinkPolling(gl);
      const r = new window.AtmosphereRenderer(c, { skyCache: { motion: false, frames: 4 } });
      try {
        if (!r.skyCache) return null;
        r.resize(160, 90);
        const conditions = { time: 14, weather: { clouds: { cumulus: 0.4 } } };
        const s = window.resolveConditions(conditions);
        r.prepare(s);
        while (!r.isSettled(s)) await new Promise(requestAnimationFrame);
        for (let i = 0; i < 50; i++) r.render(i * 0.016, s, undefined, 41.7 + i * 0.0002, 7.3 + i * 0.0002);
        const cached = r.takeSkyCacheStats()?.reason;
        const sea = window.resolveConditions({ ...conditions, ground: 'sea' });
        r.prepare(sea);
        r.resize(320, 180);
        r.render(0.8, sea, undefined, 41.71, 7.31);
        const pixel = new Uint8Array(4);
        gl.readPixels(160, 120, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return { cached, visible: pixel[2] > 0, error: gl.getError() };
      } finally { r.dispose({ loseContext: true }); }
    });
    test.skip(result === null, 'Half-float textures unavailable');
    expect(result).toEqual({ cached: 'ok', visible: true, error: 0 });
  });

  test('keeps the sky cache available after looking straight down', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      const r = new window.AtmosphereRenderer(canvas, { compile: 'sync', skyCache: true });
      try {
        if (!r.skyCache) return null;
        const gl = canvas.getContext('webgl')!;
        r.resize(128, 128);
        const s = window.resolveConditions({ weather: 'fair', time: 14 });
        const draw = (i: number, down: boolean) => {
          r.render(i / 30, s, down ? window.CUBE_FACE_CAMERAS[3] : undefined, 41.7 + i * 0.0002, 7.3 + i * 0.001);
          return r.takeSkyCacheStats()!.reason;
        };
        draw(0, true);
        const nadir = draw(1, true);
        const error = gl.getError();
        const resumed = draw(2, false);
        return { nadir, error, resumed, enabled: r.skyCache };
      } finally {
        r.dispose({ loseContext: true });
      }
    });
    test.skip(result === null, 'Sky cache extensions unavailable');
    expect(result).toEqual({ nadir: 'below', error: 0, resumed: 'soft', enabled: true });
  });

  test('returns six cubemap faces or throws if even the fallback shader fails', async ({ page }) => {
    await open(page, 'no-preference');
    const result = await page.evaluate(() => {
      const bake = () => window.renderCubeFaces({ weather: 'fair', time: 14 }, { size: 32 });
      const faces = bake();
      const lit = faces.some(c => c.getContext('2d')!.getImageData(0, 0, 32, 32).data
        .some((value, i) => i % 4 !== 3 && value > 0));
      const proto = WebGLRenderingContext.prototype;
      const original = proto.getShaderParameter;
      const failed: WebGLRenderingContext[] = [];
      proto.getShaderParameter = function (shader, name) {
        if (name === this.COMPILE_STATUS) { failed.push(this); return false; }
        return original.call(this, shader, name);
      };
      let message = '';
      try {
        bake();
      } catch (e) {
        message = (e as Error).message;
      } finally {
        proto.getShaderParameter = original;
      }
      return { count: faces.length, lit, message, released: failed[0]?.isContextLost() };
    });
    expect(result).toMatchObject({ count: 6, lit: true, released: true });
    expect(result.message).toMatch(/skybox face/);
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
