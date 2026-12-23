import { describe, expect, it } from 'vitest';
import { CACHE_BUILD, CACHE_COMP, FEATURE } from '../src/features.js';
import { fragSource } from '../src/shaders/variants.js';

/** what is put in front of the shader for a key: its directives and defines */
const preamble = (key: number, motion: boolean | 'passes') => {
  const src = fragSource(true, false, key, motion);
  return src.slice(0, src.indexOf('precision'));
};

describe('fragSource, for a tower behind other layers', () => {
  const key = FEATURE.CB | FEATURE.CBVOL | FEATURE.CLOUD_LAYERS;

  it('carries the cumulus block whether or not there is cumulus, but not under Direct3D', () => {
    expect(fragSource(true, false, key, false)).toContain('#define FEAT_CUMULUS\n');
    expect(fragSource(true, false, key, false, true)).not.toContain('#define FEAT_CUMULUS\n');
    expect(fragSource(true, false, key | FEATURE.CUMULUS, false, true)).toContain('#define FEAT_CUMULUS\n');
  });
});

describe("fragSource, for the sky cache's keyframe build", () => {
  const key = FEATURE.CUMULUS | FEATURE.CLOUD_LAYERS;

  it('writes the motion to a second target, which needs the extension named first', () => {
    const p = preamble(key | CACHE_BUILD, true);
    expect(p).toContain('#extension GL_EXT_draw_buffers : require');
    expect(p).toContain('#define FRAG_OUT gl_FragData[0]');
    expect(p).toContain('#define CACHE_MOTION');
    expect(p).not.toContain('CACHE_PASSES');
  });

  it('or in a pass of its own, as a program that writes one target', () => {
    const p = preamble(key | CACHE_BUILD, 'passes');
    expect(p).not.toContain('GL_EXT_draw_buffers');
    expect(p).toContain('#define FRAG_OUT gl_FragColor');
    expect(p).toContain('#define CACHE_MOTION');
    expect(p).toContain('#define CACHE_PASSES');
    // and the one line that writes a second target is fenced off then
    const body = fragSource(true, false, key | CACHE_BUILD, 'passes');
    expect(body.match(/gl_FragData\[1\]/g)).toHaveLength(1);
    expect(body).toMatch(/#ifdef CACHE_PASSES[^#]*u_cachePass > 0\.5[^#]*#else\s*gl_FragData\[1\]/);
  });

  it('or not at all', () => {
    const p = preamble(key | CACHE_BUILD, false);
    expect(p).toContain('#define FRAG_OUT gl_FragColor');
    expect(p).not.toContain('CACHE_MOTION');
    expect(p).not.toContain('CACHE_PASSES');
  });

  it('is the only program the way of writing it changes', () => {
    expect(fragSource(true, false, key | CACHE_COMP, 'passes')).toBe(fragSource(true, false, key | CACHE_COMP, true));
    for (const motion of [true, 'passes'] as const) {
      expect(fragSource(true, false, key, motion)).toBe(fragSource(true, false, key, false));
      expect(fragSource(true, true, key, motion)).toBe(fragSource(true, true, key, false));
    }
  });
});
