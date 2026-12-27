import { describe, expect, it, vi } from 'vitest';
import { AtmosphereRenderer, type CloudTargetEvent } from '../src/renderer.js';
import { resolveConditions } from '../src/state.js';

// Exercise the real split pass, including its first use of a reserved target.
// The simulated WebGL context tracks each texture unit independently.
const sky = resolveConditions({ weather: { clouds: { cumulus: 0.5 } } });
const bytes = (w: number) => w * 60 * 8;
function surface(budget?: number) {
  const events: CloudTargetEvent[] = [];
  const textures = new Map<number, object | null>();
  let unit = 0, fbo: object | null = null;
  const gl = {
    TEXTURE0: 0, TEXTURE1: 1, TEXTURE2: 2, TEXTURE3: 3,
    MAX_TEXTURE_SIZE: 100, TEXTURE_BINDING_2D: 101, FRAMEBUFFER_BINDING: 102,
    FRAMEBUFFER_COMPLETE: 1,
    getExtension: (name: string) => name.startsWith('OES_texture_half_float') ? { HALF_FLOAT_OES: 2 } : null,
    getParameter: vi.fn((key: number) => key === 100 ? 4096 : key === 101 ? textures.get(unit) : fbo),
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    getUniformLocation: () => null,
    createTexture: vi.fn((): object | null => ({})),
    createFramebuffer: vi.fn((): object | null => ({})),
    deleteTexture: vi.fn(),
    deleteFramebuffer: vi.fn(),
    activeTexture: (n: number) => { unit = n; },
    bindTexture: (_: number, tex: object | null) => { textures.set(unit, tex); },
    bindFramebuffer: (_: number, target: object | null) => { fbo = target; },
    checkFramebufferStatus: vi.fn(() => 1),
    texImage2D: vi.fn(),
    viewport: vi.fn(),
    drawArrays: vi.fn(() => fbo),
  };
  const driver = new Proxy<Record<string, unknown>>(gl, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key.startsWith('create')) return () => ({});
      if (/^[A-Z_0-9]+$/.test(key)) return 1;
      return () => {};
    },
  });
  const canvas = Object.assign(new EventTarget(), {
    width: 320, height: 120, getContext: () => driver,
  }) as unknown as HTMLCanvasElement;
  const renderer = new AtmosphereRenderer(canvas, {
    compile: 'sync', cloudScale: 0.5, cloudTargetCacheBytes: budget, onCloudTarget: e => events.push(e),
  });
  gl.texImage2D.mockClear(); // Ignore the renderer's noise textures.
  const draw = (width: number) => {
    renderer.resize(width * 2, 120);
    renderer.render(0, sky);
  };
  const bindings = () => ({ unit, texture: textures.get(unit), fbo, clouds: textures.get(1) });
  return { renderer, gl, canvas, bindings, events, draw };
}

describe('cloud targets', () => {
  it.each(['dispose', 'disable'])('honors %s from an eviction listener during reservation', action => {
    const { renderer, gl } = surface();
    renderer.setCloudTargetCache(bytes(180), event => {
      if (event.action !== 'evict') return;
      if (action === 'dispose') renderer.dispose();
      else renderer.setCloudTargetCache(0);
    });
    renderer.prepareCloudTargets([[120, 60]]);
    renderer.prepareCloudTargets([[180, 60]]);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    renderer.dispose();
    expect(gl.deleteTexture.mock.calls.length).toBe(gl.createTexture.mock.calls.length);
    expect(gl.deleteFramebuffer.mock.calls.length).toBe(gl.createFramebuffer.mock.calls.length);
  });

  it('finishes both passes before notifying a listener that disposes the renderer', () => {
    const { renderer, gl, draw } = surface();
    renderer.setCloudTargetCache(bytes(180), event => {
      if (event.action === 'allocate') {
        expect(gl.drawArrays).toHaveBeenCalledTimes(2);
        renderer.dispose();
      }
    });
    draw(160);
    expect(renderer.available).toBe(false);
    expect(gl.deleteTexture.mock.calls.length).toBe(gl.createTexture.mock.calls.length);
  });

  it.each([undefined, 0, -1, NaN, Infinity])('keeps no spare on budget %s', budget => {
    const { renderer, draw, gl, events } = surface(budget);
    draw(160);
    renderer.prepareCloudTargets([[120, 60]]);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    draw(120);
    draw(160);
    expect(gl.texImage2D).toHaveBeenCalledTimes(3);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(2);
    expect(events.every(e => !e.cachedBytes && !e.budgetBytes)).toBe(true);
    renderer.dispose();
  });

  it('reserves the last eligible size without disturbing a larger active target or shared GL state', () => {
    const { renderer, draw, gl, canvas, events, bindings } = surface(bytes(120));
    draw(160);
    gl.activeTexture(7);
    gl.bindTexture(1, {});
    gl.bindFramebuffer(1, {});
    const before = bindings(), viewports = gl.viewport.mock.calls.length, draws = gl.drawArrays.mock.calls.length;
    renderer.prepareCloudTargets([[90, 60], [120, 60], [121, 60], [0, 1], [1.5, 2], [NaN, 2], [4097, 1]]);
    renderer.prepareCloudTargets([[120, 60]]);
    expect(events.at(-1)).toEqual({
      action: 'allocate', width: 120, height: 60, bytes: bytes(120), cachedBytes: bytes(120), budgetBytes: bytes(120),
    });
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(gl.deleteFramebuffer).not.toHaveBeenCalled();
    expect(gl.viewport).toHaveBeenCalledTimes(viewports);
    expect(gl.drawArrays).toHaveBeenCalledTimes(draws);
    expect([canvas.width, canvas.height]).toEqual([320, 120]);
    expect(bindings().unit).toBe(before.unit);
    expect(bindings().texture).toBe(before.texture);
    expect(bindings().fbo).toBe(before.fbo);
    expect(bindings().clouds).toBe(before.clouds);
    draw(160);
    expect(bindings().clouds).toBe(before.clouds);
    draw(120);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(events.map(e => e.action)).toEqual(['allocate', 'use', 'allocate', 'evict', 'reuse', 'use']);
    renderer.dispose();
  });

  it('swaps two targets without reallocating or repeating first-use notifications', () => {
    const { renderer, draw, gl, events, bindings } = surface(bytes(160));
    draw(160);
    const first = bindings().clouds;
    renderer.prepareCloudTargets([[160, 60]]);
    draw(120);
    const second = bindings().clouds;
    expect(second).not.toBe(first);
    draw(160);
    expect(bindings().clouds).toBe(first);
    expect(events.at(-1)).toMatchObject({ action: 'reuse', width: 160, cachedBytes: bytes(120) });
    draw(120);
    expect(bindings().clouds).toBe(second);
    expect(events.map(e => e.action)).toEqual(['allocate', 'use', 'allocate', 'use', 'reuse', 'reuse']);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(2);
    expect(gl.getParameter).not.toHaveBeenCalled();
    draw(100);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    expect(gl.deleteTexture.mock.calls[0][0]).toBe(first);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
    expect(events.at(-1)?.cachedBytes).toBe(bytes(120));
    renderer.dispose();
  });

  it('reserves before the first frame and releases the superseded reservation', () => {
    const { renderer, draw, gl, events } = surface(bytes(160));
    renderer.prepareCloudTargets([[120, 60]]);
    renderer.prepareCloudTargets([[160, 60]]);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
    expect(gl.drawArrays).not.toHaveBeenCalled();
    draw(160);
    expect(events.map(e => e.action)).toEqual(['allocate', 'evict', 'allocate', 'reuse', 'use']);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(2);
    expect(events.at(-1)?.cachedBytes).toBe(0);
    renderer.dispose();
  });

  it('caps the budget at 64 MiB, then evicts only the spare and replaces the listener', () => {
    const { renderer, draw, gl, events, bindings } = surface(Number.MAX_VALUE);
    draw(160);
    const active = bindings().clouds;
    renderer.prepareCloudTargets([[120, 60]]);
    expect(events.at(-1)?.budgetBytes).toBe(64 * 1024 * 1024);
    const changed = vi.fn();
    renderer.setCloudTargetCache(bytes(120) - 0.1, changed);
    expect(changed).toHaveBeenCalledExactlyOnceWith({
      action: 'evict', width: 120, height: 60, bytes: bytes(120), cachedBytes: 0, budgetBytes: bytes(120) - 1,
    });
    draw(160);
    expect(bindings().clouds).toBe(active);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
    renderer.setCloudTargetCache(0);
    draw(120);
    expect(gl.texImage2D).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(3);
    renderer.dispose();
  });

  it.each(['texture', 'framebuffer', 'incomplete'])('keeps the active pass on a failed reservation (%s)', failure => {
    const { renderer, draw, gl, events, bindings } = surface(bytes(160));
    draw(160);
    const active = bindings().clouds;
    if (failure === 'texture') gl.createTexture.mockReturnValueOnce(null);
    if (failure === 'framebuffer') gl.createFramebuffer.mockReturnValueOnce(null);
    if (failure === 'incomplete') gl.checkFramebufferStatus.mockReturnValueOnce(0);
    gl.activeTexture(7);
    gl.bindTexture(1, {});
    gl.bindFramebuffer(1, {});
    const before = bindings();
    renderer.prepareCloudTargets([[120, 60]]);
    expect(bindings().texture).toBe(before.texture);
    expect(bindings().fbo).toBe(before.fbo);
    expect(events.at(-1)).toMatchObject({ action: 'failed', width: 120, cachedBytes: 0 });
    expect(gl.deleteTexture).toHaveBeenCalledTimes(failure === 'texture' ? 0 : 1);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(failure === 'framebuffer' ? 0 : 1);
    draw(160);
    expect(renderer.cloudScale).toBe(0.5);
    expect(bindings().clouds).toBe(active);
    renderer.dispose();
  });

  it.each([true, false])('retries a draw once after freeing the spare (retry succeeds %s)', success => {
    const { renderer, draw, gl, events } = surface(bytes(160));
    draw(160);
    gl.checkFramebufferStatus.mockReturnValueOnce(0).mockReturnValueOnce(success ? 1 : 0);
    draw(120);
    expect(events.at(-1)).toMatchObject({ action: success ? 'use' : 'failed', width: 120, cachedBytes: 0 });
    expect(renderer.cloudScale).toBe(success ? 0.5 : 1);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(success ? 2 : 3);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(success ? 2 : 3);
    draw(120);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(3);
    renderer.dispose();
  });

  it('falls back without half floats and checks support again on a fresh context', () => {
    const { renderer, canvas, draw, gl, events } = surface(bytes(160));
    const extensions = gl.getExtension;
    gl.getExtension = () => null;
    renderer.prepareCloudTargets([[160, 60]]);
    expect(renderer.cloudScale).toBe(0.5); // A reservation cannot disable the split pass.
    draw(160);
    expect(renderer.cloudScale).toBe(1);
    expect(gl.checkFramebufferStatus).not.toHaveBeenCalled();
    expect(events.map(e => e.action)).toEqual(['failed', 'failed']);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    gl.getExtension = extensions;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    draw(160);
    expect(renderer.cloudScale).toBe(0.5);
    expect(events.at(-1)?.action).toBe('use');
    renderer.dispose();
  });

  it('forgets both handles on loss and draws into fresh targets on restoration', () => {
    const { renderer, canvas, draw, gl, events, bindings } = surface(bytes(160));
    draw(160);
    const first = bindings().clouds;
    draw(120);
    const second = bindings().clouds;
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(events.at(-1)).toMatchObject({ action: 'clear', bytes: 0, cachedBytes: 0 });
    expect(gl.deleteFramebuffer).not.toHaveBeenCalled();
    renderer.prepareCloudTargets([[120, 60]]);
    draw(160);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(2);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    draw(160);
    expect(bindings().clouds).not.toBe(first);
    draw(120);
    expect(bindings().clouds).not.toBe(second);
    expect(gl.checkFramebufferStatus).toHaveBeenCalledTimes(4);
    renderer.dispose();
    renderer.dispose();
    renderer.prepareCloudTargets([[100, 60]]);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(2);
    expect(events.filter(e => e.action === 'clear')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ action: 'clear', cachedBytes: 0 });
  });
});
