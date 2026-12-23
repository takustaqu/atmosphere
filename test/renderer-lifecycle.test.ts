import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Atmosphere } from '../src/atmosphere.js';
import { AtmosphereRenderer } from '../src/renderer.js';
import { resolveConditions } from '../src/state.js';

// Keep the real poll, program selection and redraw callbacks. Only the driver
// is simulated: a slow storm links just after its temporary first paint.
function surface({ parallel = true, slowStorm = false } = {}) {
  const started = performance.now(), completion = 0x91b1;
  const draws: number[] = [], shares: number[] = [];
  let programs = 0, bound = 0;
  const gl = new Proxy<Record<string, unknown>>({
    getExtension: (name: string) => parallel && name === 'KHR_parallel_shader_compile'
      ? { COMPLETION_STATUS_KHR: completion } : null,
    createProgram: () => ++programs,
    getShaderParameter: () => true,
    getProgramParameter: (program: number, key: number) =>
      key !== completion || !slowStorm || performance.now() - started >= (program === 1 ? 560 : 448),
    useProgram: (program: number) => { bound = program; },
    getUniformLocation: (_: number, name: string) => name === 'u_xfade' ? {} : null,
    uniform1f: (_: unknown, share: number) => shares.push(share),
    checkFramebufferStatus: () => 1,
    drawArrays: () => draws.push(bound),
  }, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key.startsWith('create')) return () => ({});
      if (/^[A-Z_0-9]+$/.test(key)) return 1;
      return () => {};
    },
  });
  const canvas = Object.assign(new EventTarget(), {
    width: 320, height: 200, clientWidth: 320, clientHeight: 200, getContext: () => gl,
  }) as unknown as HTMLCanvasElement;
  return { canvas, draws, shares };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.advanceTimersByTime(1000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a storm linking just after first paint', () => {
  const storm = { time: 14, weather: 'thunderstorm' } as const;

  function runningStorm() {
    let tick: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { tick = f; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { canvas, shares } = surface({ slowStorm: true });
    const sky = new Atmosphere(canvas, storm);
    const frame = (ms: number) => { vi.advanceTimersByTime(ms); tick(performance.now()); };
    return { frame, sky, shares };
  }

  it.each(['jump', 'reduced motion'] as const)('draws the complete still frame with %s', async mode => {
    const { canvas, draws, shares } = surface({ slowStorm: true });
    const reduced = mode === 'reduced motion';
    vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
    const onSettled = vi.fn();
    const sky = new Atmosphere(canvas, { ...storm, autoStart: reduced, lightProbe: reduced, onSettled });
    if (!reduced) sky.jump();
    const waiting = sky.whenSettled();
    vi.advanceTimersByTime(448);
    expect(draws.at(-1)).toBe(2);
    expect(sky.settled).toBe(false);
    vi.advanceTimersByTime(112);
    expect(draws.at(-1)).toBe(1);
    expect(shares).toEqual([0, 0]); // zero means draw at full opacity
    expect(sky.settled).toBe(true);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
    await expect(waiting).resolves.toBe(true);
    sky.dispose();
  });

  it('still fades the tower in when driven by a render loop', () => {
    const { frame, sky, shares } = runningStorm();
    frame(448);
    frame(112);
    frame(600);
    expect(shares.at(-1)).toBeCloseTo(0.5);
    expect(sky.settled).toBe(false);
    frame(600);
    expect(shares.at(-1)).toBe(0);
    expect(sky.settled).toBe(true);
    sky.dispose();
  });

  it('retains the frame-gap heuristic for a renderer driven directly', () => {
    const { canvas, shares } = surface({ slowStorm: true });
    const renderer = new AtmosphereRenderer(canvas);
    const state = resolveConditions(storm);
    renderer.prepare(state);
    vi.advanceTimersByTime(448);
    renderer.render(0, state);
    vi.advanceTimersByTime(112);
    renderer.render(0.112, state);
    expect(shares.at(-1)).toBeGreaterThan(0);
    expect(renderer.isSettled(state)).toBe(false);
    renderer.dispose();
  });

  it('settles a pending fade if the loop is stopped mid-fade', async () => {
    const { frame, sky } = runningStorm();
    const waiting = sky.whenSettled();
    frame(448);
    frame(112);
    expect(sky.settled).toBe(false);
    sky.stop();
    expect(sky.settled).toBe(true);
    await expect(waiting).resolves.toBe(true);
    sky.dispose();
  });
});

describe('WebGL context restoration with no render loop', () => {
  it('cancels all old polls and resumes a link interrupted by context loss', async () => {
    const { canvas } = surface({ slowStorm: true });
    const sky = new Atmosphere(canvas, { autoStart: false, time: 14, weather: 'thunderstorm' });
    sky.jump();
    const waiting = sky.whenSettled();
    vi.advanceTimersByTime(416); // both the full and first-paint shaders are linking
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(200);
    expect(sky.ready).toBe(false);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    vi.advanceTimersByTime(100);
    expect(sky.settled).toBe(true);
    await expect(waiting).resolves.toBe(true);
    sky.dispose();
  });

  it.each([false, true])('resolves waiters registered during loss (parallel: %s)', async parallel => {
    const { canvas } = surface({ parallel });
    const onSettled = vi.fn();
    const sky = new Atmosphere(canvas, { autoStart: false, variants: false, onSettled });
    sky.jump();
    vi.advanceTimersByTime(50);
    expect(sky.settled).toBe(true);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(sky.settled).toBe(false);
    const resolved = vi.fn();
    void sky.whenSettled().then(resolved);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    vi.advanceTimersByTime(50);
    await Promise.resolve();
    expect(sky.settled).toBe(true);
    expect(resolved).toHaveBeenCalledExactlyOnceWith(true);
    expect(onSettled.mock.calls).toEqual([[true], [true]]);
    sky.dispose();
  });
});
