// sky.ts — the sky's fragment shader
//
// One fragment shader generates the atmosphere, each ray of the view resolved
// as what is visible in that direction. It is compiled per variant
// (fragSource in variants.ts): the defines put in front of it take out the
// blocks a frame doesn't draw.
//
// Both development and production assemble the same GLSL sections in order.
// The build removes comments and indentation from each section, preserving
// line numbers in the assembled shader (scripts/strip-glsl.mjs).

import { SRGB_TO_DISPLAY_P3, glslMat3 } from '../gamut.js';
import { NOISE_SIZE } from '../noise.js';
import { SCENERY } from './scenery.js';
import { CELESTIAL_FUNCTIONS, CELESTIAL_LIGHT } from './celestial.js';
import { CLOUD_FIELDS, CLOUD_FORMS, UPPER_CLOUDS, LOW_CLOUDS } from './clouds.js';
import { THUNDERHEAD_FUNCTIONS } from './thunderhead.js';
import { THUNDERHEAD_LAYER } from './thunderheadLayer.js';
import { WAVES, GROUND_AND_SEA } from './sea.js';
import { SNOWFLAKES, PRECIPITATION } from './precipitation.js';

/**
 * How far the marked light sources reach past sRGB. 0 disables the widening,
 * making the Display P3 path appearance-identical to the sRGB one; 1 is the
 * naive "just flip the flag" over-saturation. Per-part strengths are folded
 * into `wide` at each site in main(), so this is the single global trim.
 *
 * **Held at 0 deliberately, on measurement.** The widening does not work on this
 * palette, and the reason is structural: sRGB and Display P3 share the same blue
 * primary, so P3's extra room is entirely in red and green — and a sky renderer
 * is blue-dominated. Its one warm color (`warm`, at magic hour) composites down
 * to a desaturated salmon that sits nowhere near a gamut boundary. Measured
 * against a two-space readback diff: at reach 1 the widened pixels land only
 * 0.7–1.5% outside sRGB and magic hour never leaves sRGB at all; pushing to
 * reach 6 changes the color a lot (16.8/255 across 46% of the frame) while the
 * excursion stays at ~1%. It distorts hue inside sRGB rather than reaching past
 * it, which is the opposite of the point.
 *
 * The conversion below is still worth having on its own: it is exactly
 * appearance-preserving, and highlights that run past 1.0 (the sun's core, a
 * lightning flash) clip later in P3, so a little more of the blowout survives.
 *
 * Raising this only pays off after the palette itself is re-tuned for P3.
 */
const GAMUT_REACH = 0.0;

export const FRAG = `
// highp is optional for fragment shaders in WebGL1. Without this guard the
// shader fails to compile outright on older mobile GPUs, and the sky silently
// disappears (available === false). Banding gets worse at mediump, but a
// degraded sky beats no sky.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
precision highp sampler2D;
#else
precision mediump float;
precision mediump sampler2D;
#endif

// The sampler's precision is what carries vnoise's interpolation, not the
// texel's: at the default lowp a filtered fetch comes back in ~1/128 steps and
// every cloud edge terraces. The texels themselves are only 8-bit endpoints.
uniform sampler2D u_noise;   // the baked value-noise lattice — see noise.ts
uniform sampler2D u_noiseQ;  // the same lattice, each texel's square of four in rgba (vnoiseHQ)
#ifdef FEAT_CB
uniform sampler2D u_turrets; // each turret's thrust, height, center and hashes this frame, worked out on the CPU (turretThrust, rowTurret)
#endif

uniform vec4  u_frame;     // the viewport being drawn: origin xy, size zw (pixels)
uniform float u_aspect;    // width / height of the picture this viewport stands for
uniform float u_time;      // seconds
uniform vec3  u_cam;       // yaw, pitch, fov (radians)
uniform vec2  u_sun;       // sun's elevation, azimuth (radians)
uniform vec3  u_moon;      // moon's elevation, azimuth (radians), and its light: the lit fraction of the disc, dimmed by the Earth's shadow
uniform float u_moonEclipse; // how much of the moon's disc is in the Earth's umbra, 0..1
uniform float u_cover;     // 0..1 total occlusion (accumulated from the cloud-genus mix)
uniform vec3  u_high;      // amount of the ten cloud genera: cirrus Ci, cirrostratus Cs, cirrocumulus Cc
#ifdef FEAT_PARHELIA
uniform vec4  u_parhelia;       // the parhelia now (parheliaShape, parheliaAmounts): the red's azimuth off the sun, the spectrum's width, how bright each is, the side of lesser azimuth and of greater
#endif
uniform vec3  u_mid;       //                                 altostratus As, altocumulus Ac, nimbostratus Ns
uniform vec4  u_low;       //                                 stratus St, stratocumulus Sc, cumulus Cu, cumulonimbus Cb
uniform float u_rain;      // 0..1 rain
uniform float u_snow;      // 0..1 snow
uniform float u_wind;      // 0..1 wind
uniform float u_thunder;   // 0..1 thunder
uniform float u_haze;      // 0..1 haze
uniform float u_lent;      // 0..1 lenticular banks low over the horizon (features.lenticular)
uniform vec4  u_cbFeat;    // cumulonimbus companion forms: anvil, veil; the storm's distance; its softness
uniform float u_anvilFed;  // 1 when a turret feeds an anvil this frame, or has just let one go (feedsAnvil); 0, no plate anywhere
#ifdef NO_ANVIL_OR_LENTICULAR
#define ANVIL_AMOUNT 0.0
#define LENT_AMOUNT 0.0
#else
#define ANVIL_AMOUNT u_cbFeat.x
#define LENT_AMOUNT u_lent
#endif
uniform float u_windOff;   // wind's integrated offset (speed×dt accumulated on the CPU side)
uniform float u_evo;       // shape evolution's integrated offset (same idea)
uniform float u_filtAmt;   // color filter: strength
uniform vec3  u_filtTint;  //               white point
uniform float u_filtSat;   //               saturation kept
uniform float u_filtLift;  //               black lift
uniform float u_p3;        // 1 when the drawing buffer is Display P3, else 0
uniform float u_headroom;  // display ceiling in multiples of SDR white. 1 = SDR
uniform vec4  u_tone;      // tone curve: exposure (stops), contrast, knee, bleach
uniform vec4  u_pol;       // polarizer: strength, angle, saturation, stopLoss
uniform vec4  u_sky;       // celestial: bortle, milkyWay, meteors/hr, hasRadiant
uniform vec2  u_radiant;   // meteor radiant: elevation, azimuth (radians)
uniform float u_lensDrops; // 0..1 ceiling on the raindrops that collect on the lens
uniform vec2  u_lensFx;    // 0..1 the flare's strength, the vignette's (both 0 for the bare sky of the environment probes)
uniform float u_fall;      // 0..1 ceiling on the falling rain streaks and snowflakes
uniform float u_snowRun;   // how far the snow has come along its way, integrated on the CPU (see snowVelocity)
uniform vec3 u_snowVel;    // and how fast it is coming now: a calm fall is 1 long
#ifdef FEAT_SCENERY
uniform vec4 u_lighthouse, u_lamp0, u_lamp1, u_bank0, u_bank1;
#endif
uniform vec2  u_sea;       // ground: how much is open water, how much it heaves
uniform vec2  u_sunset;    // sunset: the warmth of the band on the sun's side, the glow all round
uniform vec4  u_sunLook;   // the sun's disc and glare (sunShape): its core's falloff in the sky, and on the sea; the glare's strength; the limb the corona is measured from (radians)
uniform float u_aurora;    // 0..1 how much aurora is in the sky
uniform float u_contrails; // 0..1 how often a jet draws a trail
uniform float u_rays;      // 0..1 crepuscular rays, in the split variant's composite
#ifdef FEAT_CBVOL
uniform float u_xfade;     // the share this draw is laid over the last at: the volumetric tower over the 2D one's inside the 'auto' crossfade, else 0 (see cbXfadeSkip)
#endif
#ifdef CLOUD_SPLIT
#ifdef CLOUD_CACHE
// The sky cache's two programs (RendererOptions.skyCache) each draw one of
// the split's modes only — the keyframe build (1), the composite (2) — so
// the mode is a constant here, and every branch on it, with the whole of
// the code behind the branch not taken, folds away when the program
// compiles: the composite carries none of the cloud stack, the build none
// of the sky after it
#define u_cloudMode CLOUD_CACHE
uniform vec4 u_map0;       // a keyframe's map: azimuth at its middle, elevation at its foot, the azimuth and elevation it spans (radians)
uniform vec4 u_map1;       // the composite's second keyframe's map (the build's is u_map0)
#ifdef CACHE_PASSES
uniform float u_cachePass; // build, where the motion is a pass of its own: 1 in that pass
#endif
uniform vec3 u_mapStep;    // build: one texel's azimuth and elevation steps, and the pixel angle of the view it is built for
uniform float u_mapMix;    // composite: the share of the second keyframe
uniform sampler2D u_clouds;  // the composite's first keyframe: rgb = what the stack adds, a = what it lets through
uniform sampler2D u_clouds2; // its second
#ifdef CACHE_MOTION
// The keyframes' motion (see cacheFetch): each keyframe's second target holds,
// per texel, how its stack drifts — xy the velocity across the cloud plane
// per unit of wind (see OVERM), times the stack's cover, z, so a bilinear
// read of it averages as the stack does
uniform sampler2D u_flow;    // the first keyframe's motion
uniform sampler2D u_flow2;   // the second's
uniform vec4 u_box0;         // the texels each keyframe holds, as directions: azimuth off its middle, low and high, then elevation
uniform vec4 u_box1;
uniform vec2 u_mapWind;      // how far the wind has run since the first keyframe, and how far it has yet to run to the second
uniform vec4 u_mapTexels;    // the two keyframes' sizes in texels (they differ when the first is the soft map)
uniform sampler2D u_morph;   // the second keyframe's morph from the first (see MORPH_FRAG): xy radians of azimuth and elevation
uniform float u_evoPerWind;  // build: how far evolution runs for each unit of wind (the stratiform sheets crawl with it)
#endif
#else
uniform float u_cloudMode; // 0 = one pass, 1 = the cloud stack alone, 2 = composite it from u_clouds
uniform sampler2D u_clouds; // the cloud stack drawn by mode 1: rgb = what it adds, a = what it lets through
#endif
#endif

// How much of the sky one pixel spans, the angle every footprint-dependent
// width in the cloud stack is taken from (the florets' octave, the folds'
// and the outline's fades). On screen that is the view's own: its fov over
// its height. In a sky cache's keyframe it is the texel's — its elevation
// step, or its azimuth step across the parallel where that is the wider —
// but never finer than the view the keyframe is built for: a keyframe
// denser than the screen would draw edges sharper than a pixel, and the
// composite's bilinear read of them, minifying with no mip, would alias
#ifdef CACHE_BUILD
#define PX_ANGLE(d) max(u_mapStep.z, max(u_mapStep.y, u_mapStep.x * sqrt(max(1.0 - (d).y * (d).y, 0.0))))
#else
#define PX_ANGLE(d) (u_cam.z / u_frame.w)
#endif

const float PI = 3.14159265;
// how many radians the default framing (fov 0.86) shows top to bottom, near
// the middle. The falling rain and snow were tuned in screen units at that
// framing; dividing by this re-expresses those scales per radian of view
const float FALL_REF = 0.88;

// ── Linear light ──
// Every color literal below is authored as an sRGB-encoded value (that is how
// they were hand-tuned), but compositing them in that space is wrong: mixing two
// gamma-encoded colors darkens the midpoint, and adding light is only additive in
// linear light. So each literal is decoded on the way in with L(), the whole
// composite runs in linear light, and the result is tone-mapped and re-encoded at
// the end.
//
// Two properties make this a small change rather than a rewrite:
//   - a mix()'s endpoints are preserved exactly; only midpoints move (that IS the fix)
//   - a multiplicative tint is exactly equivalent, since L(g*v) = L(g)*L(v) above
//     the knee — so every "* vec3(1.12, 0.92, 0.76)" style gain keeps its meaning
vec3 L(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 encodeSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

/**
 * An artistic overlay: a wash of the whole picture toward some color.
 *
 * Unlike adding light, this is not a physical process — it is a chosen
 * appearance, and every one of these was hand-tuned as a display-space blend. So
 * do the blend where it was authored and come back to linear. That keeps the
 * palette exactly as published while the additive light stays correct.
 */
vec3 overlay(vec3 lin, vec3 dispCol, float a) {
  return L(mix(encodeSrgb(lin), dispCol, a));
}

// How much light each source emits, in multiples of SDR white. Nowhere near
// physically right (the sun is ~10^5 SDR white); these are set to what reads
// correctly once the shoulder has them.
//
// SUN_LUM deliberately blooms wider than the pre-linear-light renderer did. That
// is not drift to be corrected — a sun you cannot look at is what the eye
// actually reports, and it was judged closer to perception than the old flat
// disc. Emission is the one place this pipeline is *meant* to depart from the
// published look; brightness that leaks in anywhere else is a bug.
//
// Raise u_headroom and this is the range they expand into.
const float SUN_LUM   = 12.0;
const float HALO_LUM  = 1.6;
const float FLASH_LUM = 6.0;
const float MOON_LUM  = 2.6;
const float STAR_LUM  = 2.5;
const float AURORA_LUM = 1.4;

/**
 * Linear scene light → display.
 *
 * Scene-referred, so every stage here means what it says: the exposure is a
 * multiply, the contrast pivots on 18% grey, and the highlights desaturate the way
 * film does. None of that was expressible while compositing ran on gamma-encoded
 * values.
 *
 * The shoulder is identity below u_tone.z, so at the default knee of 0.8 only
 * blown highlights are shaped and the published look is untouched. Bring the knee
 * down to put the curve through the midtones — that is where it becomes a look.
 * The same shoulder is what expands into u_headroom when there is HDR to expand
 * into, so a curve dialled in today stays the curve later.
 */
vec3 tonemap(vec3 c) {
  const float PIVOT = 0.18;   // 18% grey, the photographic anchor

  c = max(c, 0.0) * exp2(u_tone.x);

  if (abs(u_tone.y - 1.0) > 0.001) {
    c = PIVOT * pow(max(c / PIVOT, 1e-5), vec3(u_tone.y));
  }

  float knee = u_tone.z;

  // bleach: as a pixel climbs toward the ceiling, pull it toward its own peak
  // channel. Keeps brightness, drops hue — so a blown sky goes white instead of
  // clipping into a muddy cast
  if (u_tone.w > 0.001) {
    float peak = max(max(c.r, c.g), c.b);
    float t = clamp((peak - knee) / max(1.0 - knee, 1e-4), 0.0, 1.0);
    c = mix(c, vec3(peak), t * u_tone.w);
  }

  // x/(1+x) shoulder, rescaled to start with slope 1 at the knee and approach
  // the headroom as x grows
  vec3 hi = max(c - knee, 0.0);
  float span = max(u_headroom - knee, 1e-4);
  return min(c, knee) + span * (hi / (span + hi));
}

/**
 * Degree of polarization of Rayleigh-scattered skylight along this view ray.
 *
 * sin(theta)^2 / (1 + cos(theta)^2) for scattering angle theta — zero straight at
 * the sun and straight away from it, peaking in the band 90 degrees off. Capped
 * below 1 because multiple scattering, aerosols and ground bounce all depolarize
 * a real sky; a clear high-altitude sky tops out near 0.75.
 */
float skyPolarization(vec3 rd, vec3 sunDir) {
  float ct = dot(rd, sunDir);
  return 0.75 * (1.0 - ct * ct) / (1.0 + ct * ct);
}

/**
 * Transmission through a circular polarizer, normalized so unpolarized light
 * passes unchanged (Malus's law with the filter's flat 50% loss factored out —
 * u_pol.w reintroduces the real loss if asked for).
 *
 * aim is where the ring is turned to: the e-vector's angle at the middle of
 * the frame, so that u_pol.y = 0 is the crossed orientation there — the one that
 * kills the polarized component and darkens the sky. Rotating by 90 degrees
 * passes it instead and the same band brightens, which is exactly what happens
 * when you turn the ring on a real one.
 */
float polarizerTransmission(float dop, float ePhi, float aim) {
  float d = sin(ePhi - aim - u_pol.y);
  float t = (1.0 - dop) + 2.0 * dop * d * d;
  t = mix(1.0, t, u_pol.x);
  return t * mix(1.0, 0.40, u_pol.w);   // 0.40 ~ the real 1.3-stop bite
}

// ── Wide gamut ──
// Everything above is authored and composited as sRGB-encoded values, so the
// conversion is: decode with the sRGB transfer function, change primaries,
// re-encode with the same curve (Display P3 shares it). Matrix from gamut.ts.
const mat3 SRGB_TO_P3 = ${glslMat3(SRGB_TO_DISPLAY_P3)};

vec3 srgbToDisplayP3(vec3 c) {
  // clamp before every pow(): a negative base is undefined, and mix() computes
  // both branches, so one NaN would leak into the selected one
  c = max(c, 0.0);
  vec3 lin = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  lin = max(SRGB_TO_P3 * lin, 0.0);
  return mix(lin * 12.92, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lin));
}

float hash11(float n) { return fract(sin(n) * 43758.5453123); }
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// two at once (the snowflakes' slabs)
vec2 hash21(float p) {
  vec3 p3 = fract(vec3(p) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
// three at once, for one hash where three were taken (the snowflakes)
vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}
/**
 * Value noise — the four lattice corners and their bilinear blend, read out of
 * a baked texture rather than hashed here.
 *
 * This is not an approximation of the arithmetic it replaces. Smoothstepping
 * the *coordinate* and then letting the sampler filter linearly computes
 * mix(mix(a, b, f.x), mix(c, d, f.x), f.y) over exactly the same four texels —
 * which is the expression that used to be spelled out below. The differences
 * are that the lattice now repeats every NOISE_SIZE units (see noise.ts) and
 * that its values are quantized to 8 bits.
 *
 * The half-texel offset lands the sample on texel centers, so floor(p) picks
 * the same corner the hash used to.
 *
 * hash12 stays: the stars, snowflakes, raindrops, lens droplets, blob lattice
 * and dither all want an unfiltered point hash at unbounded coordinates, and
 * measurement showed moving those to a texture bought nothing.
 */
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return NOISE_FETCH((i + f + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)}).r;
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}
float fbm4(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}
// two octaves, for modulators that only need broad unevenness cheaply
float fbm2(vec2 p) {
  return vnoise(p) * 0.667 + vnoise(p * 2.03 + vec2(17.3, 9.1)) * 0.333;
}
// fbm (the sum itself exactly fbm's), and in b its three coarsest octaves alone,
// the third at twice its weight, so a fold has a little relief in it
float fbmCoarse(vec2 p, out float b) {
  float v = 0.0, a = 0.5;
  b = 0.0;
  for (int i = 0; i < 5; i++) {
    float n = vnoise(p);
    v += a * n;
    if (i == 1) b = v;
    if (i == 2) b += 2.0 * a * n;
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}
// ── Camera ──────────────────────────────────────────────
// World space is x=east, y=up, z=north. yaw=0 faces north; pitch>0 looks up.
${SCENERY}
vec3 viewRay(vec2 ndc, float yaw, float pitch, float fov, float aspect) {
  float t = tan(fov * 0.5);
  vec3 d = normalize(vec3(ndc.x * aspect * t, ndc.y * t, 1.0));
  float cp = cos(pitch), sp = sin(pitch);
  d = vec3(d.x, d.y * cp + d.z * sp, -d.y * sp + d.z * cp);
  float cy = cos(yaw), sy = sin(yaw);
  return normalize(vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy));
}

// world direction → NDC. Positive z means in front of the screen (used for the lens flare's optical axis)
vec3 projectDir(vec3 d, float yaw, float pitch, float fov, float aspect) {
  float cy = cos(yaw), sy = sin(yaw);
  vec3 v = vec3(d.x * cy - d.z * sy, d.y, d.x * sy + d.z * cy);
  float cp = cos(pitch), sp = sin(pitch);
  v = vec3(v.x, v.y * cp - v.z * sp, v.y * sp + v.z * cp);
  float t = tan(fov * 0.5);
  float z = max(v.z, 1e-4);
  return vec3(v.x / (z * t * aspect), v.y / (z * t), v.z);
}

// view direction → a 2D coordinate for placing stars (folded onto a plane per cubemap face)
// an offset is added per face so neighboring faces don't share the same cell IDs
vec2 starGrid(vec3 d) {
  vec3 a = abs(d);
  if (a.x >= a.y && a.x >= a.z) return d.zy / a.x + vec2(d.x > 0.0 ? 11.0 : 23.0, 0.0);
  if (a.y >= a.z)               return d.xz / a.y + vec2(d.y > 0.0 ? 37.0 : 53.0, 0.0);
  return d.xy / a.z + vec2(d.z > 0.0 ? 71.0 : 97.0, 0.0);
}

// azimuth, elevation → unit direction vector
vec3 dirFromAngles(float elevation, float azimuth) {
  float ce = cos(elevation);
  return vec3(ce * sin(azimuth), sin(elevation), ce * cos(azimuth));
}
${CELESTIAL_FUNCTIONS}
#ifdef FEAT_HALOS
// ── Ice halos ──
// What the ice crystals of a cirrostratus do with the sun and the moon: the
// 22° halo (refraction through the crystals, red on its inner edge) and a
// pillar of light standing on a sun at the horizon, off the flat faces of
// falling plates; and high over a sun below 32 degrees, the circumzenithal
// arc. The moon gets its halo too. Linear light to add; nothing without the
// veil. (The parhelia are drawn from any ice, veil or not: see parhelia().)
vec3 iceHalo(vec3 rd, float el, vec3 sunDir, float sunAng, float sunVis,
             vec3 moonDir, float moonAng, float moonVis, float nightF) {
  float ice = u_high.y;
  if (ice < 0.001 || rd.y < 0.0) return vec3(0.0);
  // The crystals are where the veil is. A halo drawn evenly round the sun is
  // a drawn circle; the real one is patchy and broken where the veil thins,
  // so everything here is weighted by the veil's own density along this ray
  vec2 vuv = rd.xz / max(rd.y, 0.03) * (3.2 * 0.5) + vec2(u_windOff * 0.3, u_windOff * 0.045);
  float veil = 0.35 + 0.65 * smoothstep(0.30, 0.72, fbm4(vuv + vec2(u_evo * 0.15, 0.0)));
  vec3 add = vec3(0.0);
  if (sunVis > 0.0) {
    float sunEl = sunDir.y;
    // the 22° halo: a sharp inner edge, red, and a long fade outward into a
    // faint brightening of the sky — the refraction has a minimum deviation
    // and no maximum. The inside of the ring is a shade darker than the sky
    float d = sunAng - 0.379;
    float ring = smoothstep(-0.014, 0.006, d) * exp(-max(d, 0.0) * 22.0);
    vec3 ringCol = mix(vec3(1.0, 0.62, 0.50), vec3(1.0, 0.96, 0.90), smoothstep(0.0, 0.035, d));
    add += L(ringCol) * ring * 0.16 * sunVis;
    // the pillar: a column above and below a sun near the horizon
    float lowP = smoothstep(0.20, 0.02, sunEl) * smoothstep(-0.08, 0.0, sunEl);
    if (lowP > 0.0) {
      vec2 hs = normalize(sunDir.xz + vec2(1e-5)), hr = normalize(rd.xz + vec2(1e-5));
      float dAz = acos(clamp(dot(hs, hr), -1.0, 1.0)) * sqrt(max(1.0 - rd.y * rd.y, 0.0));
      float dEl = el - u_sun.x;
      float column = exp(-dAz * dAz / 0.0008) * exp(-abs(dEl) * 12.0) * smoothstep(0.0, 0.02, abs(dEl));
      add += L(vec3(1.0, 0.70, 0.45)) * column * 0.25 * lowP * sunVis;
    }
    // the circumzenithal arc: light in through the top face of a flat plate
    // and out through a side, a 90 degree prism. The top face keeps the
    // horizontal part of the ray and the side face the vertical, which puts
    // the arc on a circle round the zenith at sin(altitude) = sqrt(n^2 -
    // cos^2(sun altitude)): 32 degrees from the zenith with the sun on the
    // horizon, closing to nothing at the zenith as the sun reaches 32.2.
    // Red bends least, so it is the lower edge, toward the sun, and the
    // violet the upper. Brightest with the sun near 22, and the most
    // saturated thing a veil does — the dispersion is not smeared out by
    // the spread of crystal tilts the way the 22 degree ring's is
    float czaSun = smoothstep(0.04, 0.26, sunEl) * smoothstep(0.532, 0.44, sunEl);
    if (czaSun > 0.0) {
      vec2 hs = normalize(sunDir.xz + vec2(1e-5)), hr = normalize(rd.xz + vec2(1e-5));
      float dAz = acos(clamp(dot(hs, hr), -1.0, 1.0));
      // a quarter turn of arc, its ends fading
      float span = smoothstep(0.92, 0.55, dAz);
      float c2 = 1.0 - sunEl * sunEl;
      float sRed = sqrt(max(1.307 * 1.307 - c2, 0.0));
      float sBlue = sqrt(max(1.317 * 1.317 - c2, 0.0));
      // 0 at the red edge, 1 at the violet, measured in the sine of the
      // altitude (the arc is only a couple of degrees wide, so that is near
      // enough even)
      float t = (rd.y - sRed) / max(sBlue - sRed, 1e-4);
      float band = smoothstep(-0.45, 0.10, t) * (1.0 - smoothstep(0.80, 1.45, t));
      vec3 czaCol = vec3(1.0, 0.25, 0.12);
      czaCol = mix(czaCol, vec3(1.0, 0.85, 0.20), smoothstep(0.05, 0.30, t));
      czaCol = mix(czaCol, vec3(0.30, 0.95, 0.45), smoothstep(0.30, 0.55, t));
      czaCol = mix(czaCol, vec3(0.25, 0.45, 1.0), smoothstep(0.55, 0.80, t));
      czaCol = mix(czaCol, vec3(0.50, 0.30, 1.0), smoothstep(0.80, 1.05, t));
      add += L(czaCol) * band * span * czaSun * 0.85 * sunVis;
    }
  }
  if (moonVis > 0.0) {
    // A moon's halo is soft: its light is a fraction of the sun's, and what
    // shows is less an edge than a band where the veil is a shade brighter,
    // over a veil already glowing round the moon itself (the aureole —
    // light the crystals send on almost straight). The ring's inside is only
    // a little darker than the ring; the glow keeps it from being a hole
    float d = moonAng - 0.379;
    float ring = smoothstep(-0.035, 0.012, d) * exp(-max(d, 0.0) * 11.0);
    float aureole = exp(-moonAng / 0.045) * 0.45 + exp(-moonAng / 0.24) * 0.16;
    // faintly colored, as the sun's is: red on the inner edge (red bends
    // least, so it reaches the smallest angle), through yellow to white, and
    // a trace of blue where the band fades outward
    vec3 ringCol = mix(vec3(1.0, 0.50, 0.36), vec3(1.0, 0.86, 0.62), smoothstep(-0.025, 0.012, d));
    ringCol = mix(ringCol, vec3(0.92, 0.95, 1.0), smoothstep(0.012, 0.05, d));
    ringCol = mix(ringCol, vec3(0.70, 0.82, 1.0), smoothstep(0.05, 0.13, d));
    add += (L(ringCol) * ring * 0.12 + L(vec3(0.92, 0.95, 1.0)) * aureole) * moonVis * u_moon.z * nightF;
  }
  return add * ice * veil;
}
#endif

#ifdef FEAT_SHAFTS
// The grain of a rain shaft, seen from tens of kilometres off: x is the
// sheets a curtain gathers into, a few degrees across, and y the streaks
// within them. Both are noise stretched tall — most of the band high — so
// they read as falling rain and never as cloud. Sampled on a circle round
// the sky (the radius standing in for height, as the cumulonimbus does)
// rather than at the raw azimuth, which would tear a seam due south where
// atan wraps
vec2 shaftGrain(float a, float y) {
  vec2 d = vec2(sin(a), cos(a));
  float sheets = vnoise(d * (12.0 + y * 1.6) + vec2(3.1, u_evo * 0.08));
  float streaks = vnoise(d * (38.0 + y * 2.6) + vec2(0.0, u_evo * 0.20)) * 0.65
                + vnoise(d * (83.0 + y * 4.5) + vec2(5.3, 1.7 - u_evo * 0.35)) * 0.35;
  return vec2(sheets, streaks);
}
#endif

#ifdef FEAT_RAINBOW
// One wavelength's color, 400..700 nm in seven steps, each channel scaled so
// the seven sum to white: light spread evenly across them adds back up to
// the sunlight it came from
vec3 waveColor(int i) {
  if (i == 0) return vec3(0.30, 0.00, 0.55) / vec3(2.95, 2.10, 1.95);
  if (i == 1) return vec3(0.05, 0.10, 0.90) / vec3(2.95, 2.10, 1.95);
  if (i == 2) return vec3(0.00, 0.60, 0.45) / vec3(2.95, 2.10, 1.95);
  if (i == 3) return vec3(0.35, 0.90, 0.05) / vec3(2.95, 2.10, 1.95);
  if (i == 4) return vec3(1.00, 0.45, 0.00) / vec3(2.95, 2.10, 1.95);
  if (i == 5) return vec3(0.90, 0.05, 0.00) / vec3(2.95, 2.10, 1.95);
  return vec3(0.35, 0.00, 0.00) / vec3(2.95, 2.10, 1.95);
}
// The light the raindrops send back at angle a (degrees from the point
// opposite the sun). Each wavelength has its own bow, a little further out
// the redder it is, and every one of them is a bright edge with a tail of
// light toward the inside — so the colors are not bands laid side by side
// but bows overlapping, smeared by the half degree of the sun's disc, and
// inside the primary they add back up to a whitish glow. The secondary is the
// same turned over: wider, fainter, red on the inside, its tail outside
vec3 bowLight(float a) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 7; i++) {
    float f = float(i) / 6.0;                     // 0 violet .. 1 red
    float a1 = 40.4 + f * 2.0;                    // primary: 40.4° violet .. 42.4° red
    float d1 = a - a1;
    float p = exp(-d1 * d1 / 0.36) + (d1 < 0.0 ? 0.40 * exp(d1 / 2.5) : 0.0);
    float a2 = 53.6 - f * 3.2;                    // secondary: 50.4° red .. 53.6° violet
    float d2 = a - a2;
    float q = exp(-d2 * d2 / 0.50) + (d2 > 0.0 ? 0.25 * exp(-d2 / 2.5) : 0.0);
    c += waveColor(i) * (p + q * 0.40);
  }
  return c;
}
#endif
${CLOUD_FIELDS}${THUNDERHEAD_FUNCTIONS}${CLOUD_FORMS}
// ── The sky's own color, by direction ──
// The gradient, the magic hour and the anti-twilight: what the sky is before
// the polarizer, the overcast and the gloom act on it, and before any light is
// added to it. A function of direction rather than a stretch of main() so the
// sea can ask what it mirrors. Display-encoded (see the note at disp in
// main); wide collects the gamut claim the way main's does.
vec3 skyBase(vec3 rd, float el, float h, vec3 sunDir, float sunEl,
             float dayF, float sunsetF, inout float wide) {
  // ── Base sky gradient ──
  // These four and the two ramps below stay display-encoded: the gradient was
  // hand-tuned as a straight line in that space, and a straight line in linear
  // light is a different curve (measurably ~+28/255 brighter at the midpoint).
  // Interpolate where it was authored, then decode once into the scene.
  vec3 dayZen  = vec3(0.10, 0.34, 0.74);      // deep summer blue
  vec3 dayHor  = vec3(0.66, 0.83, 0.96);
  vec3 nightZen = vec3(0.010, 0.018, 0.048);
  vec3 nightHor = vec3(0.045, 0.065, 0.115);
  vec3 zen = mix(nightZen, dayZen, dayF);
  vec3 hor = mix(nightHor, dayHor, dayF);
  // the approach to zenith color should look like scattering: saturate it
  // exponentially against elevation
  // (the top of the screen isn't the zenith, so holding this in screen
  // coordinates would make the blue shallower depending on framing)
  vec3 disp = mix(hor, zen, 1.0 - exp(-max(el, 0.0) * 2.6));

  // ── Magic hour ──
  // Toward the sun the horizon goes red, then orange, then yellow up into
  // the blue: the sunlight's own color after its long path through the air,
  // scattered back by the air near the horizon. The band climbs as the sun
  // sinks and shrinks to a rim once the sun is well under; away from the
  // sun the horizon stays cool — the Earth's shadow and the Belt of Venus
  // are what is there, below. The zenith keeps its blue all along: a sunset
  // sky is blue overhead, not mauve. (This used to be one orange laid over
  // the whole lower sky, the far side included, with a mauve over the rest;
  // every sunset came out the same salmon.)
  float towardSun = clamp(dot(normalize(vec3(rd.x, 0.0, rd.z) + 1e-5),
                              normalize(vec3(sunDir.x, 0.0, sunDir.z) + 1e-5)), -1.0, 1.0);
  // not zero on the far side: at magic hour the whole lower air is lit by
  // the reddened sun and takes a cast of its own, fainter and pinker than
  // the band — the glow the hour is named for, which a far side left cold
  // lost
  float side = 0.22 * u_sunset.y + (1.0 - 0.22 * u_sunset.y) * smoothstep(-0.55, 0.85, towardSun);
  // how much of the sun's warmth there is: golden hour in from 14° up, full
  // from the horizon to 3° under, gone by 9° under
  float warmth = smoothstep(0.25, 0.03, sunEl) * smoothstep(-0.16, -0.05, sunEl);
  if (warmth > 0.001) {
    // the band's height in h: climbs as the sun goes down, then collapses
    float bandTop = 0.22 + 0.30 * smoothstep(0.10, -0.03, sunEl) - 0.34 * smoothstep(-0.05, -0.15, sunEl);
    // a harder sunset climbs higher and goes redder
    bandTop *= 0.75 + 0.25 * u_sunset.x;
    float y = h / max(bandTop, 0.05);
    vec3 red = vec3(1.0, 0.36, 0.14), orange = vec3(1.0, 0.58, 0.22), yellow = vec3(1.0, 0.86, 0.50);
    vec3 warmCol = y < 0.35 ? mix(red, orange, y / 0.35) : mix(orange, yellow, min((y - 0.35) / 0.65, 1.0));
    // redder the lower the sun: the light has farther to come
    warmCol = mix(warmCol, warmCol * vec3(1.0, 0.72, 0.55), smoothstep(0.03, -0.08, sunEl) * 0.6);
    warmCol = mix(warmCol, warmCol * vec3(1.0, 0.70, 0.55), clamp(u_sunset.x - 1.0, 0.0, 1.0) * 0.6);
    // the far side's share is pinker: it is lit light, not the sun's own
    warmCol = mix(mix(warmCol, vec3(0.95, 0.62, 0.62), 0.5), warmCol, smoothstep(-0.3, 0.6, towardSun));
    float wedge = (1.0 - smoothstep(0.45, 1.0, y)) * side * warmth;
    disp = mix(disp, warmCol, min(wedge * 0.85 * u_sunset.x, 1.0));
    // a lavender wash where the band meets the blue: faint all round, more
    // on the sun's side
    vec3 mauve = vec3(0.60, 0.42, 0.62);
    float band = smoothstep(0.6, 1.05, y) * (1.0 - smoothstep(1.3, 2.0, y)) * warmth;
    disp = mix(disp, mauve, min(band * (0.12 * u_sunset.y + 0.18 * side), 1.0));
    wide = max(wide, wedge * 0.5);
  }

  // ── Anti-twilight: the Earth's shadow and the Belt of Venus ──
  // Opposite a sun just under the horizon, the Earth's own shadow climbs the
  // sky as a band of blue-grey, and above it the air still in sunlight sends
  // back reddened light as a band of rose — the anti-twilight arch. The
  // shadow's edge stands about as high as the sun is deep, arching down away
  // from the antisolar point; the belt rides a few degrees above it. In by
  // sundown, gone by civil dusk, and the same again before sunrise. Without
  // it the far horizon at magic hour was only the amber's leftover, a beige
  // where the real sky goes cool.
  float twi = smoothstep(0.04, -0.01, sunEl) * smoothstep(-0.14, -0.06, sunEl);
  float away = smoothstep(0.45, -0.55, towardSun);
  float amt = twi * away;
  if (amt > 0.001) {
    float edge = max(-sunEl, 0.0) * max(-towardSun, 0.0);
    // the shadow: cooler and darker than the lit air above it, and it
    // takes back the amber the far horizon was given above
    float shadow = smoothstep(edge + 0.035, edge - 0.025, rd.y);
    disp *= mix(vec3(1.0), vec3(0.72, 0.78, 0.94), shadow * amt * 0.8);
    // the belt: a soft band of rose, brightest right above the shadow's
    // edge and fading away upward into the blue — a sharp foot, a long head
    float c = edge + 0.04;
    float d = (rd.y - c) / (rd.y > c ? 0.085 : 0.035);
    float belt = exp(-d * d) * smoothstep(-0.02, 0.01, rd.y);
    // dimmer the deeper the sun: the sky it sits in is dimming too
    vec3 rose = mix(vec3(0.60, 0.34, 0.42), vec3(0.98, 0.62, 0.64), smoothstep(-0.08, 0.0, sunEl));
    disp = mix(disp, rose, belt * amt * 0.36);
    wide = max(wide, belt * amt * 0.36 * 0.5);
  }
  return disp;
}

// what the weather does to the sky's color, wherever it is looked at
vec3 skyWeather(vec3 disp, float dayF, float gloom) {
  // overcast: the sky's blue drains toward a bright grey (including the sky peeking through gaps)
  float overcastSky = smoothstep(0.5, 0.95, u_cover);
  disp = mix(disp, mix(vec3(0.050, 0.055, 0.070), vec3(0.70, 0.73, 0.76), dayF), overcastSky * 0.85);
  // severe weather: darken the whole sky to a leaden grey
  disp = mix(disp, vec3(0.16, 0.18, 0.21) * (0.25 + 0.75 * dayF), gloom * 0.75);
  return disp;
}
${WAVES}
// One layer of the cloud stack: a display-space wash, disp = mix(disp, col, a).
//
// The split variant (CLOUD_SPLIT, compiled only when cloudScale is asked for)
// uses that a run of such washes composes to a single affine map
// disp -> disp * cT + cC — cT what the stack lets through, cC what it adds —
// and accumulates the map instead, which is what lets the stack be drawn on
// its own at a lower resolution and laid over the sky afterwards
// (u_cloudMode). Mathematically identical to washing disp layer by layer.
//
// Without it, every macro below reduces to the one-pass shader as it always
// was. That matters for more than tidiness: carrying the split's unused
// branches and sampler cost the one pass 6-16% even with no clouds at all
// (an M2 Max, paired GPU timer queries), a whole-program effect of their mere
// presence.
#ifdef CLOUD_SPLIT
#define OVER(col, a) { float a_ = (a); cC = mix(cC, (col), a_); cT *= 1.0 - a_; }
#define CLOUD_STACK (u_cloudMode < 1.5)
#define SKY_LIGHT (u_cloudMode < 0.5 || u_cloudMode > 1.5)
#else
#define OVER(col, a) disp = mix(disp, (col), (a))
#define CLOUD_STACK true
#define SKY_LIGHT true
#endif

// A layer's wash, and how the layer moves: v, the velocity across the cloud
// plane (rd.xz / rdY) at which a point of its pattern drifts, per unit of
// u_windOff (it moves by -v·dw). Everywhere but a sky cache's keyframe the
// motion is dropped unread and this is OVER. In the keyframe the texel's
// one velocity is taken from its layers, for the composite to move its
// picture by (see cacheFetch). One picture of several layers can only move
// one way: where layers cross, whichever is followed, the rest are moved
// wrongly and dissolve where they belong, or worse, a faint fast layer
// over a slow textured one drags the texture along with it and snaps it
// back each keyframe, a shimmer in the grain. So each layer counts by the
// square of how much of the texel it is, behind what lies in front of it
// (mvW the sum; the whole wash, as the colour is, so a layer in front
// scales every one behind it by (1 - a)²), and by how slowly it moves: the
// most of the texel wins, and between two alike the slower — a fast faint
// scud over a cirrocumulus sheet dissolves as the cache always drew it
// rather than dragging the sheet
#if defined(CACHE_BUILD) && defined(CACHE_MOTION)
#define OVERM(col, a, v) { float a_ = (a); cC = mix(cC, (col), a_); cT *= 1.0 - a_; vec2 v_ = (v); float k_ = (1.0 - a_) * (1.0 - a_), s_ = a_ * a_ / (0.25 + dot(v_, v_)); mvP = mvP * k_ + v_ * s_; mvW = mvW * k_ + s_; }
// a plane layer read at planeUV(rd, rdY, alt, u_windOff * k): its pattern
// slides k·(1, 0.15) a unit of wind, which across the plane is that over alt
#define MV_PLANE(alt, k) (vec2(1.0, 0.15) * ((k) / (alt)))
// a stratiform sheet: the same, and the crawl stratiform() gives its
// pattern with evolution (u_evo × 0.15 along x), in units of wind
#define MV_STRAT(alt, k) ((vec2(1.0, 0.15) * (k) + vec2(0.15 * u_evoPerWind, 0.0)) / (alt))
// something turning round the zenith at r radians of azimuth a unit of wind
// (the towers, their anvils, the rain under them: az + u_windOff × 0.15),
// as the velocity across the plane at this ray: the bearing's tangent, R long
#define MV_AZ(r) ((r) * vec2(rd.z, -rd.x) / rdY)
// the cumulus's wobble in a high wind (see wob), its rate a unit of wind
#define MV_WOB(alt) (u_wind * 0.1 * vec2(cos(u_windOff * 10.0 + rd.y * 8.0), -0.74 * sin(u_windOff * 7.4 + rd.x * 6.0)) / (alt))
#else
#define OVERM(col, a, v) OVER(col, a)
#endif

#ifdef CLOUD_CACHE
// a direction on a keyframe's map: its azimuth off the map's middle, wrapped
// into -π..π, and its elevation; and those as the map's 0..1 across and up
vec2 mapAngles(vec4 map, vec3 d) {
  float a = atan(d.x, d.z) - map.x;
  a -= 6.2831853 * floor(a / 6.2831853 + 0.5);
  return vec2(a, asin(clamp(d.y, -1.0, 1.0)));
}
vec2 mapUV(vec4 map, vec2 ae) {
  return vec2(0.5 + ae.x / map.z, (ae.y - map.y) / map.w);
}
// the two keyframes as they stand, mixed (the rays' march, below, reads this:
// a shadow blurred down the line to the sun has no edge to ghost)
vec4 cacheFetchStill(vec3 d) {
  vec4 k0 = CLOUD_FETCH(mapUV(u_map0, mapAngles(u_map0, d)));
  vec4 k1 = CLOUD_FETCH2(mapUV(u_map1, mapAngles(u_map1, d)));
  return mix(k0, k1, u_mapMix);
}
#ifdef CACHE_MOTION
// The direction whose cloud drifts to d after the wind runs dw more: back
// along the plane by v·dw. A plane layer's point is exactly the plane's
// (rd.xz / rdY), so this is exact for every plane layer whatever the
// elevation, the zenith included — where the azimuth itself turns without
// bound. Under the plane's floor (rdY's 0.03) only the bearing moves, as
// in the stack, which reads every ray there at that floor
vec3 cacheShift(vec3 d, vec2 v, float dw) {
  vec2 X = d.xz / max(d.y, 0.03) + v * dw;
  if (d.y > 0.03) return normalize(vec3(X.x, 1.0, X.y));
  vec2 h = normalize(X) * length(d.xz);
  return vec3(h.x, d.y, h.y);
}
// A keyframe read through a Catmull-Rom filter (five bilinear taps: the
// 4×4 footprint's corners dropped, which carry under 2% of the weight), not
// the plain bilinear read. Moved by the wind, the picture is read a little
// further off its texel grid every frame, and a bilinear read is a box
// blur that comes and goes with that offset — sharp on the grid, its
// widest half a texel off: the moved keyframes pulsed soft and sharp once
// a keyframe as a drifting edge crossed a texel. The cubic's blur barely
// depends on where between texels the read falls (and it is sharper all
// through). Its lobes can overshoot, so the result is held to what a
// stack can be
vec4 cacheCubic(sampler2D s, vec2 uv, vec2 texels) {
  vec2 pos = uv * texels - 0.5;
  vec2 c = floor(pos);
  vec2 f = pos - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (c - 0.5) / texels, t3 = (c + 2.5) / texels;
  vec2 t12 = (c + 0.5 + w2 / w12) / texels;
  vec4 r = MAP_FETCH(s, vec2(t12.x, t0.y)) * (w12.x * w0.y)
         + MAP_FETCH(s, vec2(t0.x, t12.y)) * (w0.x * w12.y)
         + MAP_FETCH(s, t12) * (w12.x * w12.y)
         + MAP_FETCH(s, vec2(t3.x, t12.y)) * (w3.x * w12.y)
         + MAP_FETCH(s, vec2(t12.x, t3.y)) * (w12.x * w3.y);
  r /= w12.x * (w0.y + w12.y + w3.y) + (w0.x + w3.x) * w12.y;
  return vec4(max(r.rgb, 0.0), clamp(r.a, 0.0, 1.0));
}
#endif
// A direction's cloud stack, read off the sky cache: the two keyframes that
// bracket this frame on the clouds' clock, each on its own azimuth ×
// elevation map, mixed by how far the frame has come from the first to the
// second. Each map is an equirectangular grid over the whole circle of
// azimuth (a texel to spare either side of its seam, so the bilinear read
// across the seam finds the far side's texels drawn and not clamped) or a
// window of it, its middle where the view stood when it was built; the
// renderer draws from the cache only while the view lies inside both
// windows. Below a map's foot the read clamps to its lowest row, where the
// stack has long since faded to nothing under the ground's own fade (the
// layers carry horizonFade, nil under the horizon)
vec4 cacheFetch(vec3 d) {
#ifdef CACHE_MOTION
  // Moved to the frame's moment. Each keyframe is a still of the stack at
  // its own moment, and mixed as they stand a drifting cloud sat still and
  // dissolved into its next place a keyframe later, a double edge between:
  // a step the eye caught every keyframe, plain to see as a crossfade. So
  // each is read where the cloud now at d stood at its moment: the first
  // back along the drift by the wind run since it, the second on along it
  // by the wind yet to run. Both then show the cloud where it is now, and
  // the mix is of two pictures of the same thing. The drift is both
  // keyframes' at d, each weighted by its cover there: at a cloud's leading
  // edge only the second has it at d, at the trailing edge only the first —
  // and neither has anything to move where both are clear. The reads are
  // kept inside the texels each keyframe holds
  vec2 ae0 = mapAngles(u_map0, d), ae1 = mapAngles(u_map1, d);
  vec4 f0 = FLOW_FETCH(mapUV(u_map0, ae0)), f1 = FLOW_FETCH2(mapUV(u_map1, ae1));
  vec2 v = (f0.xy + f1.xy) / max(f0.z + f1.z, 1e-3);
  // and each along the reshaping between them (MORPH_FRAG): the first by
  // the share of it done by now, the second back by the share still to do
  vec2 r = MAP_FETCH(u_morph, mapUV(u_map1, ae1)).xy;
  ae0 = mapAngles(u_map0, cacheShift(d, v, u_mapWind.x)) + r * u_mapMix;
  ae1 = mapAngles(u_map1, cacheShift(d, v, -u_mapWind.y)) - r * (1.0 - u_mapMix);
  ae0 = clamp(ae0, u_box0.xz, u_box0.yw);
  ae1 = clamp(ae1, u_box1.xz, u_box1.yw);
  vec4 k0 = cacheCubic(u_clouds, mapUV(u_map0, ae0), u_mapTexels.xy);
  vec4 k1 = cacheCubic(u_clouds2, mapUV(u_map1, ae1), u_mapTexels.zw);
  return mix(k0, k1, u_mapMix);
#else
  return cacheFetchStill(d);
#endif
}
#endif
${SNOWFLAKES}

void main() {
  // Normally the viewport is the whole canvas and these reduce to the obvious.
  // The light probe draws the same frame into a far smaller viewport — and
  // cube faces beside it — so the picture's shape has to come from u_aspect,
  // not from how many pixels happen to be drawing it.
  vec2 p = (gl_FragCoord.xy - u_frame.xy) / u_frame.zw;   // 0..1 (y is up)
  float aspect = u_aspect;

  // ── Lens droplets (rain only. Refract the UV before deciding the view direction, distorting the image itself) ──
  // u_lensDrops at 0 skips the whole block — and the rim darkening at the end, which keys off dropMask
  float dropMask = 0.0;
#ifdef FEAT_RAIN
  float dropAmt = smoothstep(0.05, 0.5, u_rain) * u_lensDrops;
  if (dropAmt > 0.001) {
    vec2 dg = p * vec2(aspect, 1.0) * 4.0;
    vec2 cell = floor(dg);
    float rc = hash12(cell);
    // attaches occasionally over a long cycle, lingers a while, then dries
    float cyc = u_time * 0.05 + rc * 9.0;
    float phase = fract(cyc);
    float active = step(0.6, hash12(cell + floor(cyc) * 0.618));
    float life = smoothstep(0.0, 0.04, phase) * smoothstep(0.55, 0.30, phase);
    vec2 dpos = vec2(0.25) + 0.5 * vec2(hash12(cell + 11.1), hash12(cell + 23.3));
    vec2 dv = fract(dg) - dpos;
    float r = 0.05 + hash12(cell + 31.7) * 0.08;
    float inside = smoothstep(r, r * 0.6, length(dv));
    float str = inside * life * active * dropAmt;
    p += dv * str * 2.2;
    dropMask = max(dropMask, str);
  }
#endif

  // ── View ray ──
  vec3 rd = viewRay(p * 2.0 - 1.0, u_cam.x, u_cam.y, u_cam.z, aspect);
#ifdef CACHE_BUILD
  // a sky cache's keyframe: not a camera's ray but this texel's direction on
  // the keyframe's azimuth × elevation map (u_frame is the whole map, so p
  // is the texel's middle, 0..1 across it)
  rd = dirFromAngles(u_map0.y + p.y * u_map0.w, u_map0.x + (p.x - 0.5) * u_map0.z);
#endif
  float el = asin(clamp(rd.y, -1.0, 1.0));
  float h = clamp(el / (PI * 0.5), 0.0, 1.0);   // horizon=0, zenith=1

  // ── Sun and day/night ──
  vec3 sunDir = dirFromAngles(u_sun.x, u_sun.y);
  float sunEl = sunDir.y;                      // sine of elevation, -1..1
  // Daylight falls away slowly through twilight: at sunset it is still
  // three fifths of noon, a fifth at civil dusk, gone by nautical. It used
  // to be a quarter by sunset — a sunset sky that was already dim, under a
  // wash of one warm color. Photographs expose for the sky, and that is
  // the look this draws
  float dayF = smoothstep(-0.17, 0.14, sunEl);
  float nightF = 1.0 - dayF;
  // the deep night the stars and the rest of the night sky's light keep to:
  // in after civil dusk, full by nautical — not the twilight nightF still
  // carries, which would put stars on a sunset
  float starF = 1.0 - smoothstep(-0.22, -0.08, sunEl);
  float sunsetF = smoothstep(0.35, 0.02, abs(sunEl));

  // ── Severity of the weather (rebuilt from rain/snow/wind instead of the old "storm") ──
  float gloom = clamp(max(u_rain, max(u_snow * 0.5, u_wind * 0.7)), 0.0, 1.0);
  float churn = clamp(u_wind * 0.9 + u_rain * 0.3, 0.0, 1.0);
#ifdef FEAT_CBVOL
  // (the crossfade's second draw, only where it can differ from the first —
  // see cbXfadeSkip)
#ifdef CLOUD_SPLIT
  if (u_xfade > 0.0 && u_cloudMode < 0.5 && cbXfadeSkip(rd, gloom)) { FRAG_OUT = vec4(0.0); return; }
#else
  if (u_xfade > 0.0 && cbXfadeSkip(rd, gloom)) { FRAG_OUT = vec4(0.0); return; }
#endif
#endif

  // How much this pixel should reach past sRGB, accumulated by the sections
  // below (magic hour, stars, moon, sun, lightning) and spent at the very end.
  // Only saturated light sources claim it — the clouds deliberately don't, since
  // their sunlit edges are small and high-frequency and widening them would
  // harden the outline.
  //
  // Invariant: a claim is the *fraction of the pixel that source contributes* —
  // the same weight it composites with, bleed factors included. Claim more and
  // you widen whatever lies underneath: exp(-sunAng * 4.0) alone still reads 0.1
  // a third of a radian out, which drags a whole quadrant of plain blue sky with
  // the sun.
  float wide = 0.0;

  // ── The sky's color in this direction: gradient, magic hour, anti-twilight ──
  // Held display-encoded as disp rather than decoded straight away: every
  // overlay() below would only re-encode it. See the note on disp at the clouds.
  vec3 disp = skyBase(rd, el, h, sunDir, sunEl, dayF, sunsetF, wide);
  // kept as it is here, before the polarizer: the air in front of a tower
  // or a distant cumulus is this sky's own color (see their aerial perspective)
  vec3 airSky = disp;

  // ── Circular polarizer ──
  // Applied here on purpose: this is the scattered skylight, and it is the only
  // thing a CPL acts on. Everything composited after this point — clouds (Mie
  // scattering, essentially unpolarized), the sun, the moon, the stars — is
  // direct or depolarized light and passes through untouched. That ordering is
  // what makes the clouds "pop": the sky behind them drops and they do not.
  float dop = skyPolarization(rd, sunDir);
  // Where the ring is turned to, and how much of this pixel's sky it took.
  // Both are read again below: the aim by the sea, the cut by the haze
  float polAim = 0.0;
  float polCut = 0.0;
#ifdef FEAT_POLARIZER
  if (u_pol.x > 0.001) {
    vec3 sky = L(disp);
    // The e-vector is perpendicular to the scattering plane, so it already lies
    // across the view ray; measure its angle in the frame's own basis, or the
    // filter would not track the camera as it swings.
    vec3 fwd = dirFromAngles(u_cam.y, u_cam.x);
    vec3 camRight = normalize(cross(vec3(0.0, 1.0, 0.0), fwd) + vec3(1e-6, 0.0, 0.0));
    vec3 camUp = cross(fwd, camRight);
    // The ring is aimed, the way a photographer aims it: turned so that the
    // middle of the frame is darkened most, and the given angle is a turn
    // from there. Held fixed in the frame instead, the filter sat at 45° to
    // the sky's polarization in whole ranges of framings — the sun mid-high
    // and off to one side is the common case — where a filter at 45° passes
    // exactly as much as none, and the "strong" preset did nothing visible.
    // (The e-vector's angle turns across the frame, so the aim is only right
    // at the middle; that falloff toward the edges is the real filter's.)
    // Looking straight at the sun or away from it the aim is undefined, and
    // so is the effect, so any aim will do: horizontal
    vec3 e0 = cross(fwd, sunDir);
    float e0len = length(e0);
    e0 = e0len > 1e-3 ? e0 / e0len : camRight;
    polAim = atan(dot(e0, camUp), dot(e0, camRight));
    vec3 e = normalize(cross(rd, sunDir) + vec3(1e-6));
    float ePhi = atan(dot(e, camUp), dot(e, camRight));

    float tr = polarizerTransmission(dop, ePhi, polAim);
    // the rejection alone, without the flat stop loss — negative where the
    // ring is turned to pass the polarized light and the band brightens
    polCut = 1.0 - tr / mix(1.0, 0.40, u_pol.w);
    sky *= tr;

    // the veil a polarizer removes is multiply-scattered white light, so what
    // survives reads more saturated than the darkening alone would explain.
    // dot() against the Rec.709 coefficients is a real luminance here — in the
    // old gamma-encoded pipeline it never was. Keyed to what was actually
    // rejected: a ring turned to brighten the band takes no veil away
    if (u_pol.z > 0.001) {
      float lum = dot(sky, vec3(0.2126, 0.7152, 0.0722));
      sky = max(mix(vec3(lum), sky, 1.0 + u_pol.z * max(polCut, 0.0)), 0.0);
    }
    disp = encodeSrgb(sky);
  }
#endif

  // overcast and severe weather
  disp = skyWeather(disp, dayF, gloom);

  // into linear light for the part of the sky that is added light
  vec3 sky = L(disp);

  // the cloud-stack pass (mode 1) writes only the clouds, so the night sky's
  // light below — the dearest of it, the star grids — is not drawn there
  bool skyLight = SKY_LIGHT;
${CELESTIAL_LIGHT}
  // ── Lightning (computed before the clouds so it lights them too) ──
  float flash = 0.0;
  // the slot and its phase are read again after the clouds, for the bolt
  float ltCell = floor(u_time * 0.55);
  float ltPh = fract(u_time * 0.55);
  {
    float p1 = hash11(ltCell);
    float thresh = mix(1.05, 0.55, u_thunder);   // never fires when thunder=0
    if (p1 > thresh) {
      flash = exp(-ltPh * 9.0) * (0.65 + 0.35 * sin(ltPh * 70.0 + p1 * 30.0));
    }
  }
#ifdef CACHE_BUILD
  // a keyframe is shown for dozens of frames and a flash lasts a handful:
  // built in, a flash would be smeared across the keyframe's whole span, or
  // missed. So it is built dark and the flash laid on in the composite
  flash = 0.0;
#endif

  // ── Clouds, precipitation: back to display space ──
  // From here to the snow, every step is an overlay() — a wash authored as a
  // display-space blend — save the one halo marked below. overlay() pays an
  // encode and a decode (six pow()s) per call, per pixel, and back to back the
  // decode of one only feeds the encode of the next. So this whole stretch
  // stays encoded as disp and pays the pair once. That is exact, not an
  // approximation: encodeSrgb(L(x)) is x for any x >= 0, and a mix() of
  // non-negative colors with a weight in 0..1 cannot leave that range — every
  // alpha below is within 0..1 and every color non-negative.
  disp = encodeSrgb(sky);

  // ── Shared setup for the cloud layers (intersection of view ray × cloud plane) ──
  float rdY = max(rd.y, 0.03);
  float horizonFade = smoothstep(0.0, 0.24, rd.y);
  float az = atan(rd.x, rd.z);
  // the cloud plane's coordinate system is world xz; fold the sun direction onto the same plane
  vec2 ldir = normalize(sunDir.xz + vec2(1e-4, 1e-4));
  // display-encoded: this tints the cloud palette, which is authored there
  vec3 cloudSun = mix(vec3(1.05, 1.0, 0.95), vec3(1.15, 0.50, 0.22), sunsetF * min(u_sunset.x, 1.0));
  cloudSun = mix(cloudSun, cloudSun * vec3(1.0, 0.78, 0.62), sunsetF * clamp(u_sunset.x - 1.0, 0.0, 1.0) * 0.6);
  // and redder still once the sun is under: what still reaches the high clouds has come the long way
  cloudSun *= mix(vec3(1.0), vec3(1.0, 0.72, 0.58), smoothstep(0.02, -0.06, sunEl));

  // the cloud plane's projection scale (= altitude). Higher layers are larger, so the same lump looks smaller
  const float ALT_HIGH = 3.2;
  const float ALT_MID = 1.8;
  const float ALT_LOW = 0.95;
  // The cumulus's base plane, and the size of its lumps. A plane's alt sets
  // both how far off a lump at a given elevation is and, the field being one
  // unit to a feature, how big it is against that distance — so read at
  // ALT_LOW × 2.5 with the field at its own size, a lump was a fifth of the
  // base's height across and a fair sky came out a scatter of white flecks,
  // an altocumulus. A fair-weather cumulus is about as wide as its base is
  // high or more (a base a kilometre and a half up, lumps one to three
  // across), so the field is read CU_L times coarser: the plane at alt / CU_L
  // and the wind's offset with it, which leaves the lumps where they were in
  // the world and moving across the sky at the same rate, only CU_L times
  // larger (and the motion a sky cache reads, k / alt, unchanged)
  const float CU_L = 2.0;
  const float CU_ALT = ALT_LOW * 2.5 / CU_L;
  // drawn out along the wind (x on the plane), a lump a little longer than
  // it is broad, as the shear drags its turrets out
  const float CU_STR = 1.15;
  // the top of the slab over the base, as a fraction of the base's height:
  // as deep again, a mediocris about as tall as it is wide. The climb
  // between the planes is read at four heights (see the cumulus), and once
  // the shift between two of them outgrows a lump the climb steps over it —
  // a crown floating clear above its base. So the depth is held to at most
  // CU_KF field units of shift in all, a lump and a half, which takes over
  // from some forty degrees down: the far lumps are drawn shallower than
  // they stand, still one cloud each
  const float CU_K = 1.0;
  const float CU_KF = 2.0;
  // how far the crown is carried downwind over its base, per unit of the
  // slab's depth: the wind aloft is the stronger, so a lump leans with it
  const float CU_LEAN = 0.35;
  // how far under the threshold the base's density is read (its early-out
  // set below that), for the climb and the fractus's gate
  const float CU_M = 0.15;
  // how the lump narrows as it climbs: at height u (of the slab) it
  // reaches as far as the density stands CU_W u² over the threshold
  const float CU_W = 0.06;
  // how far from the sun a lump is lit from behind (keep backlitInView's
  // cumulus gate at the same reach): CU_BACK under a low sun, out to
  // CU_BACK_DAY under one well up, which models a lump's far side wherever
  // the eye looks across the lump toward it
  const float CU_BACK = 1.0;
  const float CU_BACK_DAY = 1.3;
  // the veil of fibres round a lump: how far out it reaches (in depth under
  // the dome), how much further per unit of the lumps' fall downwind, and its
  // alpha at its thickest
  const float CU_FR = 0.16;
  const float CU_FTAIL = 0.10;
  const float CU_FV = 0.36;
  // a cloud genus with amount 0 is skipped entirely — a clear sky costs almost nothing.
  // So is every plane layer below the horizon: each one's alpha carries
  // horizonFade, which is exactly zero there (half of every skybox bake)
  bool above = horizonFade > 0.0;
  float ramp = 0.08 + 0.14 * (1.0 - rdY);   // widen near the horizon to suppress aliasing

  // In the split variant the stack accumulates as one wash (see OVER). Mode 0
  // evaluates it here and applies it below; mode 1 evaluates it and stops
  // there, writing it out for a later composite; mode 2 skips it and reads
  // that composite instead — which is why every layer's gate carries stack.
#ifdef CLOUD_SPLIT
  vec3 cC = vec3(0.0);
  float cT = 1.0;
#endif
#if defined(CACHE_BUILD) && defined(CACHE_MOTION)
  // the stack's motion, accumulated as its colour is (see OVERM)
  vec2 mvP = vec2(0.0);
  float mvW = 0.0;
#endif
  bool stack = CLOUD_STACK;
${UPPER_CLOUDS}${THUNDERHEAD_LAYER}${LOW_CLOUDS}
  // ── Light leaking in under the cloud base ──
  // Even under a thick deck covering the whole sky, right along the horizon
  // distant light having passed beneath the clouds breaks through and
  // brightens things. This single band is usually what sells a rain-cloud sky.
  float deck = max(u_mid.z, max(u_mid.x, u_low.x));
  if (deck > 0.01 && stack) {
    vec3 leak = mix(vec3(0.055, 0.058, 0.066), vec3(0.70, 0.70, 0.63), dayF);
    leak = mix(leak, vec3(0.86, 0.60, 0.40), sunsetF * 0.7);
    float band = smoothstep(0.22, 0.005, rd.y) * smoothstep(-0.02, 0.02, rd.y);
    OVERM(leak, band * deck * 0.88, vec2(0.0));
  }

#ifdef FEAT_SHAFTS
  // ── Rain shafts (praecipitatio, and virga where it never lands) ──
  // A grey curtain hanging from a distant cloud base toward the ground: the
  // one sign that says it is raining over there. They hang in the band
  // between the horizon and the base, under whichever of two things is
  // raining — a cumulonimbus tower, or a cell of heavier rain in the
  // nimbostratus deck. A thunderstorm's tower rains whether or not it is
  // raining here, so thunder alone is enough to give it shafts.
  //
  // Laid after the light leaking in under the base, not before it: a
  // curtain stands in front of that bright distance and darkens it, and
  // under it the leak's band washed the shafts out to nothing. Before the
  // scud, though, which races by far nearer than any of this
  float shaftRain = max(u_rain, step(0.001, u_thunder) * step(0.05, u_low.w) * 0.5);
  // the tower's scale, as there: a nearer storm's base stands higher, and
  // its curtains hang from it
  float cbSS = cbScale(u_cbFeat.z);
  float shTop = max(0.20, sin(min(0.2025 / cbSS, 1.5)));
  if (shaftRain > 0.01 && stack && rd.y > -0.01 && rd.y < shTop) {
    // tilted with the wind: the air the rain falls through moves slower than
    // the cloud that drops it, so the curtain trails behind its cloud the
    // lower it hangs — sampled at the azimuth the rain left the base from
    float lean = 0.10 + 0.40 * u_wind;
    float azw = az + u_windOff * 0.15;
    // the tower's own thrust, read off the same field the cumulonimbus is cut
    // from (see that block), so the curtain hangs only where a tower stands.
    // Unrelated noise here would rain out of an empty sky. (Read as the
    // tower reads it, through vnoiseHQ: it rides the storm's clock, and the
    // curtain stepped with it, column by column)
    float cbP = 0.0, cbBase = 0.12;
#ifdef FEAT_CB
    if (u_low.w > 0.001) {
      float cbAmtS = max(u_low.w, 0.30) * (1.0 - gloom * 0.6);
      float azT = azw - lean * max(sin(0.1304 / cbSS) - rd.y, 0.0);
      float massS = cbMass(azT);
      float riseS = pow(max(massS - 0.42, 0.0) * 4.6, 1.5) * (1.05 + 1.35 * cbAmtS);
      // only a grown tower rains, and only from its core: the flanks of the
      // footprint, where the mass is thin, stay dry
      cbP = smoothstep(0.60, 1.40, riseS) * smoothstep(0.05, 0.30, u_low.w);
      // a bigger tower's base spreads wider and lower over the ground, so it
      // stands a little higher on screen (the tower's baseY, taken back
      // from the storm's own sky to the real one)
      cbBase = sin(asin(0.12 + 0.06 * smoothstep(0.6, 2.0, riseS)) / cbSS);
    }
#endif
    // the deck: rain falls from all of it, but heavier in cells, and only
    // the cells show as shafts against the lighter rain round them. The more
    // it rains the more of the deck is a cell
    float dkP = 0.0;
    if (u_mid.z > 0.02 && u_rain > 0.01) {
      float azD = azw - lean * max(0.18 - rd.y, 0.0);
      float cell = fbm2(vec2(sin(azD), cos(azD)) * 1.45 + vec2(13.0, u_evo * 0.05));
      float cut = 0.62 - 0.20 * u_rain;
      dkP = smoothstep(cut, cut + 0.18, cell) * smoothstep(0.05, 0.5, u_mid.z)
          * smoothstep(0.01, 0.30, u_rain);
    }
    float pres = max(cbP, dkP);
    if (pres > 0.002) {
      // where the curtain starts: just under the base it hangs from (the
      // deck's base is where the plane layers fade into the horizon)
      float base = (cbP * cbBase + dkP * 0.18) / (cbP + dkP);
      float t = rd.y / base;   // 0 at the horizon, 1 at the base
      // the grain, sheared by the same lean as the presence above
      float aS = azw - lean * max(base - rd.y, 0.0);
      vec2 gr = shaftGrain(aS, rd.y);
      float sheet = smoothstep(0.20, 0.80, gr.x);
      // how far down the rain gets before it evaporates. Heavy rain reaches
      // the ground; a light shower is virga, gone by mid-height. Not at one
      // height across the curtain, either — each sheet runs out at its own
      float reach = mix(0.45, 1.25, smoothstep(0.10, 0.65, shaftRain));
      reach *= 0.70 + 0.35 * sheet + 0.20 * gr.y;
      float fall = smoothstep(1.0 - reach, 1.0 - reach + 0.50, t);
      // densest just under the base, thinning as it falls; and soft into the
      // base itself, never a hard top edge
      float hang = fall * smoothstep(1.12, 0.70, t) * mix(0.65, 1.0, t);
      // the sheets and streaks modulate the curtain, they are not the
      // curtain: cut to lines it reads as a barcode
      float a = pres * hang * (0.50 + 0.50 * sheet) * (0.70 + 0.30 * smoothstep(0.25, 0.75, gr.y));
      // below the horizon is the ground; let the curtain meet it, not cross it
      a *= smoothstep(-0.01, 0.006, rd.y);
      // the air in front of a shaft kilometres off washes it toward the
      // horizon, as it does the tower's foot — but a heavy curtain still
      // shows down to the ground
      float air = 1.0 - exp(-(0.35 + 0.40 * u_haze) * 0.05 * mix(1.0, pow(cbSS, 0.6), cbP / (cbP + dkP)) / max(rd.y, 0.02));
      a *= 1.0 - air * 0.55;
      a *= 0.70 + 0.30 * smoothstep(0.05, 0.6, shaftRain);
      if (a > 0.002) {
        // a curtain of drops is lit like a thin cloud: mostly by the sky, so
        // the cloud palette's shade — greyer than the shade, though, since
        // what is above falling rain is the cloud, not blue sky. Left blue,
        // a typhoon's curtains came out a steel blue on a grey horizon
        vec3 ambient, glow, sunL, shade, moon, leaden;
        float diffuse;
        cloudLight(dayF, nightM, sunsetF, cloudSun, 0.0, ambient, glow, sunL, shade, moon, leaden, diffuse);
        vec3 col = mix(shade, ambient + glow, 0.15);
        col = mix(col, vec3(dot(col, vec3(0.30, 0.59, 0.11))), 0.40);
        // and from the side by a sun that is not behind the deck: drops
        // scatter forward, so the curtain is brightest toward the sun, but a
        // low sun across it still lights it — the orange curtains of an
        // evening shower. Toward the sunlit color, not added over the shade:
        // a lit curtain is the light it scatters, and the blue of the shade
        // under it turns an orange curtain a muddy pink
        vec2 hs = normalize(sunDir.xz + vec2(1e-5)), hr = normalize(rd.xz + vec2(1e-5));
        float fwd = 0.5 + 0.5 * dot(hs, hr);
        float side = (1.0 - diffuse) * (0.40 + 0.60 * fwd * fwd) * (0.80 + 0.40 * gr.y);
        col = mix(col, sunL * 1.15 + ambient * 0.10, clamp(side * 1.05, 0.0, 1.0));
        col = mix(col, leaden, gloom * 0.80 * (1.0 - side * 0.6));
        // and a lit curtain shows more than a shaded one: the drops scatter
        // the sun toward us against the shadow of the storm behind them
        a *= 1.0 + 0.60 * side * sunsetF;
        col += moon * 0.2;
        col += flash * vec3(0.75, 0.80, 1.0) * 0.40;
        OVERM(col, clamp(a, 0.0, 1.0), MV_AZ(0.15));
      }
    }
  }
#endif

  // ── Pannus (ragged scud beneath rain clouds) ──
  // Dark fragments racing fast beneath the cloud base. Layering dark shapes
  // over the bright leaking horizon reads as "there's another layer beneath
  // the thick deck", adding depth.
  // Near the horizon the cloud plane's projection diverges and high
  // frequency breaks down, so squeeze this into a band and stretch the
  // threshold's ramp wide to dissolve it into an outline-less haze instead.
#ifdef FEAT_CLOUD_LAYERS
  float fband = smoothstep(0.015, 0.075, rd.y) * smoothstep(0.42, 0.10, rd.y);
  if (u_mid.z > 0.02 && fband > 0.001 && stack) {
    vec2 fuv = planeUV(rd, rdY, ALT_LOW * 0.42, u_windOff * 2.4) + 77.0;
    float pedge = 0.90 - u_mid.z * 0.22;
    vec3 fr = cloudField(fuv, churn + 0.45, ldir, pedge, ramp * 2.2, pedge - 0.01);
    vec3 fcol = mix(vec3(0.030, 0.033, 0.040), vec3(0.26, 0.27, 0.29), dayF);
    OVERM(fcol, fr.x * u_mid.z * fband * 0.80, MV_PLANE(ALT_LOW * 0.42, 2.4));
  }
#endif

  // ── Applying the stack (the split variant) ──
#ifdef CLOUD_SPLIT
  if (u_cloudMode > 1.5) {
    // Composite: the stack was drawn at its own resolution in mode 1. The 22°
    // halo goes beneath all of it here rather than between the cirrostratus
    // and the layers above — the one place the split departs from one pass
#ifdef FEAT_HALOS
    vec3 halo = iceHalo(rd, el, sunDir, sunAng, sunVis, moonDir, moonAng, moonVis, nightF);
    if (halo.r + halo.g + halo.b > 0.0) disp = encodeSrgb(L(disp) + halo);
#endif
    // sampled where this pixel's ray was cast — after any lens droplet bent
    // it — since mode 1 drew the stack for the undistorted rays over the same
    // 0..1 frame
#ifdef CLOUD_CACHE
    // (the sky cache: read by direction, the ray as bent, from the
    // keyframes either side of this frame — see cacheFetch)
    vec4 ct = cacheFetch(rd);
    // The flash the keyframes were built without (see the lightning). Every
    // layer takes it in last and linearly — cloudColor's 0.35..1 by density,
    // the towers' and the decks' own 0.4..0.6 — so what it adds through the
    // whole stack is near enough the flash times the stack's own cover; 0.6
    // is that weight across the densities a lit cloud has. An approximation:
    // a thin layer over a thick one is lit as the two together
    ct.rgb += flash * vec3(0.75, 0.80, 1.0) * 0.6 * (1.0 - ct.a);
#else
    vec4 ct = CLOUD_FETCH(p);
#endif
    cC = ct.rgb;
    cT = ct.a;
  } else if (u_cloudMode > 0.5) {
    FRAG_OUT = vec4(cC, cT);
#if defined(CACHE_BUILD) && defined(CACHE_MOTION)
    // the keyframe's second target: its velocity, times the stack's cover so a
    // bilinear read of it weights each texel as the stack does, and the cover
#ifdef CACHE_PASSES
    // (as a second pass into that target, where a program that writes two is
    // compiled again at its first draw, with everything waiting: Direct3D)
    if (u_cachePass > 0.5) FRAG_OUT = vec4(mvP / max(mvW, 1e-6) * (1.0 - cT), 1.0 - cT, 0.0);
#else
    gl_FragData[1] = vec4(mvP / max(mvW, 1e-6) * (1.0 - cT), 1.0 - cT, 0.0);
#endif
#endif
    return;
  }
  disp = disp * cT + cC;
#ifdef FEAT_PARHELIA
  // The stack here is all its layers as one, and the ice that makes the parhelion is
  // in it: laid under, as the halo is, the parhelion would go dim just where its
  // cloud is thick. So it goes over, through what lies in front of it, which is
  // what the stack lets through less what the ice takes
  if (u_cloudMode > 1.5) {
    float parheliaT;
    vec4 parhelion = parhelia(rd, el, rdY, horizonFade, sunDir, sunVis, cloudSun, gloom, parheliaT);
    if (parhelion.a > 0.0) {
      disp = encodeSrgb(mix(L(disp), parhelion.rgb, parhelion.a * min(cT / max(parheliaT, 0.01), 1.0)));
    }
  }
#endif

#ifdef FEAT_RAYS
  // ── Crepuscular rays ──
  // Sunlight through the gaps in a cloud deck lights the air it crosses, and
  // the lit air between the shadows reads as shafts fanning out from the
  // sun. The cloud stack's alpha is the deck's transmittance, pixel by pixel,
  // so a march along the line toward the sun's place on screen, summing what
  // gets through, is how much sunlit air stands between this pixel and the
  // sun — the shadow-volume integral in screen space. Only here, in the
  // composite, where that stack exists to be read; jittered per pixel so the
  // march's steps do not band
  if (u_cloudMode > 1.5 && u_rays > 0.001 && sunVis > 0.0) {
    vec3 proj = projectDir(sunDir, u_cam.x, u_cam.y, u_cam.z, aspect);
    float near = proj.z > 0.0 ? smoothstep(2.4, 1.2, max(abs(proj.x), abs(proj.y))) : 0.0;
    if (near > 0.0) {
      vec2 sunPos = proj.xy * 0.5 + 0.5;
      vec2 dp = sunPos - p;
      const int N = 24;
      float jitter = fract(52.9829189 * fract(0.06711056 * gl_FragCoord.x + 0.00583715 * gl_FragCoord.y));
      float lit = 0.0, wsum = 0.0;
      for (int i = 0; i < N; i++) {
        float f = (float(i) + jitter) / float(N);
        vec2 q = clamp(p + dp * f, 0.0, 1.0);
        float wgt = 1.0 - f * 0.5;
#ifdef CLOUD_CACHE
        lit += cacheFetchStill(viewRay(q * 2.0 - 1.0, u_cam.x, u_cam.y, u_cam.z, aspect)).a * wgt;
#else
        lit += CLOUD_FETCH(q).a * wgt;
#endif
        wsum += wgt;
      }
      // squared: a line half in cloud is a shadow, not half a shaft
      float shaft = lit / wsum;
      shaft *= shaft;
      // the shafts show against the sky near the sun, and most when the sun
      // is low and the air it crosses is long
      float glow = exp(-sunAng * 1.5) * near * sunVis * u_rays
                 * (0.35 + 0.65 * smoothstep(0.6, 0.05, sunDir.y));
      vec3 shaftCol = L(mix(vec3(1.0, 0.95, 0.85), vec3(1.05, 0.62, 0.35), sunsetF));
      disp = encodeSrgb(L(disp) + shaftCol * shaft * glow * 1.2);
    }
  }
#endif
#endif

#ifdef FEAT_SCENERY
  disp = placedCloud(disp, rd, u_bank0, sunDir, dayF, sunsetF);
  disp = placedCloud(disp, rd, u_bank1, sunDir, dayF, sunsetF);
#endif
${GROUND_AND_SEA}
#ifdef FEAT_SCENERY
  disp = drawLighthouse(disp, rd, dayF, 2.0 * tan(0.5 * u_cam.z) / max(u_frame.w, 1.0));
  float lamps = placedLight(rd, u_lamp0, u_sea.x) + placedLight(rd, u_lamp1, u_sea.x);
  disp += vec3(1.0, 0.74, 0.41) * lamps;
#endif
${PRECIPITATION}
  // ── Haze/mist (the shorter the visibility, the further out — toward the horizon — it crushes white) ──
  if (u_haze > 0.001) {
    vec3 hazeCol = mix(vec3(0.10, 0.11, 0.13), vec3(0.78, 0.80, 0.83), dayF);
    hazeCol = mix(hazeCol, hazeCol * vec3(1.10, 0.98, 0.90), sunsetF * 0.7);
    hazeCol = mix(hazeCol, hazeCol * vec3(0.38, 0.40, 0.45), gloom);
    // thin haze only crushes the horizon; the thicker it gets, the higher it climbs toward the zenith, covering the whole sky
    float reach = mix(0.22, 1.0, u_haze * u_haze);
    // measured from the horizon either way: the ground and the water close
    // below the eye sit behind as little air as the sky high above it
    float hh = clamp(abs(el) / (PI * 0.5), 0.0, 1.0);
    float hz = u_haze * mix(1.0, reach, smoothstep(0.0, 0.45, hh));
    // cutting haze is half the reason to carry the filter — by as much as
    // the filter actually took from this pixel's sky, so a ring turned to
    // brighten the band leaves the haze alone
    hz *= 1.0 - max(polCut, 0.0) * 0.6;
    sky = overlay(sky, hazeCol, clamp(hz, 0.0, 0.96));
  }

  // ── Lens flare (only while the sun is on screen. An artifact inside the lens, so screen space) ──
  if (sunVis * u_lensFx.x > 0.001) {
    vec3 proj = projectDir(sunDir, u_cam.x, u_cam.y, u_cam.z, aspect);
    if (proj.z > 0.0) {
      vec2 sunPos = proj.xy * 0.5 + 0.5;
      vec2 axis = vec2(0.5, 0.5) - sunPos;   // the optical axis from the sun to screen center
      // weaken the further it strays off-screen
      float onScreen = smoothstep(1.6, 0.9, max(abs(proj.x), abs(proj.y)));
      float fl = sunVis * smoothstep(0.02, 0.18, sunEl) * onScreen * u_lensFx.x;
      vec3 flare = vec3(0.0);
      // ghosts lined up along the optical axis (each a different color, from chromatic aberration)
      flare += L(vec3(1.0, 0.75, 0.45)) * 0.055 * ghost(p, sunPos + axis * 0.45, 0.030, aspect);
      flare += L(vec3(0.45, 1.0, 0.60)) * 0.045 * ghost(p, sunPos + axis * 0.75, 0.018, aspect);
      flare += L(vec3(0.55, 0.65, 1.0)) * 0.050 * ghost(p, sunPos + axis * 1.35, 0.055, aspect);
      flare += L(vec3(1.0, 0.55, 0.75)) * 0.035 * ghost(p, sunPos + axis * 1.80, 0.095, aspect);
      // a large, faint colored ring
      float rg = length((p - (sunPos + axis * 1.1)) * vec2(aspect, 1.0));
      flare += L(vec3(0.9, 0.75, 1.0)) * 0.030 * smoothstep(0.012, 0.0, abs(rg - 0.16));
      // an anamorphic-ish horizontal streak
      vec2 dsun = (p - sunPos) * vec2(aspect, 1.0);
      flare += L(vec3(0.8, 0.85, 1.0)) * 0.10 * exp(-abs(dsun.y) * 60.0) * exp(-abs(dsun.x) * 4.0);
      sky += flare * fl;
    }
  }

  // the droplet rim and the vignette are both display-space, so they share one encode
  disp = encodeSrgb(sky);

  // the rim of a lens droplet: bleeds slightly dark
  if (dropMask > 0.0) {
    disp = mix(disp, disp * 0.88 + vec3(0.03), clamp(dropMask, 0.0, 1.0) * 0.55);
  }

  // ── Vignette ──
  // Display-referred, unlike the polarizer above. A polarizer is a real
  // transmission and belongs in linear light; a vignette is a chosen falloff that
  // was dialled in on encoded values, and multiplying linear light by the same
  // factor lands visibly weaker (0.5 goes to 0.48 instead of 0.45).
  sky = L(disp * (1.0 - 0.22 * u_lensFx.y * length(p - vec2(0.5, 0.45))));

  // ── Linear light → display ──
  // Everything above this line is linear scene light and may run far past 1.0
  // (the sun's core, a lightning flash). Everything below is display-referred:
  // the film grade, the gamut conversion and the dither all keep their original
  // meaning only in encoded values, so they stay on this side of the encode.
  sky = encodeSrgb(tonemap(max(sky, 0.0)));

  // ── Color filter ──
  if (u_filtAmt > 0.001) {
    float lum = dot(sky, vec3(0.2126, 0.7152, 0.0722));
    vec3 g = mix(vec3(lum), sky, u_filtSat) * u_filtTint;
    g = g * (1.0 - u_filtLift) + u_filtLift;   // lift only the blacks (whites don't move)
    sky = mix(sky, g, clamp(u_filtAmt, 0.0, 1.0));
  }

  // ── Wide gamut ──
  if (u_p3 > 0.5) {
    // Reading the untransformed values as P3 numbers gives "the same nominal
    // color, at the highest purity P3 can express" — so reaching past sRGB is
    // exactly undoing part of the conversion. wide=0 is appearance-preserving,
    // wide=1 degenerates to the naive over-saturated flip; nothing in between
    // can blow up, and no new color literal is needed.
    sky = mix(srgbToDisplayP3(sky), sky, clamp(wide, 0.0, 1.0) * ${GAMUT_REACH.toFixed(4)});
  }

  // dither (to prevent banding). Last, so it lands in whatever space the 8-bit
  // drawing buffer actually quantizes
  sky += (hash12(gl_FragCoord.xy + fract(u_time)) - 0.5) * (2.0 / 255.0);

#ifdef FEAT_CBVOL
  // (laid over the last draw at its share, inside the crossfade: see blendOver)
  FRAG_OUT = vec4(sky, u_xfade > 0.0 ? u_xfade : 1.0);
#else
  FRAG_OUT = vec4(sky, 1.0);
#endif
}
`;
