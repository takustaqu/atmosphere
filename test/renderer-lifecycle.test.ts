import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Atmosphere } from '../src/atmosphere.js';
import { AtmosphereRenderer } from '../src/renderer.js';
import { DEFAULT_CAMERA, resolveConditions } from '../src/state.js';
import { surface } from './renderer-surface.js';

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

describe('shader prefetch', () => {
  // Five independent features give 32 distinct programs without any extra passes.
  function forecast(bits: number) {
    const state = resolveConditions({
      time: 14, weather: 'clear', ground: bits & 1 ? 'sea' : undefined,
      celestial: { aurora: bits & 2 ? 0.75 : 0, milkyWay: bits & 4 ? 1 : 0 },
      particles: { contrails: bits & 8 ? 1 : 0 }, polarizer: bits & 16 ? 'strong' : undefined,
    });
    return { state, camera: DEFAULT_CAMERA, evolution: 0, seconds: bits };
  }
  // The visible frame omits backlighting. The whole-sky program follows it.
  const fair = resolveConditions({ time: 12, weather: 'fair' });
  const away = { yaw: fair.sunAzimuth + Math.PI, pitch: 0.1, fov: 0.4 };
  const initial = forecast(0).state;
  const sequence = Array.from({ length: 31 }, (_, i) => forecast(i + 1));
  function mounted(maxVariants?: number, start = initial) {
    const driver = surface(), onReady = vi.fn(), onLinked = vi.fn();
    const renderer = new AtmosphereRenderer(driver.canvas, { maxVariants, onReady, onLinked });
    renderer.prepare(start);
    vi.advanceTimersByTime(16);
    renderer.render(0, start);
    return { renderer, driver, onReady, onLinked, controller: new AbortController() };
  }

  it('does no prediction work without parallel compilation or after abort', async () => {
    const predict = vi.fn();
    function* states() { predict(); yield forecast(1); }
    for (const parallel of [false, true]) {
      const driver = surface({ parallel }), controller = new AbortController();
      const renderer = new AtmosphereRenderer(driver.canvas);
      if (parallel) controller.abort();
      await renderer.prefetchStates(states(), controller.signal);
      expect(driver.programs).toBe(0);
      renderer.dispose();
    }
    expect(predict).not.toHaveBeenCalled();
  });

  it('leaves the initial slot and ready notification to the renderer before its first frame', async () => {
    const driver = surface(), onReady = vi.fn(), onLinked = vi.fn();
    const renderer = new AtmosphereRenderer(driver.canvas, { onReady, onLinked });
    const done = renderer.prefetchStates([forecast(1)], new AbortController().signal);
    expect(driver.programs).toBe(0);
    await vi.advanceTimersByTimeAsync(48);
    await done;
    expect(driver.programs).toBe(2);
    expect(onReady).toHaveBeenCalledExactlyOnceWith(true);
    expect(onLinked).not.toHaveBeenCalled();
    renderer.dispose();
  });

  it('orders views by time ahead of secondary passes and restores a shared canvas binding', async () => {
    const { renderer, driver, controller, onReady, onLinked } = mounted();
    driver.bound = 99; // another renderer took over after our last draw
    const done = renderer.prefetchStates([
      forecast(4), { state: fair, camera: away, seconds: 0, evolution: 0 }, forecast(1), forecast(4),
    ], controller.signal);
    expect(driver.programs).toBe(3);
    expect(renderer.isSettled(initial)).toBe(true);
    await vi.advanceTimersByTimeAsync(48);
    await done;
    expect(driver.programs).toBe(5);
    expect(driver.bound).toBe(99);
    expect(driver.draws).toEqual([1]);
    expect(onReady).toHaveBeenCalledExactlyOnceWith(true);
    expect(onLinked).not.toHaveBeenCalled();
    renderer.render(1, fair, away);
    renderer.render(2, forecast(1).state);
    renderer.render(3, forecast(4).state);
    expect(driver.draws).toEqual([1, 2, 3, 4]);
    expect(driver.programs).toBe(5);
    renderer.dispose();
  });

  it('continues the foreground queue while two predictions are blocked and promotes a live request', async () => {
    const { renderer, driver, controller, onLinked } = mounted();
    driver.held.add(2).add(3);
    const done = renderer.prefetchStates(sequence.slice(0, 3), controller.signal);
    renderer.prepare(fair, away);
    expect(driver.programs).toBe(4);
    await vi.advanceTimersByTimeAsync(32);
    expect(driver.programs).toBe(5);
    expect(renderer.isSettled(fair)).toBe(true);
    const sea = forecast(1).state;
    expect(renderer.isSettled(sea)).toBe(true);
    renderer.prepare(sea);
    expect(renderer.isSettled(sea)).toBe(false);
    onLinked.mockClear();
    driver.held.delete(2);
    await vi.advanceTimersByTimeAsync(16);
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(renderer.isSettled(sea)).toBe(true);
    expect(driver.programs).toBe(6);
    driver.held.clear();
    await vi.advanceTimersByTimeAsync(16);
    await done;
    expect(onLinked).toHaveBeenCalledTimes(1);
    renderer.dispose();
  });

  it.each(['abort', 'dispose', 'restore'])('drops later submissions on %s', async action => {
    const { renderer, driver, controller, onLinked } = mounted();
    driver.held.add(2).add(3);
    const done = renderer.prefetchStates(sequence, controller.signal);
    expect(driver.programs).toBe(3);
    if (action === 'dispose') renderer.dispose();
    if (action === 'abort') controller.abort();
    if (action === 'restore') {
      driver.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      driver.canvas.dispatchEvent(new Event('webglcontextrestored'));
      renderer.prepare(initial);
    }
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(driver.programs).toBe(action === 'restore' ? 4 : 3);
    expect(onLinked).not.toHaveBeenCalled();
    if (action === 'restore') expect(driver.bound).toBe(4);
    if (action !== 'dispose') renderer.dispose();
  });

  it('stops consuming a long prediction at the next yield after cancellation', async () => {
    const { renderer, driver, controller } = mounted();
    const next = vi.fn();
    function* states() {
      vi.advanceTimersByTime(5);
      yield forecast(1);
      next();
      yield forecast(2);
    }
    const done = renderer.prefetchStates(states(), controller.signal);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(next).not.toHaveBeenCalled();
    expect(driver.programs).toBe(1);
    renderer.dispose();
  });

  it('lets a live frame retry even a failed prediction of the bare program', async () => {
    const { renderer, driver, controller, onReady, onLinked } = mounted(8, forecast(1).state);
    driver.failed.add(2);
    const done = renderer.prefetchStates([forecast(0)], controller.signal);
    await vi.advanceTimersByTimeAsync(16);
    await done;
    expect(renderer.ready).toBe(true);
    expect(onReady).toHaveBeenCalledExactlyOnceWith(true);
    expect(onLinked).not.toHaveBeenCalled();
    renderer.prepare(initial);
    await vi.advanceTimersByTimeAsync(16);
    renderer.render(1, initial);
    expect(driver.draws.at(-1)).toBe(3);
    renderer.dispose();
  });

  it.each([[undefined, 8], [1, 8], [12, 12], [24, 24], [100, 24]])(
    'fills only free slots with maxVariants %s and evicts an unused prediction first', async (limit, expected) => {
      const { renderer, driver, controller } = mounted(limit);
      const done = renderer.prefetchStates(sequence, controller.signal);
      await vi.advanceTimersByTimeAsync(400);
      await done;
      expect(driver.programs).toBe(expected);
      expect(driver.deleted).toEqual([]);
      renderer.render(1, forecast(1).state);
      renderer.render(2, initial);
      await renderer.prefetchStates([forecast(31)], controller.signal);
      expect(driver.programs).toBe(expected);
      renderer.prepare(forecast(31).state);
      expect(driver.deleted).toHaveLength(1);
      expect(driver.deleted[0]).toBeGreaterThan(2);
      renderer.dispose();
    },
  );

  it('releases a pending prediction for a live link and stops waiting on the evicted program', async () => {
    const { renderer, driver, controller } = mounted();
    for (const { state } of sequence.slice(0, 6)) renderer.prepare(state);
    vi.advanceTimersByTime(16);
    driver.held.add(8).add(9);
    const done = renderer.prefetchStates([forecast(7)], controller.signal);
    renderer.prepare(forecast(8).state);
    await done;
    expect(driver.deleted).toEqual([8]);
    expect(driver.programs).toBe(9);
    expect(renderer.isSettled(forecast(8).state)).toBe(false);
    renderer.dispose();
  });

  it('recovers the cap after a burst of live requests without deleting active links', () => {
    const driver = surface(), renderer = new AtmosphereRenderer(driver.canvas);
    for (const { state } of sequence.slice(0, 10)) renderer.prepare(state);
    expect(driver.deleted).toEqual([]);
    expect(driver.programs).toBe(10);
    vi.advanceTimersByTime(16);
    expect(driver.deleted).toHaveLength(2);
    renderer.render(1, forecast(10).state);
    expect(driver.draws.at(-1)).toBe(10);
    renderer.dispose();
  });
});
