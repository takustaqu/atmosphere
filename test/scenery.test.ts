import { expect, it } from 'vitest';
import { StateAnimator } from '../src/animator.js';
import { FEATURE, featureKey } from '../src/features.js';
import { resolveConditions } from '../src/state.js';
import type { SceneryInput } from '../src/scenery.js';

it('places a new light at its bearing, crosses north, then fades out its shader block', () => {
  const clear = resolveConditions({});
  const animator = new StateAnimator(clear, { tau: 1 });
  const lightAt = (azimuth: number) => resolveConditions({ scenery: { lights: [{ azimuth }] } });
  const first = lightAt(-0.1);
  animator.step(first, 0.5);
  expect(animator.current.scenery!.lights[0].azimuth).toBe(-0.1);
  expect(animator.current.scenery!.lights[0].strength).toBeLessThan(1);
  expect(first.scenery!.lights[0].strength).toBe(1);
  animator.step(lightAt(0.1), Math.log(2));
  expect(animator.current.scenery!.lights[0].azimuth).toBeCloseTo(0);
  animator.step(clear, 0.5);
  expect(featureKey(animator.current) & FEATURE.SCENERY).toBeTruthy();
  animator.step(clear, 10);
  expect(featureKey(animator.current) & FEATURE.SCENERY).toBe(0);
});

it('copies short placement lists into independent slots on construction and jump', () => {
  const full = resolveConditions({ scenery: {
    lights: [{ azimuth: 1 }, { azimuth: 2 }],
    clouds: [{ azimuth: 3 }, { azimuth: 4 }],
  } });
  const scene = full.scenery!;
  const short = { ...full, scenery: { ...scene, lights: scene.lights.slice(0, 1), clouds: [] } };
  const animator = new StateAnimator(short, { tau: 1 });

  const checkFadeIn = () => {
    animator.step(full, Math.log(2));
    const current = animator.current.scenery!;
    expect(current.lights.map(p => p.strength)).toEqual([1, 0.5]);
    expect(current.clouds.map(p => p.strength)).toEqual([0.5, 0.5]);
    expect(short.scenery.lights).toHaveLength(1);
    expect(short.scenery.clouds).toHaveLength(0);
  };
  checkFadeIn();
  animator.jump(short);
  checkFadeIn();
});

it('releases the scenery shader after fading to empty arrays or zero strengths', () => {
  const active = resolveConditions({ scenery: { lights: [{ azimuth: 1 }] } });
  const emptyInputs: SceneryInput[] = [
    {}, { lights: [], clouds: [] },
    { lighthouse: { azimuth: 1, strength: 0 }, clouds: [{ azimuth: 2, strength: 0 }] },
  ];
  for (const scenery of emptyInputs) {
    const empty = resolveConditions({ scenery });
    expect(empty.scenery).toBeUndefined();
    const animator = new StateAnimator(active, { tau: 1 });
    animator.step(empty, Math.log(2));
    expect(animator.current.scenery!.lights[0].strength).toBe(0.5);
    expect(featureKey(animator.current) & FEATURE.SCENERY).toBeTruthy();
    animator.step(empty, 10);
    expect(featureKey(animator.current) & FEATURE.SCENERY).toBe(0);
  }
  const raw = { ...active, scenery: { ...active.scenery!, lights: [], clouds: [] } };
  expect(featureKey(raw) & FEATURE.SCENERY).toBe(0);
});
