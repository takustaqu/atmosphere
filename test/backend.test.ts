import { describe, expect, it, vi } from 'vitest';
import { backend } from '../src/renderer.js';

const VERSION = 0x1f02, RENDERER = 0x1f01, UNMASKED = 0x9246;

/** as much of a context as the question reads: what it calls itself, its renderer's name, and the name the extension tells (null: withheld) */
function context(version: string, renderer: string, unmasked: string | null = null) {
  const getExtension = vi.fn((name: string) => (name === 'WEBGL_debug_renderer_info' && unmasked !== null ? { UNMASKED_RENDERER_WEBGL: UNMASKED } : null));
  const gl = { VERSION, RENDERER, getParameter: (p: number) => (p === VERSION ? version : p === RENDERER ? renderer : p === UNMASKED ? unmasked : null), getExtension };
  return { gl: gl as unknown as WebGLRenderingContext, getExtension };
}

const CHROMIUM = 'WebGL 1.0 (OpenGL ES 2.0 Chromium)', MASKED = 'WebKit WebGL';

describe('backend', () => {
  it('is Chromium through Direct3D for Chrome or Edge on Windows', () => {
    for (const name of [
      'ANGLE (AMD, AMD Radeon(TM) 8060S Graphics (0x00001586) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    ]) expect(backend(context(CHROMIUM, MASKED, name).gl)).toEqual({ chromium: true, direct3d: true });
  });

  it('is Chromium through something else on another backend', () => {
    for (const name of [
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) OpenGL 4.5.0, OpenGL 4.5.0)',
    ]) expect(backend(context(CHROMIUM, MASKED, name).gl)).toEqual({ chromium: true, direct3d: false });
  });

  it('is not Direct3D where the name is withheld', () => {
    expect(backend(context(CHROMIUM, MASKED).gl)).toEqual({ chromium: true, direct3d: false });
  });

  it('reads Firefox\'s backend from the name it gives plainly, without asking for the extension', () => {
    const windows = context('WebGL 1.0', 'ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar', 'unasked');
    expect(backend(windows.gl)).toEqual({ chromium: false, direct3d: true });
    expect(windows.getExtension).not.toHaveBeenCalled();
    const mac = context('WebGL 1.0', 'Apple M1, or similar', 'unasked');
    expect(backend(mac.gl)).toEqual({ chromium: false, direct3d: false });
    expect(mac.getExtension).not.toHaveBeenCalled();
  });

  it('is neither for Safari', () => {
    expect(backend(context('WebGL 1.0 (OpenGL ES 2.0)', MASKED, 'Apple GPU').gl)).toEqual({ chromium: false, direct3d: false });
  });
});
