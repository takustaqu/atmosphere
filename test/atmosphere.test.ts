import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Atmosphere } from '../src/atmosphere.js';
import type { AtmosphereRenderer, RendererOptions } from '../src/renderer.js';

// The Atmosphere's bookkeeping round a renderer that does nothing: what gets
// drawn when there is no loop to draw it. A canvas here is only its numbers.

const { made, FakeRenderer, atStart } = vi.hoisted(() => {
  const made: InstanceType<typeof FakeRenderer>[] = [];
  // whether a renderer is made with its variant already linked (compile on the spot)
  const atStart = { linked: false };
  class FakeRenderer {
    available = true;
    ready = false;
    colorSpace = 'srgb';
    cloudScale = 1;
    rays = 0;
    cumulonimbus = 'auto';
    render = vi.fn();
    prepare = vi.fn();
    prefetchStates = vi.fn<AtmosphereRenderer['prefetchStates']>().mockResolvedValue(undefined);
    prepareCloudTargets = vi.fn<AtmosphereRenderer['prepareCloudTargets']>();
    setCloudTargetCache = vi.fn<AtmosphereRenderer['setCloudTargetCache']>();
    dispose = vi.fn();
    // what isSettled answers: flipped by the tests as variants start and land
    linked = atStart.linked;
    isSettled = vi.fn(() => this.available && this.linked);
    takeGpuTimes = (): { ms: number; pixels: number }[] => [];
    readonly canvas: HTMLCanvasElement;
    readonly opts: RendererOptions;
    constructor(canvas: HTMLCanvasElement, opts: FakeRenderer['opts']) {
      this.canvas = canvas;
      this.opts = opts;
      made.push(this);
    }
    resize(w: number, h: number) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }
  return { made, FakeRenderer, atStart };
});

vi.mock('../src/renderer.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/renderer.js')>(),
  AtmosphereRenderer: FakeRenderer,
}));

const sized = (w: number, h: number) =>
  ({ width: 0, height: 0, clientWidth: w, clientHeight: h }) as HTMLCanvasElement;

function mount(options: ConstructorParameters<typeof Atmosphere>[1], canvas = sized(640, 360)) {
  const sky = new Atmosphere(canvas, { resolutionScale: 1, ...options });
  return { sky, canvas, renderer: made[made.length - 1] };
}

function reduceMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches, addEventListener() {}, removeEventListener() {} }));
}

beforeEach(() => {
  made.length = 0;
  atStart.linked = false;
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  reduceMotion(false);
});

afterEach(() => vi.unstubAllGlobals());

it('paints the sunset into the new buffer on the frame that changes resolution', () => {
  const { sky, canvas, renderer } = mount({ adaptiveResolution: true });
  const pixels = canvas.width * canvas.height;
  renderer.takeGpuTimes = () => Array.from({ length: 12 }, () => ({ ms: 100, pixels }));
  let paintedPixels = 0;
  renderer.render.mockImplementation(() => { paintedPixels = canvas.width * canvas.height; });
  sky.jump({ time: 17.8, weather: 'fair', ground: 'sea' });
  expect(canvas.width * canvas.height).toBeLessThan(pixels);
  expect(paintedPixels).toBe(canvas.width * canvas.height);
});

describe('a still frame under reduced motion', () => {
  beforeEach(() => reduceMotion(true));

  it('is drawn again after a resize, which clears the canvas', () => {
    const { sky, canvas, renderer } = mount({});
    expect(renderer.render).toHaveBeenCalledTimes(1);
    (canvas as { clientWidth: number }).clientWidth = 800;
    sky.resize();
    expect(canvas.width).toBe(800);
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });

  it('is not drawn again when the size has not changed', () => {
    const { sky, renderer } = mount({});
    sky.resize();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it('is the same moment each time, so a redraw moves nothing', () => {
    const { sky, canvas, renderer } = mount({});
    const wind = sky.state.timeOfDay;
    const first = renderer.render.mock.calls[0];
    const windOff = first[3], evo = first[4], time = first[0];
    (canvas as { clientWidth: number }).clientWidth = 800;
    sky.resize();
    const again = renderer.render.mock.calls[1];
    expect(again[0]).toBe(time);
    expect(again[3]).toBe(windOff);
    expect(again[4]).toBe(evo);
    expect(sky.state.timeOfDay).toBe(wind);
  });

  it('is drawn again when the variant it needed has linked', () => {
    const { renderer } = mount({});
    renderer.opts.onLinked?.();
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });
});

describe('a jump() with no loop', () => {
  it('is drawn when the shader comes ready, though start() was never called', () => {
    const { sky, renderer } = mount({ autoStart: false });
    sky.jump();
    expect(renderer.render).toHaveBeenCalledTimes(1);   // too early: this one draws nothing
    renderer.opts.onReady?.(true);
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });

  it('stays up through a resize', () => {
    const { sky, canvas, renderer } = mount({ autoStart: false });
    sky.jump();
    (canvas as { clientHeight: number }).clientHeight = 500;
    sky.resize();
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });

  it('is forgotten by stop()', () => {
    const { sky, canvas, renderer } = mount({ autoStart: false });
    sky.jump();
    sky.stop();
    renderer.opts.onReady?.(true);
    (canvas as { clientWidth: number }).clientWidth = 800;
    sky.resize();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });
});

describe('with nothing asked for', () => {
  it('draws nothing when the shader comes ready or the canvas resizes', () => {
    const { sky, canvas, renderer } = mount({ autoStart: false });
    renderer.opts.onReady?.(true);
    renderer.opts.onLinked?.();
    (canvas as { clientWidth: number }).clientWidth = 800;
    sky.resize();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('still tells the caller the shader is ready', () => {
    const onReady = vi.fn();
    const { renderer } = mount({ autoStart: false, onReady });
    renderer.opts.onReady?.(true);
    expect(onReady).toHaveBeenCalledWith(true);
  });
});

describe('a running loop', () => {
  it('is left to its next tick', () => {
    const { sky, canvas, renderer } = mount({});
    sky.jump();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    renderer.opts.onReady?.(true);
    renderer.opts.onLinked?.();
    (canvas as { clientWidth: number }).clientWidth = 800;
    sky.resize();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });
});

describe('out of view', () => {
  let tick: (t: number) => void;
  let seen: ((entries: { isIntersecting: boolean }[]) => void) | null;
  let watching: boolean;
  const inDocument = () => ({ ...sized(640, 360), isConnected: true }) as HTMLCanvasElement;
  const view = (isIntersecting: boolean) => seen?.([{ isIntersecting }]);

  beforeEach(() => {
    seen = null;
    watching = false;
    vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => { tick = f; return 1; });
    vi.stubGlobal('IntersectionObserver', class {
      constructor(f: typeof seen) { seen = f; }
      observe() { watching = true; }
      disconnect() { watching = false; }
    });
  });

  it('draws nothing, and draws again on the way back without waiting for a tick', () => {
    const { renderer } = mount({ fps: 60 }, inDocument());
    tick(100);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    view(false);
    tick(200);
    tick(300);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    view(true);
    expect(renderer.render).toHaveBeenCalledTimes(2);
    tick(400);
    expect(renderer.render).toHaveBeenCalledTimes(3);
  });

  it('goes on with the clocks, so the sky comes back where it would have been', () => {
    const { sky, renderer } = mount({ fps: 60 }, inDocument());
    const before = sky.state;
    tick(1000);
    const evo = renderer.render.mock.calls[0][4];
    view(false);
    for (let t = 1100; t < 3000; t += 100) tick(t);
    view(true);
    expect(renderer.render.mock.calls[1][4]).toBeGreaterThan(evo + 0.05);
    expect(sky.state.timeOfDay).toBeCloseTo(before.timeOfDay);
  });

  it('still draws what it is asked to with no loop running', () => {
    const { sky, renderer } = mount({ autoStart: false }, inDocument());
    view(false);
    sky.jump();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it('does not draw on the way back with the loop stopped', () => {
    const { sky, renderer } = mount({ autoStart: false }, inDocument());
    sky.start();
    sky.stop();
    view(false);
    view(true);
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('draws on a canvas outside the document, which never intersects anything', () => {
    const { renderer } = mount({ fps: 60 });
    view(false);
    tick(100);
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it('draws on under pauseOffscreen: false, watching nothing', () => {
    const { renderer } = mount({ fps: 60, pauseOffscreen: false }, inDocument());
    expect(watching).toBe(false);
    tick(100);
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it('stops watching when disposed', () => {
    const { sky } = mount({}, inDocument());
    expect(watching).toBe(true);
    sky.dispose();
    expect(watching).toBe(false);
  });
});

describe('settling', () => {
  let tick: (t: number) => void;
  let now = 0;
  const frame = () => tick((now += 100));

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => { tick = f; return 1; });
  });

  /** a set() that needs a variant the renderer has not got */
  const needsNew = (renderer: InstanceType<typeof FakeRenderer>) =>
    renderer.prepare.mockImplementation(() => { renderer.linked = false; });
  /** the variant landing */
  const link = (renderer: InstanceType<typeof FakeRenderer>) => { renderer.linked = true; renderer.opts.onLinked?.(); };

  it.each(['cloudScale', 'rays'] as const)('prepares %s before the next tick', async setting => {
    const { sky, renderer } = mount({ cloudScale: 1 });
    link(renderer);
    frame();
    needsNew(renderer);
    sky[setting] = 0.5;
    expect(sky.settled).toBe(false);
    const waiting = sky.whenSettled();
    link(renderer);
    frame();
    await expect(waiting).resolves.toBe(true);
  });

  it('settles if stopped between linking and the next tick', async () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ onSettled });
    const waiting = sky.whenSettled();
    link(renderer);
    expect(sky.settled).toBe(false);
    sky.stop();
    expect(sky.settled).toBe(true);
    await expect(waiting).resolves.toBe(true);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('resolves false if disposed between linking and the next tick', async () => {
    const { sky, renderer } = mount({});
    const waiting = sky.whenSettled();
    link(renderer);
    sky.dispose();
    await expect(waiting).resolves.toBe(false);
  });

  it('keeps waiters registered by onSettled for the next target', async () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ autoStart: false, onSettled });
    const next = vi.fn();
    onSettled.mockImplementationOnce(() => {
      needsNew(renderer);
      sky.set({ ground: 'sea' });
      void sky.whenSettled().then(next);
    });
    const first = sky.whenSettled();
    link(renderer);
    await expect(first).resolves.toBe(true);
    expect(next).not.toHaveBeenCalled();
    link(renderer);
    await Promise.resolve();
    expect(next).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('says so once the first variant is in and has been drawn', async () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ fps: 60, onSettled });
    expect(sky.settled).toBe(false);
    renderer.linked = true;
    renderer.ready = true;
    renderer.opts.onReady?.(true);
    // (the loop draws it on its next tick, and says so then)
    expect(onSettled).not.toHaveBeenCalled();
    frame();
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
    expect(sky.settled).toBe(true);
    await expect(sky.whenSettled()).resolves.toBe(true);
    frame();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('goes unsettled on a set() that needs a new variant, and settles again once it is in', async () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ fps: 60, onSettled });
    link(renderer);
    frame();
    expect(onSettled).toHaveBeenCalledTimes(1);

    needsNew(renderer);
    sky.set({ weather: 'rain' });
    expect(sky.settled).toBe(false);
    const waiting = sky.whenSettled();
    frame();
    frame();
    expect(onSettled).toHaveBeenCalledTimes(1);
    link(renderer);
    frame();
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(onSettled).toHaveBeenLastCalledWith(true);
    await expect(waiting).resolves.toBe(true);
  });

  it('says nothing for a set() that needs no new variant', () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ fps: 60, onSettled });
    link(renderer);
    frame();
    sky.set({ time: 15 });
    frame();
    expect(sky.settled).toBe(true);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('settles as soon as the variant lands with no loop to draw it', () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ autoStart: false, onSettled });
    needsNew(renderer);
    sky.set({ weather: 'rain' });
    link(renderer);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('draws a still frame again before it says so, under reduced motion', () => {
    reduceMotion(true);
    const onSettled = vi.fn(() => expect(renderer.render).toHaveBeenCalledTimes(2));
    const { sky, renderer } = mount({ onSettled });
    expect(renderer.render).toHaveBeenCalledTimes(1);
    link(renderer);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(sky.settled).toBe(true);
  });

  it('is settled from the start where the shader compiles on the spot', async () => {
    const onSettled = vi.fn();
    atStart.linked = true;
    const { sky } = mount({ autoStart: false, onSettled });
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
    await expect(sky.whenSettled()).resolves.toBe(true);
  });

  it('says false, and lets the waiters go, when the sky will never draw', async () => {
    const onSettled = vi.fn();
    const { sky, renderer } = mount({ fps: 60, onSettled });
    const waiting = sky.whenSettled();
    renderer.available = false;
    renderer.opts.onReady?.(false);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
    await expect(waiting).resolves.toBe(false);
    await expect(sky.whenSettled()).resolves.toBe(false);
    expect(sky.settled).toBe(false);
  });

  it('lets the waiters go when disposed first', async () => {
    const { sky } = mount({ fps: 60 });
    const waiting = sky.whenSettled();
    sky.dispose();
    await expect(waiting).resolves.toBe(false);
  });
});

it('keeps the current camera for undefined fields in a partial update', () => {
  const { sky } = mount({ camera: { yaw: 1, pitch: 0.2, fov: 1.2 } });
  sky.set({ camera: { yaw: undefined, pitch: 0, fov: undefined } });
  expect(sky.camera).toEqual({ yaw: 1, pitch: 0, fov: 1.2 });
  sky.jump({ camera: { yaw: 0, pitch: undefined } });
  expect(sky.camera).toEqual({ yaw: 0, pitch: 0, fov: 1.2 });
});

describe('prefetching future frames', () => {
  it('starts every branch with the same camera, weather and evolution without touching the live sky', async () => {
    const { sky, renderer } = mount({
      autoStart: false, time: 8, weather: 'clear', camera: { yaw: 1, pitch: 0.1 }, maxVariants: 24,
    });
    const before = sky.state, view = sky.camera;
    const signal = new AbortController().signal;
    const samples: number[][] = [];
    renderer.prefetchStates.mockImplementation(async (states, passed) => {
      expect(passed).toBe(signal);
      for (const { seconds, state, camera, evolution } of states) {
        samples.push([seconds, state.timeOfDay, state.rain, camera.yaw, camera.pitch, evolution]);
      }
    });
    await sky.prefetchFrames([
      { seconds: 10, conditions: { weather: 'rain', time: 16, camera: { yaw: 2 } } },
      { seconds: 11, conditions: { camera: { yaw: undefined, pitch: 0.2 } } },
    ], signal, [[{ seconds: 10, conditions: { camera: { pitch: 0 } } }]]);
    const phase = samples[0][5];
    expect(samples[0].slice(3)).toEqual([2, 0.1, phase]);
    expect(samples.some(([t, hour, rain]) => t > 10 && t < 11 && hour > 8 && hour < 16 && rain > 0)).toBe(true);
    expect(samples.at(-3)!.slice(3, 5)).toEqual([2, 0.2]);
    expect(samples.at(-3)![5]).toBeGreaterThan(phase);
    expect(samples.at(-2)).toEqual([10, 8, 0, 1, 0, phase]);
    expect(samples.at(-1)).toEqual([10, 8, 0, 1, 0, phase]);
    expect(renderer.opts.maxVariants).toBe(24);
    expect(renderer.prepare).toHaveBeenCalledTimes(1);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(sky.state).toEqual(before);
    expect(sky.camera).toEqual(view);
    sky.jump();
    expect(sky.state.timeOfDay).toBe(8);
    expect(sky.state.rain).toBe(0);
    sky.dispose();
  });

  it('isolates the next branch from live changes during a yield and skips invalid timestamps', async () => {
    const { sky, renderer } = mount({ autoStart: false, time: 8, weather: 'clear' });
    const samples: number[] = [];
    renderer.prefetchStates.mockImplementation(async states => {
      for (const { state } of states) {
        samples.push(state.timeOfDay);
        if (samples.length === 1) sky.jump({ time: 19, weather: 'snow' });
      }
    });
    await sky.prefetchFrames([
      { seconds: NaN, conditions: { time: 12 } },
      { seconds: 2, conditions: { time: 15 } },
      { seconds: 1, conditions: { time: 13 } },
    ], new AbortController().signal, [[{ seconds: 0, conditions: {} }]]);
    expect(samples).toEqual([15, 8, 8, 8]);
    expect(sky.state.timeOfDay).toBe(19);
    sky.dispose();
  });

  it('can stop in a transition and makes progress even at very large timestamps', async () => {
    const { sky, renderer } = mount({ autoStart: false });
    const controller = new AbortController();
    let count = 0;
    renderer.prefetchStates.mockImplementation(async states => {
      for (const { seconds } of states) {
        expect(Number.isFinite(seconds)).toBe(true);
        if (++count === 4) controller.abort();
      }
    });
    await sky.prefetchFrames([
      { seconds: 1e16, conditions: {} }, { seconds: 1e16 + 2, conditions: { time: 16 } },
    ], controller.signal);
    expect(count).toBe(4);
    sky.dispose();
  });
});

it('reserves cloud sizes using the two rounding steps of a draw, without resizing', () => {
  const onCloudTarget = vi.fn();
  const { sky, canvas, renderer } = mount({ autoStart: false, cloudTargetCacheBytes: 800000, onCloudTarget }, sized(641, 361));
  renderer.cloudScale = 0.5;
  expect(renderer.opts).toMatchObject({ cloudTargetCacheBytes: 800000, onCloudTarget });
  sky.prepareCloudTargets([0, Infinity, NaN, -1, 0.8]);
  expect(renderer.prepareCloudTargets).toHaveBeenCalledWith([[257, 145]]);
  expect([canvas.width, canvas.height]).toEqual([641, 361]);
  expect(renderer.render).not.toHaveBeenCalled();
  sky.setCloudTargetCache(0);
  expect(renderer.setCloudTargetCache).toHaveBeenCalledWith(0, undefined);
  sky.dispose();
});

it('accepts immutable initialization options when changing the spare budget', () => {
  const options = Object.freeze({ autoStart: false, cloudTargetCacheBytes: 1234 });
  const sky = new Atmosphere(sized(640, 360), options);
  const renderer = made.at(-1)!;
  const onChange = vi.fn();
  sky.setCloudTargetCache(0, onChange);
  expect(renderer.setCloudTargetCache).toHaveBeenCalledWith(0, onChange);
  expect(options.cloudTargetCacheBytes).toBe(1234);
  sky.dispose();
});

it('can recover adaptive resolution after both axes round on a thin canvas', () => {
  vi.useFakeTimers();
  try {
    const { sky, renderer, canvas } = mount({ adaptiveResolution: { budget: 10 } }, sized(176, 25));
    let ms = 80;
    renderer.takeGpuTimes = () => Array.from({ length: 16 }, () => ({ ms, pixels: canvas.width * canvas.height }));
    sky.jump();
    expect([canvas.width, canvas.height]).toEqual([88, 13]);
    ms = 1;
    for (let i = 0; i < 16; i++) {
      vi.advanceTimersByTime(10000);
      sky.jump();
    }
    expect([canvas.width, canvas.height]).toEqual([176, 25]);
    sky.dispose();
  } finally {
    vi.useRealTimers();
  }
});
