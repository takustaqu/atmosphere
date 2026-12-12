// GLSL for sky.ts. The order of the interpolations there defines the shader.
import { NOISE_SIZE } from '../noise.js';

export const CLOUD_FIELDS = `
// ── Clouds ──────────────────────────────────────────────
// cloud field density and lit-ness (x=density 0..1, y=lit-ness -1..1, z=raw density value)
// the difference against a resample shifted slightly toward the sun becomes lit/shadowed
//
// clear is the raw density at or below which the caller draws nothing at all —
// the lower edge of whichever smoothstep its alpha is cut with. Below it the
// lit-ness is never looked at, so the resample is skipped; and where even the
// most the detail octaves could add would not lift the density past it, the
// detail is skipped too. Both are exact: fbm is a sum of texels in 0..1 under
// weights that total FBM_MAX, so that is a hard ceiling, not an estimate.
const float FBM_MAX = 0.96875;
vec3 cloudField(vec2 cuv, float churn, vec2 ldir, float edge, float ramp, float clear) {
  // shape evolution: the warp field itself drifts slowly, so the silhouette
  // crumbles and reassembles over time
  // (u_evo is integrated on the CPU side, so the offset doesn't jump even when the wind picks up)
  vec2 q = cuv + (0.30 + churn * 0.34) * vec2(
    fbm(cuv * 1.6 + u_evo),
    fbm(cuv * 1.6 - u_evo * 0.8)
  );
  // detail drifts at a different speed from the base, so edges erode and reform gradually.
  // rides u_evo rather than u_time: the CPU integrates it, so the phase
  // survives u_time's wrap, and the rate follows the wind like the rest of
  // the cloud motion (the factors reproduce the old u_time × 0.026 / 0.017
  // at light wind)
  vec2 drift = vec2(u_evo * 0.33, -u_evo * 0.21);
  float base = fbm(q);
  float dmax = (base * 0.72 + FBM_MAX * 0.28 - 0.5) * 2.2 + 0.5;
  if (dmax <= clear) return vec3(0.0, 0.0, dmax);
  float detail = fbm(q * 3.3 + 17.0 + drift);
  float dcomb = (base * 0.72 + detail * 0.28 - 0.5) * 2.2 + 0.5;
  float den = smoothstep(edge - 0.01, edge + ramp, dcomb);
  float lit = 0.0;
  if (dcomb > clear) {
    vec2 ql = q + ldir * 0.16;
    float dl = fbm(ql) * 0.72 + fbm(ql * 3.3 + 17.0 + drift) * 0.28;
    // ×4 saturates immediately into flat blocks of light and dark, so keep it gentle
    lit = clamp((dcomb - dl) * 2.5, -1.0, 1.0);
  }
  return vec3(den, lit, dcomb);
}

// Value noise with the blend done here rather than by the texture unit.
//
// vnoise lets the sampler's bilinear filter interpolate the lattice, and the
// filter's weights are not continuous: GPUs carry the position between two
// texels in a handful of bits (eight is common), so across one lattice cell
// the noise climbs in ~256 flat steps. Invisible in a cloud's texture — but
// the cumulonimbus raises its thrust, a function of azimuth alone, through a
// steep power, and each step became a jump in where the silhouette's edge
// sits: every column of the flank shifted on its own, and the edge broke up
// into vertical hairline streaks. Reading the four corners at their texel
// centers (vnoise of an integer point is exactly one texel) and mixing them
// in full float precision gives the same field without the staircase. The
// four corners come in one fetch, from a copy of the lattice with each
// texel's square of four in its channels (u_noiseQ, see noiseQuads) — the
// same 8-bit values the four reads of vnoise found.
//
// The staircase is in time as well. The storm's clock slides its reads
// along the lattice by a few thousandths of a cell a frame, so a filtered
// read sits still for several frames and then jumps a step — and the reads
// that ride the clock are the ones nothing else moves across a stretch of
// sky: a turret reads its thrust once, at its center, and the whole head
// jumped together, the crown rattling up in steps as it grew; the anvil's
// plate, fed by the same read, spread and shrank in steps a turret at a
// time; and the thrust per azimuth, its fine octaves crossing their steps
// fastest, flickered column by column down the flanks. So everything that
// rides the clock reads all four octaves here: across a frame the fine
// octaves' staircase hides under a pixel, but moving it is a jolt
float vnoiseHQ(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec4 q = NOISEQ_FETCH((i + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)});
  return mix(mix(q.x, q.y, f.x), mix(q.z, q.w, f.x), f.y);
}
// The cumulus's own reading of the field: cloudField's, less one thing and
// with two more. x the raw density (dcomb), y the lit-ness, z the detail
// octaves as they stand, for the shading of the crown's florets.
// The detail is damped toward its mean inside a lump: added at full
// strength everywhere it frays the margins as it should, but where a lump
// is deep it also dug small pits through the middle of a sunlit crown,
// blue holes in the brightest part of the cloud. And no density is cut to
// an alpha here — the caller cuts the slab's two readings as one.
// Where even the most the detail could add leaves the density at or under
// clear, that most is returned instead (a bound: read it only as "at or
// under clear"), and the detail and lit-ness are not read
// The cumulus's lumps: one octave of the noise, coarse, cut soft — the
// one feature size a single octave has, placed as irregularly as noise is
// (see granular()). One texel read: a set of round blobs on a grid did the
// same at nine hashes a reading, the whole cost of the cumulus again
float cuLump(vec2 q) {
  return 0.28 + smoothstep(0.35, 0.80, vnoise(q * 0.9 + 31.7)) * 0.85;
}
// how much of the density the lumps carry, against the field's own
const float CU_ENV = 0.45;
// The cumulus's reading of the field. A noise field cut at one threshold
// meanders: it is sheets, streaks and fingers of cloud with blue lanes
// through them, and toward the horizon the perspective drew every one out
// into a streak pointing at the vanishing point. Real cumulus are separate
// lumps, each one rising bubble, with blue between them. So the density is
// part the field and part a set of lumps (cuLump), read on the field's own
// warped plane so their outlines are the field's and never smooth: where
// a lump stands the field is lifted into one compact cloud, between them
// it falls away to blue.
// x the raw density (cloudField's dcomb), y the lit-ness (only when lit is
// asked for: the base's reading needs none), z the detail octaves, for the
// florets the crown is shaded with. The detail is damped toward its mean
// inside a lump: at full strength everywhere it frays the margins as it
// should, but in a deep lump it also dug small pits through a sunlit
// crown, blue holes in the brightest part of the cloud.
// Where even the most the detail could add leaves the density at or under
// clear, that most is returned (a bound: read it only as "at or under
// clear"), and nothing more is read
// q is where on the warped plane this reading was taken, and w of the
// result the field's own part of the density (its estimate, the detail at
// its mean, where the early-out skipped the detail), for the readings the
// slab takes between its two planes.
// form is the broad shape of a backlit crown (see the cumulus), only when lit is
// asked for: the detail's coarse octaves, a few soft folds to a lump, and a little
// of the lump's own rise away from the sun. About zero on average.
vec4 cuField(vec2 cuv, float churn, vec2 ldir, float edge, float clear, bool lit, out vec2 q, out float form) {
  form = 0.0;
  q = cuv + (0.30 + churn * 0.34) * vec2(
    fbm4(cuv * 1.6 + u_evo),
    fbm4(cuv * 1.6 - u_evo * 0.8)
  );
  float lump = cuLump(q);
  float base = fbm(q);
  float fmid = (base * 0.64 + 0.47 * 0.36 - 0.5) * 2.2 + 0.5;
  float dmax = mix((base * 0.64 + FBM_MAX * 0.36 - 0.5) * 2.2 + 0.5, lump, CU_ENV);
  if (dmax <= clear) return vec4(dmax, 0.0, 0.47, fmid);
  float inner = smoothstep(edge + 0.08, edge + 0.30, mix(fmid, lump, CU_ENV)) * 0.8;
  vec2 drift = vec2(u_evo * 0.33, -u_evo * 0.21);
  float fold;
  float det = fbmCoarse(q * 3.3 + 17.0 + drift, fold);
  float field = (base * 0.64 + mix(det, 0.47, inner) * 0.36 - 0.5) * 2.2 + 0.5;
  float dcomb = mix(field, lump, CU_ENV);
  if (!lit || dcomb <= clear) return vec4(dcomb, 0.0, det, field);
  // the lit-ness: the field read again shifted toward the sun, and the
  // lumps' own slope that way (as the field's difference would have it)
  vec2 ql = q + ldir * 0.16;
  float dl = fbm(ql) * 0.64 + mix(fbm(ql * 3.3 + 17.0 + drift), 0.47, inner) * 0.36;
  float dfield = (base * 0.64 + mix(det, 0.47, inner) * 0.36) - dl;
  float lumpL = cuLump(ql);
  form = (fold - 0.5) * 2.3 + (lump - lumpL) * 0.8;
  return vec4(dcomb, clamp(mix(dfield * 2.2, lump - lumpL, CU_ENV) * 1.2, -1.0, 1.0), det, field);
}
// ── The fibres a thin margin comes apart into ──
// Cloud thinning into dry air under a shear is drawn out into fibres along
// the wind, and in the thinnest of it a ripple of cloudlets runs across them.
// This is their texture, for a cumulus's margin, in
// two steps, so that the stretches of a margin that do not fray cost one read.
// cuFrayBend at p, on the layer's plane (x along the wind): a slow noise, the
// bend the fibres take. cuFray from it: which stretches fray, 0 none (the
// outline as soft as its ramp left it) to 1. cuFibre then the rest, given that
// bend and a pixel's footprint on the plane (planeFoot): x the fibres (0 to 1,
// the mean 0.5), y how much of them the pixel can hold, z the ripple, if
// asked for and held (the mean 0.5).
// Read at full precision (vnoiseHQ) and not on the field's warped plane: on
// the warp, whose reads move in 8-bit steps, fibres this fine stair-stepped
// along their length and jittered as the warp moved. So they take a bend of
// their own: slow, turning them some tens of degrees over a lump and drawing
// them together and apart across the wind, with two waves along them whose
// phase it moves (no reads, so a strand curves within its own length).
// Straight, they were a comb, or a curtain. Three octaves, each at its own
// small angle and each the longer against its width the finer it is, so
// strands run long and cross a little. An octave is held only where the pixel
// can hold it, across its fibres and along them, from two pixels a fibre to
// five, and goes to its mean under that, so none is finer than a pixel to
// sparkle as it drifts; and what is left is scaled back up, so a wide view
// keeps its coarser fibres at full contrast rather than its margins going to a
// flat glow.
// The noise's long cells would end in lines straight across the fibres, a
// woven look, so its rows are slid along each other (CU_FLAT): they end staggered
#define CU_FLAT(v) (vec2((v).x + 0.38 * (v).y, (v).y))
float cuFrayBend(vec2 p) {
  return vnoiseHQ(vec2(p.x * 1.05, p.y * 1.25 - u_evo * 0.014) + vec2(23.1, 88.3)) - 0.5;
}
float cuFray(float bend) {
  return smoothstep(-0.08, 0.22, bend);
}
vec3 cuFibre(vec2 p, vec2 fw, float b2, bool ripple) {
  vec2 u = vec2(p.x, p.y + b2 * 1.45 + 0.05 * sin(p.x * 3.3 + p.y * 1.7 + b2 * 11.0) + 0.012 * sin(p.x * 9.1 - p.y * 4.3 + b2 * 23.0));
  const vec2 f0 = vec2(1.2, 17.0), f1 = vec2(2.0, 47.0), f2 = vec2(3.2, 125.0);
  float h0 = smoothstep(2.0, 5.0, min(1.0 / (f0.x * fw.x), 1.0 / (f0.y * fw.y)));
  float h1 = smoothstep(2.0, 5.0, min(1.0 / (f1.x * fw.x), 1.0 / (f1.y * fw.y)));
  float h2 = smoothstep(2.0, 5.0, min(1.0 / (f2.x * fw.x), 1.0 / (f2.y * fw.y)));
  vec3 w = vec3(0.26, 0.38, 0.46) * vec3(h0, h1, h2);
  float v = 0.0;
  if (h0 > 0.0) v += w.x * (vnoiseHQ(CU_FLAT(mat2(0.990, 0.139, -0.139, 0.990) * u * f0) + vec2(17.3, 9.1)) - 0.5);
  if (h1 > 0.0) v += w.y * (vnoiseHQ(CU_FLAT(mat2(0.994, -0.105, 0.105, 0.994) * u * f1) + vec2(34.6, 18.2)) - 0.5);
  if (h2 > 0.0) v += w.z * (vnoiseHQ(CU_FLAT(mat2(0.984, 0.176, -0.176, 0.984) * u * f2) + vec2(51.9, 27.3)) - 0.5);
  v *= 0.62 / sqrt(max(dot(w, w), 0.015));
  // the ripple: crests across the flow, long and bent along their own length,
  // turned off the fibres' square (a lattice on their axes drew square-ended
  // dashes along each fibre, and crests ruled straight a woven cloth)
  float r = 0.0;
  if (ripple) {
    const vec2 r0 = vec2(58.0, 5.0);
    float k0 = smoothstep(2.0, 5.0, min(1.0 / (r0.x * fw.x), 1.0 / (r0.y * fw.y)));
    if (k0 > 0.0) r = k0 * (vnoiseHQ(CU_FLAT(mat2(0.91, 0.42, -0.42, 0.91) * vec2(p.x + b2 * 0.7, u.y) * r0) + vec2(53.1, 29.7)) - 0.5);
  }
  return vec3(0.5 + v, smoothstep(0.0, 0.5, h0 + h1), 0.5 + r * 1.3);
}
// How far a ray looks into the sun, as a cloud's lighting sees it: 1 for a
// cloud standing in front of the disc, fading out by thirty-five degrees off
// it — past that the face turned to the eye is the sun's side or its flank.
// squash shrinks the vertical part of the separation before it is measured.
// A tall cloud with a low sun behind it is backlit all the way up, not just
// where it covers the disc: its head, thirty degrees above a sun on the
// horizon, still shows the eye its shadowed face. Only a sun that is up and
// not taken by an overcast can light anything from behind.
// sunApart is the angle that is reckoned in, backGate whether a sun can
// backlight at all; the tower reads both to carry its backlight further
// round the sky than a small cloud's (see the cumulonimbus)
float sunApart(vec3 rd, vec3 sunDir, float squash) {
  vec3 a = normalize(vec3(rd.x, rd.y * squash, rd.z));
  vec3 b = normalize(vec3(sunDir.x, sunDir.y * squash, sunDir.z));
  return acos(clamp(dot(a, b), -1.0, 1.0));
}
float backGate(vec3 sunDir) {
  return smoothstep(-0.05, 0.03, sunDir.y) * (1.0 - smoothstep(0.55, 0.95, u_cover));
}
float backlit(vec3 rd, vec3 sunDir, float squash) {
  return (1.0 - smoothstep(0.26, 0.60, sunApart(rd, sunDir, squash))) * backGate(sunDir);
}
`;

export const CLOUD_FORMS = `
// ── Forms of the ten cloud genera ──────────────────────
// The ten genera reduce to "4 forms (filament/stratiform/granular/convective)
// × 3 altitudes". Altitude is handled by the cloud plane's projection scale;
// per-genus differences are the parameters passed to the functions below.
// Convective forms (cumulus/cumulonimbus) aren't a plane, so each is built
// inline in the body instead.

// intersection of the view ray with a cloud plane at altitude alt. Higher clouds make same-size lumps look smaller
vec2 planeUV(vec3 rd, float rdY, float alt, float wind) {
  return rd.xz / rdY * alt + vec2(wind, wind * 0.15);
}

// a pixel's footprint on a plane at alt, along its x and y: its own width,
// drawn out along the ray the lower it looks
vec2 planeFoot(vec3 rd, float rdY, float alt) {
  vec2 hd = normalize(rd.xz + vec2(1e-5));
  return PX_ANGLE(rd) * alt / rdY * sqrt(1.0 + (1.0 / (rdY * rdY) - 1.0) * hd * hd);
}

// Stratiform (cirrostratus / altostratus / nimbostratus / stratus) — sheet-like clouds.
//
// Higher clouds look flatter, but a thick low-hanging layer (nimbostratus)
// shows a belly of "boundary-less mass sagging and undulating". turb is
// that strength. Raising breakup opens up gaps. Return value: x=coverage,
// y=thickness (0=thin, 1=thick)
vec2 stratiform(vec2 uv, float breakup, float turb) {
  vec2 q = uv + vec2(u_evo * 0.15, 0.0);
  float d;
  if (turb > 0.001) {
    // domain-warp to let the mass sag, and add detail at another scale for a smoke-like skin
    q += turb * 1.15 * vec2(fbm4(uv * 0.60 + u_evo * 0.35),
                            fbm4(uv * 0.60 + 9.0 - u_evo * 0.28));
    float n = fbm(q);
    d = mix(n, n * 0.66 + fbm(q * 2.7 + 11.0) * 0.34, turb);
  } else {
    d = fbm4(q);
  }
  // fbm's values cluster toward the middle, so the thickness threshold needs
  // to be narrow or the shading goes dull
  return vec2(mix(1.0, smoothstep(0.34, 0.70, d), breakup),
              smoothstep(0.34, 0.68, d));
}

// Granular (stratocumulus) — roll clouds: large mottled masses. (The other two of
// the form, cirrocumulus and altocumulus, thin out grain by grain: see flocks().)
//
// What defines the look is "grains of a consistent size, placed
// irregularly". Arranging grains on a grid is too regular and reads as
// wallpaper; using fbm mixes large and small grains into cumulus instead.
// **Thresholding a single noise octave** is the sweet spot: one consistent
// feature size, with placement that's irregular the way noise is.
//
// Raising pack makes grains bigger and denser, merging into a mottled
// pattern. roll < 1 stretches them into rolls. Return value: x=coverage, y=lit-ness (-1..1)
vec2 granular(vec2 uv, float pack, float roll, float patch, vec2 ldir) {
  // slowly reshuffle the arrangement of grains
  vec2 q = uv * vec2(1.0, roll)
         + 0.7 * vec2(vnoise(uv * 0.22 + u_evo * 0.20),
                      vnoise(uv * 0.22 + 17.0 - u_evo * 0.16));
  float n  = vnoise(q) * 0.72 + vnoise(q * 2.1 + 5.0) * 0.28;
  // fraying at the edge. Thresholding a single noise octave alone gives a
  // smooth curved boundary, reading as spilled milk rather than cloud.
  // Add high frequency at small amplitude to break it up.
  float fineN = fbm4(q * 5.0);
  n += (fineN - 0.47) * 0.17;

  // keep the threshold band narrow. Too wide and the edge bleeds endlessly
  // into a formless smudge
  float e0 = 0.62 - pack * 0.24;
  float cell = smoothstep(e0, e0 + 0.11, n);
  // between the grains there is nothing to shade: every caller draws with
  // g.x as its alpha, so the lit-ness there is never seen
  if (cell <= 0.0) return vec2(0.0);
  // grains gather sparsely into "flocks". Filling uniformly gives the whole
  // sky the same face everywhere. Raising patch merges the flocks into one
  // mottled sheet covering the sky (stratocumulus)
  float f = fbm4(uv * 0.16 + 21.0);
  cell *= smoothstep(mix(0.34, 0.02, patch), mix(0.68, 0.38, patch), f);
  if (cell <= 0.0) return vec2(0.0);

  // lit-ness: the difference against density resampled shifted toward the sun (per-grain shading)
  vec2 ql = q + ldir * 0.35;
  float nl = vnoise(ql) * 0.72 + vnoise(ql * 2.1 + 5.0) * 0.28;
  float lit = (n - nl) * 4.0;
  // and the thicker the brighter, by the same field that frays the edge. (A
  // difference of that field against itself shifted toward the sun read as an
  // embossed crust; this keeps the mottling, unrelieved)
  lit += (fineN - 0.47) * 1.8;
  return vec2(cell, clamp(lit, -1.0, 1.0));
}

// Flocks (cirrocumulus, altocumulus) — cloudlets gathered in patches.
//
// A patch of these is not a shape with a texture on it. It is many small soft
// elements, packed where the layer is thick, and toward its margin they shrink
// and part until sky shows between them and the last ones fade: nothing cuts
// the outline. So one number does most of it. T, a slow field, is how thick the
// layer is here; the grain noise g is compared with a threshold T lowers, so in
// the thick of a patch most of g clears it and the grains crowd together, and
// thinly only g's peaks do, as small separate grains. The band g is ramped over
// is wide, which keeps each grain a soft rise with no contour (narrow, these
// read as drops of liquid), and how far a grain clears it is how thick that
// grain is, so opacity follows thickness from one grain to the next, and T's
// own fade makes the thin parts nearly sky-coloured.
// The grains are the size the genus has in the sky: a cell of 1/grain on the
// plane is about 0.9 degrees overhead on the cirrocumulus's plane, about 1.5 on
// the altocumulus's. (Cells a whole unit of the plane wide, some 3 degrees and
// 14, cut around the noise's median merged into one solid flake, and the crust of
// a fine emboss was all that was left to read as grain.)
// A thresholded lattice shows its square at this size, as a zigzag weave: so
// the grain is two reads at much the same size on lattices turned 60 degrees
// apart, and one finer, for an irregular outline. Under them one long soft read,
// drawn out some four times along the wind and bent by the patch's own second
// octave, lines the grains up into combed streaks with sky between, as thin
// cloud under a shear is; it is also what is left of the grains far off.
// (The fibres of a cumulus's margin, cuFibre, did nothing here: on a margin this
// thin they were hardly to be seen, and strong enough to see they were scratches.)
// None of that is held below a pixel: each read goes to its mean as a pixel's
// footprint reaches it (the texture has no mips to do it), and the ramp widens
// by as much, so toward the horizon, drawn out along the ray, the grains
// sink into the bands of the coarser reads and then of T alone, with no sparkle.
//   grain  the grain noise's frequency on the plane
//   roll   < 1 stretches grains across the flow
//   flock  the frequency of the patches
//   amt    the layer's amount: it gathers more of the sky into patches (c) and
//          thickens them, a trace of a layer being few and faint
//   depth  how fast the amount turns into opacity
//   ldir   the sun's way on the plane, when shaded
//   fw     a pixel's footprint on the plane (planeFoot)
// x the opacity, y the lit-ness (0 unless shaded), z the thickness a grain has,
// w the patch's own thickness, smooth across the grains
vec4 flocks(vec2 uv, float grain, float roll, float flock, float amt, float depth, vec2 ldir, bool shaded, vec2 fw) {
  // (the same reading from any azimuth, where max(fw.x, fw.y) would be a ring
  // of grains ending nearer the zenith along the diagonals)
  float foot = length(fw) * 0.8;
  float c = smoothstep(0.0, 0.75, amt);
  vec2 fq = uv * flock + 21.0;
  float n0 = vnoise(fq);
  fq = fq * 2.03 + vec2(17.3, 9.1);
  float n1 = vnoise(fq);
  fq = fq * 2.03 + vec2(17.3, 9.1);
  float n2 = 0.5;
  float hf = 1.0 - smoothstep(0.25, 0.80, foot * flock * 4.12);
  if (hf > 0.0) n2 = mix(0.5, vnoise(fq), hf);
  float T = smoothstep(mix(0.40, 0.25, c), mix(0.70, 0.55, c), n0 * 0.5 + n1 * 0.25 + n2 * 0.1875);
  // (out in the open there are no grains to read)
  if (T <= 0.0) return vec4(0.0);
  float k = T * smoothstep(0.0, 0.25, T);

  // slowly reshuffle the arrangement of grains
  vec2 q = (uv * vec2(1.0, roll)
         + 0.7 * vec2(vnoise(uv * 0.22 + u_evo * 0.20),
                      vnoise(uv * 0.22 + 17.0 - u_evo * 0.16))) * grain;
  float px = foot * grain;
  float hc = 1.0 - smoothstep(0.25, 0.80, px * 0.55);
  float h0 = 1.0 - smoothstep(0.25, 0.80, px);
  float h1 = 1.0 - smoothstep(0.12, 0.32, px * 2.3);
  float g = 0.5, g0 = 0.5;
  vec2 q0 = mat2(0.966, 0.259, -0.259, 0.966) * q;
  if (hc > 0.0) g += (vnoise(CU_FLAT(vec2(q.x * 0.13, (q.y + (n1 - 0.5) * 0.5 * grain / flock) * 0.55)) + 3.0) - 0.5) * 0.44 * hc;
  if (h0 > 0.0) {
    g0 = vnoise(q0);
    g += (g0 - 0.5 + vnoise(mat2(0.407, 0.914, -0.914, 0.407) * q * 1.13 + 5.0) - 0.5) * 0.36 * h0;
  }
  if (h1 > 0.0) g += (vnoise(mat2(0.70, -0.71, 0.71, 0.70) * q * 2.3 + 9.0) - 0.5) * 0.24 * h1;
  // (more of a layer packs its grains closer; so does the patch's own third octave,
  // here and there, into clumps with sky between. Never so low that they merge into
  // a sheet with round holes through it: the thick of a patch is grains on a film)
  float th = mix(0.64, 0.38, T) - c * 0.06 + (n2 - 0.5) * 0.20;
  float s = (1.0 - h0) * 0.20;
  float puff = smoothstep(th - s, th + 0.40 + min(px * 1.6, 0.3) + s, g);
  // (a sky with a deck over it sees this layer only through the deck, where a
  // grain's small bright rise is a pockmark on the deck: it shows as a thickness)
  float deck = smoothstep(0.55, 0.85, u_cover);
  puff = mix(puff, 0.6 * smoothstep(0.0, 0.5, T), deck);
  // a thin film between the grains, more of it the more there is of the layer,
  // and none out at the margin, where it would draw the patch's outline after all
  float veil = (0.16 + 0.18 * c) * T;
  float a = k * (veil + (1.0 - veil) * puff) * (1.0 - exp(-amt * depth));
  // per-grain shading: the difference against the coarse grain resampled shifted
  // toward the sun. Soft, as it is one octave, and none on what the pixel can't hold
  float lit = 0.0;
  if (shaded && h0 > 0.0 && deck < 1.0) lit = clamp((g0 - vnoise(q0 + ldir * 0.5)) * 1.6 * h0 * (1.0 - deck), -1.0, 1.0);
  return vec4(a, lit, puff * k, k);
}

// A sheet of altocumulus, the layer run together over the whole sky, where
// flocks() is patches of it with sky between. What makes one is three things at
// three scales. Broad and slow, how thick the layer is: thick it is a dark grey
// mass with hardly a mark on it, and thin it lets the light through and shows
// every cell. In the middle, the cells themselves, of a consistent size, each a
// soft rise with the light coming through the seams. And over them, here and
// there, the waves in the air (undulatus) that line the cells up in rows, which
// the perspective draws together into ribs toward the horizon.
//   uv, fw  the plane, and a pixel's footprint on it (planeFoot)
// x the opacity, y the lit-ness, z the thickness to shade by, w how thick the
// layer is here, smooth across the cells
vec4 acSheet(vec2 uv, vec2 fw, vec2 ldir, float rdy) {
  float foot = length(fw) * 0.8;
  vec2 wp = uv * 0.09 + vec2(u_evo * 0.05, -u_evo * 0.04);
  vec2 p = uv * 0.20 + 1.9 * vec2(vnoise(wp + 3.7), vnoise(wp + 11.3));
  // (and low in the sky it is seen edgewise, its thick and thin drawn into
  // streaks: it is left thin there, as the bright band under the mass)
  float D = smoothstep(0.30, 0.74, fbm4(p + 41.0)) * smoothstep(0.06, 0.28, rdy);

  const float CELLS = 7.5;
  vec2 q = (uv + 0.05 * vec2(vnoise(uv * 1.3 + 5.0), vnoise(uv * 1.3 + 15.0))) * CELLS;
  float px = foot * CELLS;
  float h0 = 1.0 - smoothstep(0.25, 0.80, px);
  float h1 = 1.0 - smoothstep(0.12, 0.32, px * 2.1);
  float h2 = 1.0 - smoothstep(0.12, 0.32, px * 4.4);
  float g = 0.5, g0 = 0.5;
  vec2 q0 = mat2(0.966, 0.259, -0.259, 0.966) * q;
  // (past what a pixel can hold the cells give way to the bands they draw
  // together into, which is how the layer reads toward the horizon)
  float hc = 1.0 - smoothstep(0.25, 0.80, px * 0.14);
  if (hc > 0.0 && h0 < 1.0) g += (vnoise(vec2(q.x * 0.10, q.y * 0.42) + 3.0) - 0.5) * 0.32 * hc * (1.0 - h0);
  if (h0 > 0.0) {
    g0 = vnoise(q0);
    g += (g0 + vnoise(mat2(0.407, 0.914, -0.914, 0.407) * q * 1.17 + 5.0) - 1.0) * 0.46 * h0;
  }
  if (h1 > 0.0) g += (vnoise(mat2(0.70, -0.71, 0.71, 0.70) * q * 2.1 + 9.0) - 0.5) * 0.20 * h1;
  // (the frayed, cottony edge of each)
  if (h2 > 0.0) g += (vnoise(mat2(0.31, 0.95, -0.95, 0.31) * q * 4.4 + 13.0) - 0.5) * 0.08 * h2;

  // the waves: rows across the wind, bent by a slow field and broken up, only
  // in places, and only as long as a pixel can hold one
  const float WAVES = 2.7;
  float hw = 1.0 - smoothstep(0.06, 0.20, foot * WAVES * 2.0);
  if (hw > 0.0) {
    float bend = vnoise(uv * 0.75 + 23.0) * 1.1 + vnoise(uv * 2.3 + 37.0) * 0.28;
    float rows = sin((uv.x * 0.42 + uv.y * 0.91 + bend) * WAVES * 6.2832);
    float where = smoothstep(0.46, 0.72, vnoise(uv * 0.30 + 57.0));
    g += rows * 0.10 * where * hw;
  }

  // seams open only where the layer is thin; thick, they close and only a
  // faint mottling is left of the cells
  float cell = smoothstep(0.18, 0.84, g);
  float a = mix(0.84 + 0.16 * cell, 0.99, smoothstep(0.1, 0.7, D));
  float thick = mix(0.05 + 0.46 * (1.0 - cell), 0.90 + 0.07 * (1.0 - cell), smoothstep(0.0, 0.8, D));
  float lit = 0.0;
  if (h0 > 0.0) lit = clamp((g0 - vnoise(q0 + ldir * 0.5)) * 1.2 * h0 * (1.0 - D), -1.0, 1.0);
  return vec4(a, lit, thick, D);
}

// Filament (cirrus) — a stroke swept by a brush.
// Stretch strongly along the wind direction (uv's x-axis), and bend it with
// low frequency across the perpendicular direction for a flowing look
float filament(vec2 uv) {
  float bend = fbm4(uv * vec2(0.30, 0.85)) - 0.5;
  vec2 q = uv + vec2(0.0, bend * 1.5);
  float f = smoothstep(0.46, 0.76, fbm(q * vec2(0.30, 3.2)));
  float sparse = smoothstep(0.32, 0.62, fbm4(uv * 0.20 + 13.0));   // sparseness of the strands
  // Mare's tails: a cirrus is not strands all of one weight but tufts — a
  // dense head where the ice forms, with a fibrous tail streaming away from
  // it downwind as the crystals fall into slower air. The heads are knots
  // of a coarser noise; the tails are the strands, kept only where the
  // same noise, read a little upwind, says a head is there to stream from
  float head = smoothstep(0.56, 0.74, fbm4(uv * 0.42 + 7.0));
  float tail = smoothstep(0.42, 0.64, fbm4((uv + vec2(1.1, 0.0)) * 0.42 + 7.0));
  float strands = f * sparse * (0.30 + 0.70 * max(head, tail * 0.8));
  // the heads themselves: denser knots, with a little of the strand texture through them
  return min(strands + head * sparse * (0.45 + 0.35 * f), 1.0);
}

#ifdef FEAT_PARHELIA
// ── Parhelia ──
// Plates falling flat in any thin ice cloud, on the parhelic line level with
// the sun and either side of it: a compact spot with the spectrum drawn out
// along the line, red toward the sun, and a pale tail trailing away. They are
// where the ice is, read at the parhelion from the very layers the stack draws here
// (the cirrus's strands, the veil, the cirrocumulus's grains), so one comes
// and goes as the cloud drifts through it, and open sky shows none.
// Brightest with the sun low, gone above 45° or so, and only where the plates
// have settled at all, which few skies' have (parheliaPlates).
//
// Linear light, and how much of the pixel it takes (0: off the parhelion). Laid over
// rather than added: added alone, an orange on a blue sky comes out pink, and
// on a bright pale one, where the channels have no headroom, hardly shows.
// The photographs show it plainly colored on either, the sky's blue falling
// away inside the spot by as much as a third. iceT is what the ice layers let
// through here (for the composite, which has them only baked into the stack).
vec4 parhelia(vec3 rd, float el, float rdY, float horizonFade, vec3 sunDir, float sunVis,
            vec3 cloudSun, float gloom, out float iceT) {
  iceT = 1.0;
  float dEl = el - u_sun.x;
  if (abs(dEl) > 0.045 || sunVis <= 0.0 || rd.y <= 0.0) return vec4(0.0);
  vec2 hs = normalize(sunDir.xz + vec2(1e-5)), hr = normalize(rd.xz + vec2(1e-5));
  // this side's own, the plates being settled more on one side than the other
  float bright = hr.x * hs.y - hr.y * hs.x > 0.0 ? u_parhelia.w : u_parhelia.z;
  if (bright <= 0.0) return vec4(0.0);
  // azimuth from the sun, either way, against the red's (u_parhelia.x, see
  // parheliaShape); in sky radians along the parhelic line, a circle smaller
  // than the horizon by cos e
  float x = (acos(clamp(dot(hr, hs), -1.0, 1.0)) - u_parhelia.x) * sqrt(1.0 - sunDir.y * sunDir.y);
  if (x < -0.03 || x > 0.16) return vec4(0.0);

  float t = x / u_parhelia.y;
  // spread up and down the line by the plates' tilt; the tail is the thinner
  float sigma = 0.017 * (1.0 - 0.50 * smoothstep(0.0, 0.08, x));
  float across = exp(-dEl * dEl / (sigma * sigma));
  // soft on the sun's side too, and past the colors a tail fading to nothing
  float tt = max(t - 0.35, 0.0);
  float along = smoothstep(-0.60, 0.25, t) * mix(0.20, 1.0, exp(-tt * tt / 0.30))
              * exp(-max(x - u_parhelia.y, 0.0) / 0.05) * smoothstep(0.16, 0.09, x);
  if (across * along < 0.002) return vec4(0.0);

  // how much ice is here. Thin cloud makes the parhelion, so this climbs fast and
  // levels off: a cirrus of a quarter is nearly enough, a trace of one faint
  float ci = 0.0, ciP = 0.0, cc = 0.0, ccP = 0.0, veil = 0.0, sx = 0.0;
  if (u_high.x > 0.001) {
    vec2 uv = planeUV(rd, rdY, 3.2, u_windOff * 0.3) + vec2(u_windOff * 0.14, 0.0);
    ci = filament(uv);
    // (most of it from the patch the strands are gathered in, its own noise:
    // the ice between them too thin to see still throws light, and a parhelion is a
    // smooth spot in a thin patch, not cut out in the strands' stripes)
    ciP = (ci * 0.4 + 0.6 * smoothstep(0.32, 0.62, fbm4(uv * 0.20 + 13.0))) * u_high.x;
    ci *= u_high.x;
  }
  if (u_high.y > 0.001) {
    // (the one fbm the veil's stratiform and the halo's patchiness both read)
    float d = fbm4(planeUV(rd, rdY, 3.2 * 0.5, u_windOff * 0.3) + vec2(u_evo * 0.15, 0.0));
    veil = u_high.y * (0.35 + 0.65 * smoothstep(0.30, 0.72, d));
    sx = mix(1.0, smoothstep(0.34, 0.70, d), 0.35) * u_high.y;
  }
  if (u_high.z > 0.001) {
    vec2 uv = planeUV(rd, rdY, 3.2 * 5.5, u_windOff * 0.3);
    vec4 g = flocks(uv, 3.6, 1.0, 0.16, u_high.z, 3.0, vec2(0.0), false, planeFoot(rd, rdY, 3.2 * 5.5));
    cc = g.x;
    // (and the flock the grains are gathered in, likewise)
    ccP = (g.z * 0.3 + g.w * 0.7) * u_high.z;
  }
  iceT = (1.0 - ci * 0.72 * horizonFade * (1.0 - gloom * 0.8))
       * (1.0 - sx * 0.45 * horizonFade)
       * (1.0 - cc * horizonFade);
  float ice = 1.0 - exp(-(ciP * 8.0 + veil * 3.0 + ccP * 6.0));
  // (seen long through the layer, near the horizon, it holds up better than
  // the cloud's own fade to haze)
  float amt = across * along * ice * bright * sunVis * sqrt(horizonFade);
  if (amt <= 0.0) return vec4(0.0);

  vec3 hue = vec3(1.0, 0.45, 0.32);
  hue = mix(hue, vec3(1.0, 0.68, 0.30), smoothstep(-0.20, 0.16, t));
  hue = mix(hue, vec3(1.0, 0.92, 0.42), smoothstep(0.14, 0.42, t));
  hue = mix(hue, vec3(0.80, 0.97, 0.66), smoothstep(0.40, 0.68, t));
  hue = mix(hue, vec3(0.66, 0.82, 0.98), smoothstep(0.66, 0.96, t));
  hue = mix(hue, vec3(0.96, 0.96, 0.98), smoothstep(0.92, 1.40, t));
  // the low sun's own color: a parhelion beside a red sun is a redder one
  return vec4(L(hue) * mix(vec3(1.0), L(cloudSun), 0.6), min(amt * 0.9, 0.8));
}
#endif

// A cluster of round lobes (the cauliflower texture of cumulus/cumulonimbus).
//
// As long as noise is cut with a threshold, the boundary is fractal at every
// scale. Dropping octaves smooths it, but never makes it round (it just
// becomes a formless, meandering shape). Cutting a sum of jittered spheres
// on a grid, on the other hand, always gives a boundary made of overlapping
// circular arcs. Real cumulus silhouettes look like "arcs joined together"
// precisely because they *are* a cluster of risen bubbles — this construction
// mirrors that origin directly.
#ifdef FEAT_CB
float blobs(vec2 p, float radius) {
  vec2 ip = floor(p), fp = fract(p);
  float sum = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = vec2(hash12(ip + g), hash12(ip + g + 31.7));
      float r = radius * (0.60 + 0.70 * hash12(ip + g + 7.3));
      vec2 d = g + o - fp;
      float q = max(1.0 - dot(d, d) / (r * r), 0.0);
      sum += q * q;   // squaring smooths the falloff at the edge
    }
  }
  return sum;
}
#endif

// lens-flare ghost (a soft disc)
float ghost(vec2 p, vec2 pos, float r, float aspect) {
  float d = length((p - pos) * vec2(aspect, 1.0));
  return smoothstep(r, r * 0.4, d);
}

// ── The light the clouds are lit by ──
// Every cloud — the plane layers through cloudColor, and the cumulonimbus with
// its own lobe shading — takes its palette from these, so an hour, an overcast
// or a storm reaches them all through one door and two clouds side by side
// can never disagree about the color of the light. (The tower used to carry a
// hand-authored palette of its own, and read as a cream or a blue-grey mass
// against the cotton beside it.) Display-encoded, like the palette they feed.
//   ambient  the sky's own light on every face — all there is at night
//   glow     the afterglow on top of it: the pink of magic hour
//   sun      direct sunlight on top of both, already scaled by how much there is
//   shade    what reaches a face thick enough that only sky light gets in
//   moon     the faint silver on a night cloud
//   leaden   where severe weather drags everything
//   diffuse  0..1 how much of the sun the overcast has taken away
void cloudLight(float dayF, float nightF, float sunsetF, vec3 cloudSun, float alt,
                out vec3 ambient, out vec3 glow, out vec3 sun, out vec3 shade,
                out vec3 moon, out vec3 leaden, out float diffuse) {
  // under full overcast there's no direct sunlight, only diffuse light
  diffuse = smoothstep(0.55, 0.95, u_cover);
  // Whether the sun still reaches this layer: a cloud at 10 km is lit until
  // the sun is three degrees under, one at 1 km loses it as the sun touches
  // the horizon. That order — the low deck going grey while the high clouds
  // still burn — is most of what a sunset's clouds look like
  float sunEl = sin(u_sun.x);
  float sunUp = smoothstep(-0.035 - 0.07 * alt, 0.015 - 0.015 * alt, sunEl);
  ambient = mix(vec3(0.035, 0.045, 0.07), vec3(0.68, 0.73, 0.82), dayF);
  // the afterglow: a pink on the clouds once their direct sun has gone
  glow = vec3(0.30, 0.17, 0.13) * sunsetF * (1.0 - dayF) * (1.0 - sunUp * 0.7);
  // direct sun on the lit face, strongest and reddest at the horizon
  sun = cloudSun * max(dayF, sunsetF * 0.9) * sunUp;
  // not a flat grey: a blue-tinted shadow color (ambient light from the sky)
  shade = (ambient + glow) * vec3(0.50, 0.54, 0.64) + vec3(0.02, 0.03, 0.05);
  moon = vec3(0.10, 0.12, 0.18) * nightF;
  leaden = vec3(0.09, 0.10, 0.12) + vec3(0.10) * dayF;
}

// The moon's light carried on forward through a thin cloud in front of it,
// and the corona that light is colored with: set per pixel in main, before
// the cloud layers, from how far this ray is from the moon
#ifdef FEAT_MOONLIT
float g_moonFwd = 0.0;
vec3 g_corona = vec3(1.0);
#endif
// and the sun's: how much of its light a thin water cloud this far from it
// sends on forward, the corona round it, and how far out from its limb this
// ray is, for the iridescence the cloud's own edges pick out
#ifdef FEAT_IRIDESCENCE
float g_sunFwd = 0.0;
vec3 g_sunCorona = vec3(1.0);
float g_sunLimb = 1.0;
#endif

// The corona: light diffracted round the moon by a water cloud's droplets —
// a bluish-white aureole, a red-brown ring a couple of degrees out, then
// fainter blue-green and red again, fading as it goes. Its size goes with
// the droplets; this is a middling one. Ice clouds give a halo instead
vec3 corona(float a) {
  float d = a * 57.2958;
  vec3 c = vec3(0.86, 0.92, 1.0);
  c = mix(c, vec3(1.10, 0.55, 0.32), smoothstep(1.3, 2.2, d) * (1.0 - smoothstep(2.6, 3.4, d)));
  c = mix(c, vec3(0.50, 0.95, 0.95), smoothstep(2.8, 3.5, d) * (1.0 - smoothstep(3.8, 4.4, d)));
  c = mix(c, vec3(1.05, 0.50, 0.60), smoothstep(4.0, 4.6, d) * (1.0 - smoothstep(5.0, 5.8, d)));
  return mix(vec3(1.0), c, exp(-d / 6.0));
}

// A small cloud drawn over the cumulonimbus (mask, tower and back are the
// tower's cbMask, cbCol and cbBack). Lit as if the tower were not there, a
// fragment over a tower dark against the sun came out a light chip pasted on
// it. But a cloud in front of a backlit tower is in the tower's shadow, and
// lit from behind like it: nearly the tower's own tone, a glow only at its
// thinnest margin. In front of a lit tower it is lit by the same sun, under
// less air, and differs from the mass behind it far less than from the sky
//   thin  how thin the cloud is here, 1 at its margin
//   glow  the lining's color
#ifdef FEAT_CB
vec3 overTower(vec3 c, float thin, float mask, vec3 tower, float back, vec3 glow) {
  vec3 b = mix(tower * 0.92, glow, thin * thin * 0.40);
  c = mix(c, b, mask * back);
  return mix(c, tower, mask * (1.0 - back) * 0.35);
}
#endif

// cloud color (lighting shared by every plane layer)
vec3 cloudColor(float den, float lit, float thick, float dayF, float nightF, float sunsetF,
                float flash, float gloom, float darkMul, vec3 cloudSun, float alt) {
  vec3 ambient, glow, sun, shade, moon, leaden;
  float diffuse;
  cloudLight(dayF, nightF, sunsetF, cloudSun, alt, ambient, glow, sun, shade, moon, leaden, diffuse);
  // under overcast, weaken the lit/shadow contrast, the base shadow, and the
  // silver lining together
  float litE = lit * (1.0 - diffuse * 0.75);
  // the lit face
  vec3 c = ambient + glow + sun * (0.42 + 0.45 * litE);
  // shadow from thickness: sink smoothly into the shade as thickness increases
  float sh = thick * (0.62 - diffuse * 0.28) * darkMul;
  sh *= 0.75 + 0.25 * (1.0 - litE);   // the sun-facing side has a shallower shadow
  c = mix(c, shade, clamp(sh, 0.0, 0.85));
  // night: a faint glow from moonlight
  c += moon * (0.3 + 0.4 * litE);
  // and near the moon, a thin cloud lit through from behind: the moon turns
  // the cloud in front of it into a lamp, bright at its thin edges while
  // the thick cores stand dark against it — colored by the corona on a
  // water cloud, plain on an ice one (alt 1)
  // (each compiled only into the variants with a light there to carry —
  // see FEATURE.MOONLIT and FEATURE.IRIDESCENCE)
#if defined(FEAT_MOONLIT) || defined(FEAT_IRIDESCENCE)
  float through = (1.0 - clamp(thick, 0.0, 1.0) * 0.85) * (1.0 - den * 0.45);
#endif
#ifdef FEAT_MOONLIT
  c += vec3(0.80, 0.84, 0.92) * mix(g_corona, vec3(1.0), alt) * g_moonFwd * through;
#endif
  // and near the sun, iridescence: the same diffraction by the droplets,
  // but where the moon's corona is rings round the moon, the sun's shows as
  // pastel pinks and greens laid along a thin cloud's edges. The droplets at
  // a cloud's margin are small and freshly made, and smaller droplets throw
  // the colors wider, so the band a patch shows follows how thin it is more
  // than how far it is from the sun. Strongest on a mid-level water cloud,
  // weaker on a low one, none on ice (alt 1), which gives a halo instead.
  // Kept modest: what makes it vivid in a photograph is the sun hidden
  // behind a roof, and here the sun is in the frame
#ifdef FEAT_IRIDESCENCE
  float iriW = clamp(min(0.6 + 0.8 * alt, 2.0 - 2.0 * alt), 0.0, 1.0);
  float sunFwd = g_sunFwd * iriW * (1.0 - gloom);
  if (sunFwd > 0.0) {
    // a fringe: neither the clear sky nor the cloud's thick core
    float fringe = smoothstep(0.04, 0.30, den) * (1.0 - smoothstep(0.55, 0.95, den))
                 * (1.0 - clamp(thick, 0.0, 1.0) * 0.6);
    // the lookup angle swings with the density, back and forth through the
    // corona's colored rings rather than wrapping, so no band ends in a seam
    float phase = g_sunLimb * 1.5 + (1.0 - den) * 3.4 + thick * 0.8;
    float dEff = 1.5 + 4.2 * abs(fract(phase) * 2.0 - 1.0);
    vec3 iri = corona(dEff / 57.2958);
    // right by the sun, the corona's own rings round it
    iri = mix(g_sunCorona, iri, smoothstep(0.015, 0.05, g_sunLimb));
    // and the cloud there is lit through from behind, as bright as the
    // display goes: so the color goes in as a mix toward a bright pastel,
    // not as light added on top, which only clips back to white. The
    // corona's colors are already faded at these angles; the departure from
    // white is drawn out again, normalized to keep the brightness
    vec3 tint = iri / max(dot(iri, vec3(0.30, 0.59, 0.11)), 0.1);
    tint = max(mix(vec3(1.0), tint, 2.2), 0.0);
    float amt = clamp(sunFwd * fringe * through * 1.7, 0.0, 0.85);
    c = mix(c, cloudSun * 0.94 * tint, amt);
  }
#endif
  // silver lining (the edge glows on the sun side — only with direct light)
  float rim = den * (1.0 - den) * 4.0 * max(litE, 0.0) * (1.0 - diffuse);
  c += cloudSun * rim * 0.35 * max(dayF, sunsetF * 0.5);
  // severe-weather clouds: a torn, leaden grey
  c = mix(c, leaden, gloom * 0.85);
  // lightning flickers inside the cloud
  c += flash * vec3(0.75, 0.8, 1.0) * (0.35 + den * 0.65);
  return c;
}
`;

export const UPPER_CLOUDS = `
  // ── High layer, 5000–13000m ─────────────────────────
  // Cirrus Ci (mare's tail) — the first to blush pink at magic hour
#ifdef FEAT_CLOUD_LAYERS
  if (u_high.x > 0.001 && above && stack) {
    // the extra x-crawl rides u_windOff too (see cloudField): 0.14 matches
    // the old u_time × 0.004 at light wind, and speeds up when it blows
    float f = filament(planeUV(rd, rdY, ALT_HIGH, u_windOff * 0.3) + vec2(u_windOff * 0.14, 0.0));
    vec3 col = mix(vec3(1.0), vec3(1.05, 0.62, 0.55), sunsetF);
    col = mix(vec3(0.25, 0.30, 0.45), col, max(dayF, sunsetF));
    OVERM(col, f * u_high.x * 0.72 * horizonFade * (1.0 - gloom * 0.8), vec2(0.44, 0.045) / ALT_HIGH);
  }
#endif
#ifdef FEAT_CONTRAILS
  // ── Contrails ──
  // A jet's trail: a line drawn across the high sky from a point, lengthening
  // at the plane's speed — thin and sharp just behind it, spreading into a
  // soft band and dissolving over the minutes after, uneven along its length
  // where the air was drier. One plane per slot of the clock, on a heading of
  // its own, as often as the amount asks
  if (u_contrails > 0.001 && above && stack) {
    const float SLOT = 240.0;
    const float SPEED = 0.06;                       // sky-plane units per second
    // no wind in the projection: the trail is a placed thing, not a texture,
    // and the wind's offset would carry its start off the sky
    vec2 uv = rd.xz / rdY * (ALT_HIGH * 1.1);
    vec3 col = mix(vec3(1.0), vec3(1.05, 0.62, 0.55), sunsetF);
    col = mix(vec3(0.25, 0.30, 0.45), col, max(dayF, sunsetF));
    // two planes on clocks half a slot apart, so at full there is always a
    // trail in some state across the sky, and the sky is never bare between
    for (int k = 0; k < 2; k++) {
      float tk = u_time + float(k) * SLOT * 0.5;
      float slot = floor(tk / SLOT) + float(k) * 977.0;
      if (hash11(slot * 3.7) >= u_contrails) continue;
      // the plane has been flying for a minute already when its slot opens,
      // with that much trail behind it, so a first frame is not an empty sky
      float age = fract(tk / SLOT) * SLOT + 60.0;
      float th = hash11(slot * 5.3) * 6.2831853;
      vec2 dir = vec2(cos(th), sin(th));
      vec2 rel = uv - (vec2(hash11(slot * 7.9), hash11(slot * 9.1)) - 0.5) * 5.0;
      float s = dot(rel, dir) + 2.5;                // along the trail, from where it began
      float n = dot(rel, vec2(-dir.y, dir.x));      // across it
      float head = age * SPEED;                     // where the plane is now
      if (s > 0.0 && s < head) {
        float since = (head - s) / SPEED;           // seconds since the plane was here
        float w = 0.012 + since * 0.0004;           // the ice drifts apart
        float body = exp(-n * n / (w * w)) * exp(-since / 150.0);
        body *= 0.55 + 0.45 * vnoise(vec2(s * 6.0, slot));
        OVERM(col, body * 0.75 * horizonFade * (1.0 - gloom * 0.8), vec2(0.0));
      }
    }
  }
#endif
  // Cirrostratus Cs (veil cloud) — a thin veil across the whole sky. Haloes the sun
#ifdef FEAT_CLOUD_LAYERS
  if (u_high.y > 0.001 && stack) {
    // the halo below is sky-side and still shows under the horizon; the veil does not
    if (above) {
      vec2 s = stratiform(planeUV(rd, rdY, ALT_HIGH * 0.5, u_windOff * 0.3), 0.35, 0.0);
      vec3 col = mix(vec3(0.86, 0.89, 0.95), vec3(1.02, 0.80, 0.72), sunsetF);
      // At night the veil is lit by the moon: a little everywhere, and far
      // more toward it, where the crystals send its light on forward — the
      // grey-blue glow a moonlit veil hangs across the whole sky. A dark veil
      // under a moon only showed its halo as a ring round a hole
      float moonLit = moonVis * u_moon.z * nightF;
      vec3 nightCol = vec3(0.22, 0.26, 0.38) * (1.0 + moonLit * (0.9 + 2.4 * exp(-moonAng * 2.2)));
      col = mix(nightCol, col, max(dayF, sunsetF * 0.8));
      OVERM(col, s.x * u_high.y * 0.45 * (1.0 + moonLit * 0.5) * horizonFade, MV_STRAT(ALT_HIGH * 0.5, 0.3));
    }
    // the 22° halo (refraction through ice crystals). Added light, so it is the
    // one term in this stretch that has to leave display space — and only on
    // the ring itself, where there is something to add
#ifdef FEAT_HALOS
    vec3 halo = iceHalo(rd, el, sunDir, sunAng, sunVis, moonDir, moonAng, moonVis, nightF);
#else
    vec3 halo = vec3(0.0);
#endif
    float haloAmt = halo.r + halo.g + halo.b;
#ifdef CLOUD_SPLIT
    // Mode 0 only: it sits between layers, so the washes so far are applied
    // first and the stack starts over above it. Mode 1 cannot draw it (it has
    // no sky to add to); mode 2 lays it under the whole stack instead
    if (haloAmt > 0.0 && u_cloudMode < 0.5) {
      disp = disp * cT + cC;
      cC = vec3(0.0);
      cT = 1.0;
      disp = encodeSrgb(L(disp) + halo);
    }
#else
    if (haloAmt > 0.0) disp = encodeSrgb(L(disp) + halo);
#endif
  }
#endif
  // Cirrocumulus Cc (mackerel sky) — fine grains packed densely up high
#ifdef FEAT_CLOUD_LAYERS
  if (u_high.z > 0.001 && above && stack) {
    vec4 g = flocks(planeUV(rd, rdY, ALT_HIGH * 5.5, u_windOff * 0.3), 3.6, 1.0, 0.16, u_high.z, 3.0, ldir, false, planeFoot(rd, rdY, ALT_HIGH * 5.5));
    vec3 col = cloudColor(g.w, g.y, 0.12, dayF, nightM, sunsetF, flash, gloom, 0.5, cloudSun, 1.0);
    OVERM(col, g.x * horizonFade, MV_PLANE(ALT_HIGH * 5.5, 0.3));
  }
#endif
#ifdef FEAT_PARHELIA
  // The parhelia, once all the ice is down and with every water cloud still to
  // come, which hide them. The composite has no such place: see below
#ifdef CLOUD_SPLIT
  if (u_cloudMode < 0.5)
#endif
  {
    float parheliaT;
    vec4 parhelion = parhelia(rd, el, rdY, horizonFade, sunDir, sunVis, cloudSun, gloom, parheliaT);
    if (parhelion.a > 0.0) {
#ifdef CLOUD_SPLIT
      disp = disp * cT + cC;
      cC = vec3(0.0);
      cT = 1.0;
#endif
      disp = encodeSrgb(mix(L(disp), parhelion.rgb, parhelion.a));
    }
  }
#endif

  // ── Mid layer, 2000–7000m ───────────────────────────
  // Altostratus As (grey veil) — a translucent sheet.
  // Not one uniform film but "torn membranes overlapping in patches", with
  // the sun showing through broadly, outline-less, as if through frosted
  // glass. These two things are altostratus's face.
#ifdef FEAT_CLOUD_LAYERS
  if (u_mid.x > 0.001 && above && stack) {
    vec2 uv = planeUV(rd, rdY, ALT_MID * 0.55, u_windOff * 0.6);
    vec2 s = stratiform(uv, 0.50, 0.35);
    // mottling from overlapping membranes. Stretched along the flow, it lines up into bands converging on the horizon
    float fleck = smoothstep(0.40, 0.74, fbm4(uv * vec2(2.4, 4.8) + 41.0));
    float thick = clamp(s.y * 0.62 + fleck * 0.38, 0.0, 1.0);

    vec3 shade  = mix(vec3(0.055, 0.062, 0.078), vec3(0.40, 0.43, 0.51), dayF);
    vec3 bright = mix(vec3(0.10, 0.11, 0.14), vec3(0.90, 0.91, 0.92), dayF);
    bright = mix(bright, bright * vec3(1.12, 0.92, 0.76), sunsetF * 0.8);
    vec3 col = mix(bright, shade, thick);

    // the sun through frosted glass: light wraps around more the closer to
    // the sun's direction and the thinner the membrane. The sun's disc is
    // hidden by the membrane, leaving only a broad, outline-less bloom
    float through = exp(-sunAng * 1.7) * max(dayF, sunsetF * 0.6);
    col += mix(vec3(1.0, 0.98, 0.92), vec3(1.05, 0.72, 0.45), sunsetF)
         * through * (1.0 - thick * 0.75) * 0.85;
    col += flash * vec3(0.75, 0.80, 1.0) * 0.5;

    OVERM(col, s.x * u_mid.x * 0.95 * horizonFade, MV_STRAT(ALT_MID * 0.55, 0.6));
  }
#endif
  // Altocumulus Ac (sheep cloud) — larger than cirrocumulus, with grains shaded individually
  // (and under a sheet of it lights the strip of clear air along the horizon:
  // down to where the ground takes over, so no line of blue is left between)
#define ACLOW (dayF * (1.0 - smoothstep(0.12, 0.55, sunEl)))
#define ACSUN mix(vec3(1.0, 0.93, 0.76), cloudSun, sunsetF * 0.35)
#ifdef FEAT_CLOUD_LAYERS
  if (u_mid.y > 0.72 && stack && rd.y > -0.06) {
    float strip = (1.0 - smoothstep(0.02, 0.26, rd.y)) * mix(0.42, 1.0, exp(-sunAng * 0.75))
                * ACLOW * smoothstep(0.72, 0.95, u_mid.y);
    if (strip > 0.0) OVER(ACSUN, strip * 0.9);
  }
#endif
#ifdef FEAT_CLOUD_LAYERS
  if (u_mid.y > 0.001 && above && stack) {
    vec2 acUV = planeUV(rd, rdY, ALT_MID * 2.2, u_windOff * 0.6), acFw = planeFoot(rd, rdY, ALT_MID * 2.2);
    // (past the most a sky of its own makes of it, the layer runs together
    // into a sheet: below that, what it always was, to the pixel)
    float sheet = smoothstep(0.72, 0.95, u_mid.y);
    vec3 col = vec3(0.0);
    float acA = 0.0;
    if (sheet < 1.0) {
      vec4 g = flocks(acUV, 10.0, 0.85, 0.40, u_mid.y, 2.4, ldir, true, acFw);
      col = cloudColor(g.w, g.y, 0.15 + 0.3 * g.z, dayF, nightM, sunsetF, flash, gloom, 0.9, cloudSun, 0.5);
      acA = g.x * horizonFade;
    }
    if (sheet > 0.0) {
      vec4 g = acSheet(acUV, acFw, ldir, rd.y);
      vec3 sc = cloudColor(g.x, g.y, g.z, dayF, nightM, sunsetF, flash, gloom, 1.3, cloudSun, 0.5);
      // a low sun comes through the thin of the layer pale
      sc = sc * 0.93 + ACSUN * exp(-sunAng * 1.3) * (1.0 - g.w) * ACLOW * 0.26;
      // (the mass overhead is a plain grey; the blue is the air's)
      sc = mix(sc, vec3(dot(sc, vec3(0.3333))), 0.45 * g.w);
      col = mix(col, sc, sheet);
      // (it thins out before the horizon, leaving that strip)
      acA = mix(acA, g.x * smoothstep(0.02, 0.26, rd.y), sheet);
    }
    OVERM(col, acA, MV_PLANE(ALT_MID * 2.2, 0.6));
  }
#endif
  // Lenticular banks — long smooth lenses low over the horizon, each a dark
  // flat shape against the bright sky, sharp along the top and soft beneath.
  // Laid out round the sky rather than on a plane, where they'd crowd into
  // the horizon's vanishing point instead of lying along it
#ifdef FEAT_CLOUD_LAYERS
  if (LENT_AMOUNT > 0.001 && above && stack && rd.y < 0.42) {
    float lentA = 0.0;
    vec2 ld = vec2(sin(az + u_windOff * 0.02), cos(az + u_windOff * 0.02));
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float base = 0.055 + fk * 0.052 + (vnoise(ld * 1.1 + 70.0 + fk * 9.0) - 0.5) * 0.05;
      float n = vnoise(ld * (1.7 + fk * 0.7) + vec2(13.0 + fk * 7.0, u_evo * 0.03)) * 0.72
              + vnoise(ld * (6.0 + fk * 1.7) + vec2(fk * 3.0, 31.0)) * 0.28;
      float h = smoothstep(mix(0.60, 0.42, LENT_AMOUNT), 0.82, n) * (0.042 - fk * 0.008);
      if (h <= 0.0) continue;
      float ragged = (vnoise(ld * 42.0 + fk) - 0.5) * 0.006;
      float y = rd.y - base + ragged;
      float top = 1.0 - smoothstep(h * 0.62 - 0.002, h * 0.62 + 0.003, y);
      float bot = smoothstep(-h * 0.5 - 0.009, -h * 0.5 + 0.004, y);
      lentA = max(lentA, top * bot * smoothstep(0.0, 0.010, h));
    }
    if (lentA > 0.0) {
      vec3 lc = cloudColor(lentA, 0.0, 1.0, dayF, nightM, sunsetF, flash, gloom, 1.4, cloudSun, 0.3);
      lc = mix(lc, vec3(dot(lc, vec3(0.3333))), 0.5) * 0.92;
      OVER(lc, lentA * smoothstep(0.0, 0.25, LENT_AMOUNT) * 0.95);
    }
  }
#endif
  // Nimbostratus Ns (rain cloud) — the rain-bearing cloud. Its undulating base's thickness variation becomes the light/dark directly
#ifdef FEAT_CLOUD_LAYERS
  if (u_mid.z > 0.001 && above && stack) {
    vec2 s = stratiform(planeUV(rd, rdY, ALT_MID * 0.30, u_windOff * 0.6), 0.10, 1.0);
    // no direct sunlight reaches it at all, so color can be one-dimensional: "thickness → shade".
    // cloudColor's shadow blending caps at 0.85 and never sinks to the photo's charcoal
    vec3 lit = mix(vec3(0.050, 0.055, 0.068), vec3(0.74, 0.75, 0.76), dayF);
    lit += vec3(0.12, 0.06, 0.03) * sunsetF;
    // real rain clouds sit between "charcoal and mid-grey", never pure black or white.
    // the thicker the cloud, the lower the dark end sinks
    vec3 col = lit * mix(0.74, mix(0.40, 0.20, u_mid.z), s.y);
    col += flash * vec3(0.75, 0.80, 1.0) * 0.6;
    OVERM(col, s.x * u_mid.z * 0.99 * horizonFade, MV_STRAT(ALT_MID * 0.30, 0.6));
  }
#endif
`;

export const LOW_CLOUDS = `
  // ── Low layer, under 2000m ──────────────────────────
  // Stratocumulus Sc (roll cloud) — large mottled masses, arranged as rolls
#ifdef FEAT_CLOUD_LAYERS
  if (u_low.y > 0.001 && above && stack) {
    vec2 g = granular(planeUV(rd, rdY, ALT_LOW * 1.9, u_windOff * 1.2), 1.22, 0.5, 0.78, ldir);
    vec3 col = cloudColor(g.x, g.y, 0.48, dayF, nightM, sunsetF, flash, gloom, 1.05, cloudSun, 0.0);
    float scA = g.x * u_low.y * 0.95 * horizonFade;
    // Over a tower, as the cumulus's fringes (below): only what is nearly
    // opaque crosses it, in the tower's own tone. Here it is the amount
    // that makes a grain translucent, not its edge — a trace of the layer
    // is a few percent of cloud in every grain — and toward the horizon,
    // where the towers stand, its rolls are drawn out flat: laid across the
    // tower as they were, a sky with a trace of it in had the mass ruled
    // with faint pale and grey streaks, a smear across the cauliflower
    // (the volumetric tower's smooth shaded faces showed it most)
#ifdef FEAT_CB
    if (cbMask > 0.001) {
      scA *= 1.0 - cbMask * (1.0 - smoothstep(0.60, 0.97, scA)) * 0.92;
      col = overTower(col, 1.0 - g.x, cbMask, cbCol, cbBack, mix(cloudSun, vec3(1.0, 0.86, 0.58), 0.35 * sunsetF));
    }
#endif
    OVERM(col, scA, MV_PLANE(ALT_LOW * 1.9, 1.2));
  }
#endif
  // Cumulus Cu (cotton cloud) — dome-shaped billowing lumps. The heaviest layer, so skip it at tiny amounts
#ifdef FEAT_CUMULUS
  if (u_low.z > 0.02 && above && stack) {
    // ── Cumulus as a slab: a base and the climb above it ──
    // A cumulus is a column standing on a flat base, all its lumps on the
    // one level (where the rising air reaches its dew point), and seen from
    // below it is two things: a flat underside in its own shade, and a
    // sunlit body that shows past it. So the field is read on two planes —
    // the base's, and one the slab's depth over it — and a ray is followed
    // up through the slab between them (see the climb, below). Where it is
    // already inside a lump at the base it sees the underside; where it
    // passed in front of the lump at the base and gets in further up, the
    // flank and the crown. The base's lower edge is the far rim of its
    // footprint, and a footprint on a level plane, seen ever more edge-on
    // with distance, draws a ruler-flat line — the flat bottoms a
    // photograph's cumulus stack up toward the horizon in.
    //
    // The two do not take one light. The base is the underside: a smooth
    // blue-grey with nothing of its own to model. The flank turns from that
    // grey to white by how high up it the ray gets in: just over the base's
    // near edge, at the lump's foot, in the shade of the body above it; a
    // little higher, where the sun is on it. So the line between grey and
    // white follows each lump's own form, a fairly sudden turn rather than a
    // shading laid over the whole layer. (Shaded instead by the field's own
    // light, the slab came out a uniform grey-white with grey blotches
    // scattered through it at random, a camouflage print.) Against the sun
    // a lump is lit from behind instead: its core dark, its margin glowing.
    //
    // during high wind the whole sky wobbles slightly.
    // driven by u_windOff (which only advances in wind) so the phase is
    // continuous across u_time's wrap; at full gust its rate matches the
    // old u_time * 2.3 / 1.7 frequencies
    vec2 wob = u_wind * 0.01 * vec2(
      sin(u_windOff * 10.0 + rd.y * 8.0),
      cos(u_windOff * 7.4 + rd.x * 6.0)
    );
    // the smaller the amount, the higher the threshold — sparse clouds only sprout here and there
    float edge = 0.88 - u_low.z * 0.52;
    // and fewer of them round a thunderstorm: the air a towering cloud lifts
    // comes down again around it, warmed as it sinks, and the small cumulus
    // in that ring are suppressed — the clear sky a tower stands in, rather
    // than a field of lumps laid over its foot
    edge += 0.12 * smoothstep(0.10, 0.60, u_low.w);
    // The amount sets how much of the sky the lumps cover (the threshold
    // above), not how solid each one is: scaled by it as well, a fair sky's
    // grey bases came out at 60% and the blue showed through them in muddy
    // patches. A lump is opaque; only a trace of cumulus fades in
    float solid = smoothstep(0.02, 0.30, u_low.z);
    // A cumulus edge is soft: the ramp the other layers use cut each lump out
    // of the blue like paper overhead, where it is narrowest. Widened about
    // the same threshold, so the lumps keep their size and lose the outline.
    // (Taken back by four tenths for the field read CU_L times coarser: a
    // ramp in density spans that many times the pixels, and at the full
    // width the margins smeared out into a blur)
    float cuRamp = (ramp + 0.14) * 0.6;
    float cuSoft = 0.07;
    // Locality: a real sky's clouds gather — a flock here, a bare stretch
    // there, a street downwind — where a noise field cut at one threshold
    // is evenly peppered everywhere. A much coarser field moves the
    // threshold around the sky, denser in some quarters and sparser in
    // others; it fades out as the cover closes, since a full deck is a deck
    {
      vec2 puv = planeUV(rd, rdY, ALT_LOW * 2.5, u_windOff * 0.7);
      float patch = fbm2(puv * 0.045 + 61.0) - 0.5;
      edge += patch * 0.34 * (1.0 - smoothstep(0.55, 0.9, u_low.z));
    }

    // the tower's lining color, for a lump in front of it (overTower)
#ifdef FEAT_CB
    vec3 cbGlow = mix(cloudSun, vec3(1.0, 0.86, 0.58), 0.35 * sunsetF);
#endif
    // ── The base and the top of the slab ──
    vec2 cuStr = vec2(1.0 / CU_STR, 1.0);
    // the slab's depth as the top plane is set over the base's, held to
    // CU_KF of shift where the base is crossed further off than that allows
    // (see CU_K): xb is how far off, in field units
    float xb = length(rd.xz) / rdY * CU_ALT;
    float cuK = min(CU_K, CU_KF / max(xb, 1e-3));
    vec2 cuv = (planeUV(rd, rdY, CU_ALT, u_windOff / CU_L) + wob) * cuStr;
    vec2 tuv = (planeUV(rd, rdY, CU_ALT * (1.0 + cuK), u_windOff / CU_L) + wob
              + vec2(CU_LEAN * cuK * CU_ALT, 0.0)) * cuStr;
    // The base is read down to CU_M under the threshold (the fractus's gate
    // reads it there), the crown only to the lumps' soft margin and a little
    // more: past what the early-out spares, the climb below takes the field
    // at its estimate (w) and the lumps as they are
    vec2 q0, q1;
    float formT, formB;
    vec4 dl = cuField(cuv, churn, ldir, edge, edge - CU_M - 0.01, false, q0, formB);
    vec4 tl = cuField(tuv, churn, ldir, edge, edge - cuSoft - 0.05, true, q1, formT);
    float dlz = max(dl.x, edge - CU_M);
    // ── One lump, not two pictures ──
    // Cut each plane at the threshold and lay one over the other, and a
    // lump was two soft copies of itself shifted along the line of sight:
    // seen from thirty degrees up and more, a streak pointing at the
    // horizon's vanishing point rather than a cumulus. So the slab is read
    // as the density along the ray as it climbs through it, u 0 at the base
    // and 1 at the crown's plane, and the lump as a dome on its base: at
    // height u it reaches only as far as the density stands CU_W u² over
    // the threshold, wide and flat at the foot, narrowing to its crown. One
    // question then decides the pixel: does the ray, anywhere on its climb,
    // get inside the dome? Its deepest reach, hmax, sets the alpha —
    // one outline, one soft margin — and where it first gets in, uHit, sets
    // the light. The flat base is the dome's foot: below its far rim the ray
    // passes under the lump.
    // The climb is read at four heights. Its two ends are the planes' full
    // readings; between them the field is taken straight across (the warp's
    // place on the plane too) and only the lumps — one texel each — read
    // afresh: with the ends alone, a ray that passed in front of a lump at
    // the base and over it at the crown never met its side, and a lump seen
    // low in the sky split into a crown floating over its base
    float f0 = dl.w, f1 = tl.w;
    float h0 = dlz - edge;
    float hmax = h0, lm = 0.0, lt = 0.0; // (lm: the lumps at a third of the climb, for the margin's fibres; lt: at its top)
    for (int k = 1; k < 4; k++) {
      float u = float(k) / 3.0;
      float lk = cuLump(mix(q0, q1, u));
      if (k == 1) lm = lk;
      lt = lk;
      float hk = mix(mix(f0, f1, u), lk, CU_ENV) - edge - CU_W * u * u;
      hmax = max(hmax, hk);
    }
    // How high up the lump the ray gets in, as a share of its way from the
    // foot to where it reaches deepest: 0 at the foot, 1 for a ray that only
    // grazes the dome. Taken off the climb's straight line rather than found
    // as where it first crosses — among four heights the first crossing
    // jumps from one to the next as an earlier bump comes up, and the light
    // jumped with it, a flicker along lines through the lumps
    float uHit = clamp(-h0 / max(hmax - h0, 0.02), 0.0, 1.0);
    // Against the sun a lump is lit from behind, like the tower: a thick
    // core shows the eye its shadowed face and goes a blue-grey (violet at
    // dusk), while a thin lump and every lump's margin glow with the light
    // coming through them. The thin ones carry the day here — a fair sky's
    // small cotton round the sun stays bright, only real cores darken.
    // Reaching out to CU_BACK from the sun, not the tower's thirty-five
    // degrees: a lump fifty degrees off a high sun still shows the eye its
    // far, shaded side (the sunward cumulus of a photograph, dark-cored with
    // a bright fringe, stand well out from the sun), and with the reach that
    // short they came out flat white cut-outs. backlitInView's gate for the
    // cumulus reads the same reach. (Read only near a lump: the fibres, the
    // lump and the fractus are all within CU_FR and a little of its margin)
    float cuDayW = smoothstep(0.30, 0.50, sunEl), cuBack = 0.0, cuBackD = 0.0;
    vec3 cuShade = vec3(0.0), cuRim = vec3(0.0);
#ifdef FEAT_BACKLIT
    if (hmax > -CU_FR - 0.05) {
      float cuApart = sunApart(rd, sunDir, mix(0.5, 1.0, smoothstep(0.15, 0.60, sunEl)));
      float cuGate = backGate(sunDir);
      cuBack = (1.0 - smoothstep(0.30, mix(CU_BACK, CU_BACK_DAY, cuDayW), cuApart)) * cuGate;
      cuBackD = (1.0 - smoothstep(0.70, mix(CU_BACK, CU_BACK_DAY, cuDayW), cuApart)) * cuGate;
    }
    if (cuBack > 0.0) {
      vec3 ambient, glow, sunL, shade, moon, leaden;
      float diffuse;
      cloudLight(dayF, nightM, sunsetF, cloudSun, 0.0, ambient, glow, sunL, shade, moon, leaden, diffuse);
      // lighter than the tower's: a lump is a few hundred metres through, not kilometres
      cuShade = mix(shade, ambient + glow, 0.40) + moon * 0.3;
      cuRim = mix(cloudSun, vec3(1.0, 0.86, 0.58), 0.35 * sunsetF) * (1.45 + 0.6 * exp(-sunAng * 5.0));
      // a lump hanging in front of a tower that hides the sun is in the
      // tower's shadow: nothing comes through it to glow
      cuRim = mix(cuRim, cuShade, cbMask);
    }
#endif
    float den = smoothstep(-cuSoft - 0.01, cuRamp - cuSoft, hmax);
    // ── The margin comes apart ──
    // Past the soft ramp above a lump's margin thins out into fibres combed
    // along the wind (cuFibre), fading to nothing. Nothing is cut here: a level
    // cut through noise draws shards and brush strokes, each with an outline,
    // so the alpha only ever follows the fibres smoothly, and the haze the
    // ramp gave stays under them. Two parts. The ramp's own margin is thinned
    // along the fibres, the more the thinner it is, nothing at all in the body.
    // And past the ramp a thin veil (env, off the same depth into the dome)
    // trails out: its haze, some fifth of it, and the rest the fibres, only
    // their crests far out, with the ripple running through them the thinner
    // it gets. It reaches further on a lump's downwind side, where the lumps'
    // coarse octave falls away downwind (lDown: higher a little upwind of here
    // than here), and frays less on its upwind side, and on some stretches of
    // any side not at all. Lit as the ramp's thin margin is, white through and
    // glowing toward the sun, so it is brightest there and its brightness is
    // the fibres' own, and a pale haze away from the sun; a little thicker
    // toward the sun, a little thinner off it. (Read only in the band it can
    // show in; the
    // lumps at a third of the climb are the climb's own reading, lm)
    if (hmax > -CU_FR - 0.05 && den < 0.97 && gloom < 1.0) {
      vec2 fp = mix(cuv, tuv, 1.0 / 3.0);
      float bend = cuFrayBend(fp);
      float fray = cuFray(bend);
      if (fray > 0.0) {
        float lDown = cuLump(mix(q0, q1, 1.0 / 3.0) - vec2(0.40, 0.06)) - lm;
        float env = smoothstep(-CU_FR, 0.02, hmax + CU_FTAIL * max(lDown, 0.0));
        if (env > 0.14) {
          vec3 fb = cuFibre(fp, planeFoot(rd, rdY, CU_ALT * (1.0 + cuK / 3.0)), bend, env < 0.7);
          float rp = 0.70 * (1.0 - smoothstep(0.25, 0.70, env));
          float tex = fb.x * mix(1.0, 0.72 + 0.56 * fb.z, rp);
          float hold = fb.y * fray * mix(0.55, 1.0, smoothstep(-0.20, 0.12, lDown));
          float thin = max(0.97 - den, 0.0) * (1.0 - smoothstep(0.0, 0.16, hmax));
          float lo = 0.56 - 0.50 * env;
          float veil = max(env * sqrt(env) - 0.05, 0.0) * (0.18 + 0.82 * smoothstep(lo, lo + 0.48, tex))
                     * CU_FV * mix(0.8, 1.2, cuBack) * hold * (1.0 - gloom);
          den = 1.0 - (1.0 - den * mix(1.0, 0.12 + 0.88 * smoothstep(0.08, 0.92, tex), thin * hold)) * (1.0 - veil);
        }
      }
    }
    // the air between: a distant lump takes on the horizon's color and its
    // shading goes flat with it, and only the last degrees fade it out —
    // where horizonFade had every lump turning translucent from fourteen
    // degrees down, and the rows of flat bottoms receding to the horizon
    // dissolved into the blue before they could form. (Under three degrees
    // the plane's crossing is held at rdY's floor and its picture smears
    // into vertical streaks: there it must go)
    float cuAir = 0.0, cuFadeH = 0.0;
    vec3 airCu = vec3(0.0);
    if (hmax > -CU_FR - 0.05) {
      cuAir = 1.0 - exp(-(0.35 + 0.40 * u_haze) * 0.05 / rdY);
      airCu = skyWeather(airSky, dayF, gloom);
      cuFadeH = smoothstep(0.03, 0.12, rd.y);
    }
    if (den > 0.0) {
      // Which flank the eye sees. With the sun off to the side a lump has a
      // lit flank and a shaded one, so the lit-ness swing is widest there;
      // with the sun behind the eye every face in view is lit, and toward the
      // sun every face in view is the far one. Only a lump seen side-on —
      // low in the sky, under a sun low enough to light it from the side —
      // shows its flanks at all; overhead it is all crown and base
      float cuAz = dot(normalize(rd.xz + vec2(1e-5)), ldir);
      float cuSide = (1.0 - smoothstep(0.35, 0.85, sunEl)) * (1.0 - smoothstep(0.15, 0.65, rd.y));
      // how far the flank swings the lit-ness, and which way the whole lump leans
      float cuFlank = 1.6 * (1.0 - cuAz * cuAz) * cuSide;
      float cuBias = -cuAz * 0.30 * cuSide;
      float alpha = den * solid * cuFadeH;
      alpha *= 1.0 - cbMask * (1.0 - smoothstep(0.60, 0.97, den)) * 0.92;
      // and over a tower, the lumps low in the sky go: there they are far
      // off, flattened into plates by the distance, and laid across the
      // tower's foot each was a grey disc with a lit rim, a clutter over the
      // mass. (They faded out there before, with every lump near the
      // horizon; a tower's own skirt of cumulus is its own)
      alpha *= 1.0 - cbMask * (1.0 - smoothstep(0.08, 0.30, rd.y)) * 0.9;
      // the underside, eased in over the last few hundredths of density so
      // its flat grey and the flank's light meet without a drawn line
      // (under a sun well up the two meet over the whole width the base's
      // reading has: a sharp turn there is the line along the near edge of a
      // flat grey base, in the old look that a lump eases into away from the sun)
      float undW = cuDayW * backGate(sunDir);
      float undF = smoothstep(-0.02 - 0.13 * undW, 0.04 + 0.10 * undW, h0);
      // how much of a lump this is: its deepest reach into the dome
      float thick = smoothstep(0.0, 0.40, hmax);
      // ── against the sun ──
      // Seen toward the sun a lump shows its shaded side, and what light
      // reaches the eye has come through it: a thick core lets almost none
      // through and goes a dark blue-grey, while a thin margin, a tuft, a
      // fragment — an optical depth about one — sends the sun's light on
      // forward and glows, a silver lining hugging the outline, the
      // brighter the nearer the sun. The depth is the dome's: how far the
      // ray gets into it. The glow is the light scattered once forward,
      // tau·e^-tau of it, by a Henyey–Greenstein phase (g 0.6) toward the
      // sun — strong only within some tens of degrees of it — so as the
      // view turns from side-lit to backlit the glow grows out of the lit
      // flank continuously, and the darkening of the core rides cuBack
      // (zero away from the sun) the same way
      // (its florets show in it, as the thicker and thinner parts of a core
      // a backlit lump is all but black and grey through)
      float tau = (14.0 * max(hmax + cuSoft, 0.0) + 0.2) * (1.0 + (tl.z - 0.47) * 1.6 * thick);
      float cosS = cos(sunAng);
      float hg = 0.64 / pow(1.36 - 1.2 * cosS, 1.5);
      float fwd = tau * exp(-tau) * hg * backGate(sunDir) * (1.0 - gloom);
      float deep = 1.0 - exp(-tau / 2.6);
      // (how much of the light from behind: under a sun well up, a plateau
      // some forty degrees out from it, then easing out to the reach)
      float wBack = mix(cuBack * cuBack * mix(0.7, 1.0, deep), cuBackD, cuDayW);
      // ── its light, side- and front-lit ──
      // The flank turns from the base's grey to white by how high up it the
      // ray gets in: low on it, in the shade of the body above; higher, in
      // the sun. A fairly sudden turn, following each lump's own form — the
      // line between the lit crown and the shaded foot. A thin margin is lit
      // through, a white over the blue, never a translucent grey. The crown
      // carries its florets: the field's lit-ness toward the sun, and soft
      // soft grey folds where the detail octaves run low
      float opq = smoothstep(0.25, 0.85, den);
      float rel = uHit;
      // (with the sun behind the eye the flank in view faces it, lit to its
      // foot, and only the underside is left in shade)
      float shadeF = (1.0 - smoothstep(0.12, 0.55, rel)) * mix(0.20, 0.90, thick) * opq
                   * (1.0 - 0.6 * max(-cuAz, 0.0) * smoothstep(0.05, 0.25, sunEl));
      // (the florets soft grey where the detail sits low: a fold between them)
      float crease = (1.0 - smoothstep(0.30, 0.50, tl.z)) * smoothstep(0.4, 0.8, rel) * thick;
      float tgrad = clamp(tl.y * 3.0, -1.0, 1.0);
      float wlit = (tl.y * 1.0 + tgrad * cuFlank * 0.5) * smoothstep(edge - cuSoft - 0.05, edge - cuSoft + 0.02, tl.x) + cuBias + 0.30 - crease * 0.45;
      wlit = mix(wlit, -0.35, shadeF);
      // the underside: a smooth blue-grey, darker only under a big lump,
      // with nothing of its own to shade; a sun low enough gets under it
      float thickB = smoothstep(0.10, 0.55, h0) * mix(0.50, 0.90, smoothstep(0.35, 0.75, u_low.z));
      float under = smoothstep(0.30, 0.02, sunEl);
      float blit = mix(0.30, mix(-0.35, 0.45, under), opq);
      float bsh = mix(0.15, 1.0, thickB) * (1.0 - 0.8 * under) * opq;
      vec3 c = cloudColor(den, mix(wlit, blit, undF),
                          mix(shadeF * 0.95 + thick * 0.12 + crease * 0.25, bsh, undF),
                          dayF, nightM, sunsetF, flash, gloom, 1.0, cloudSun, 0.0);
      if (cuBack > 0.0) {
        // ── against a sun well up ──
        // From some twenty degrees up the sun stands above and beyond the
        // lump and the face the eye sees is not one shade: it is the dark
        // core and bright fringe below only at a sunset, whose look is left
        // as it is (cuDayW is exactly 0 there). The tone (T) is laid out from
        // smooth things only, so that grey comes as broad shading:
        //   The belly: where the lumps stand higher a third of the way up the
        //   climb than at its top (lm against lt), the ray enters low on the
        //   dome. Those are one octave of noise each, so near flank and underside
        //   turn into the crown across a wide soft band, with no line at the
        //   base's near rim, darkest under the lump's own middle (lm), and lighten
        //   toward the thin far rim as the depth gives out (hmax, its slope kept
        //   gentle: taken steeply, its level sets were dark tongues of their own).
        //   The crown: bright, a little less so the deeper the lump (thick), so
        //   its top and margins are its brightest, with broad folds across it
        //   (form, see cuField). Those also move the belly's edge about, so a
        //   dark mass runs up into the crown; on the crown's own upper part a
        //   fold darkens half as far, so grey there stays a soft shading.
        // Nothing finer goes into the tone. It once took the detail's fine
        // octaves and the field's sunward difference through a steep curve, on a
        // crown whose depth alone sat near the dark end, so the noise decided
        // what was white and level sets of it came out as dark stains and
        // specks, at their worst on the lumps high in a wide view; a relief of the
        // finest octaves on top of that crumpled the lumps near the sun.
        // The tone works out as a share of each light, two numbers, not as
        // colors. Weigh any addition here against a timing: with one more number
        // kept alive past the climb's reads this program has been measured to go
        // some 17% over (an M2 Max, a fair sky), a step and not a slope, as if it
        // sat just under some limit of what the GPU holds at once
        float dA = 0.0, dB = 0.0;
        float dayW = cuDayW;
        if (dayW * cuBackD > 0.0) {
          // (the crown's reading is good as far as it was read)
          float tW = smoothstep(edge - cuSoft - 0.05, edge - cuSoft + 0.02, tl.x);
          // (the air flattens a far lump's darks)
          float cuNear = smoothstep(0.10, 0.40, rdY);
          float form = formT * tW;
          float low = smoothstep(-0.6, 0.1, lm - lt + form * 0.25);
          float foot = low * smoothstep(-0.02, 0.50, hmax + form * 0.06);
          float Tc = 0.83 + 0.45 * max(form, form * mix(0.5, 1.0, low)) - 0.14 * thick;
          float Tb = mix(0.42, 0.08, smoothstep(0.45, 1.1, lm));
          float T = clamp(mix(Tc, Tb, foot * mix(0.55, 1.0, cuNear)), 0.0, 1.0);
          float M = mix(0.86, 1.0, T) * deep;
          // (the thin margin stays the rim's, as below)
          dA = 0.62 * (1.0 - deep) + 0.60 * T * M;
          dB = mix(mix(1.0, 0.70, cuNear), 0.52, T) * M;
        }
        vec3 bc = mix(cuRim * 0.62, cuShade * mix(1.05, 0.88, thick), deep);
        bc = mix(bc, cuRim * dA + cuShade * dB, dayW);
        // (strongest against the sun itself, easing in from the reach)
        c = mix(c, bc, wBack);
      }
      c += mix(cloudSun, cuRim, cuBack * 0.5) * fwd * 0.22 * max(dayF, sunsetF) * (1.0 - cbMask);
#ifdef FEAT_CB
      if (cbMask > 0.001) c = overTower(c, 1.0 - thick, cbMask, cbCol, cbBack, cbGlow);
#endif
      c = mix(c, airCu, cuAir);
      float hAlt = CU_ALT * (1.0 + uHit * 0.5 * cuK);
      OVERM(c, alpha * 0.97, MV_PLANE(hAlt, 1.0 / CU_L) + MV_WOB(hAlt));
    }
    // ── Fractus: the ragged fragments round the lumps ──
    // A growing cumulus sheds small ragged pieces about its margin and a
    // dying one leaves them behind: tufts at its own base, drifting with it.
    // So they are read on the base's plane, at a finer scale than the lumps,
    // and only near a lump — within a band of the base's density under its
    // threshold — and none out in the open blue, where a fair sky's flecks
    // read as a second, smaller cloud layer. (The band's low end is where
    // the base's early-out leaves its density unread, so the gate is exact,
    // and it skips the fragments' own field wherever no lump is near)
    float fgate = smoothstep(edge - CU_M, edge - 0.07, dlz) * (1.0 - smoothstep(edge - 0.01, edge + 0.08, dlz));
    if (fgate > 0.0) {
      vec2 fuv = cuv * 2.4 + 51.7;
      float fedge = 0.80 - u_low.z * 0.20;
      vec3 fl = cloudField(fuv, churn * 1.2, ldir, fedge - cuSoft, cuRamp, fedge - cuSoft - 0.01);
      float falpha = fl.x * fgate * solid * cuFadeH * (1.0 - cbMask * 0.6);
      if (falpha > 0.0) {
        // thin: lit through, a soft white with only a little grey
        vec3 fc = cloudColor(fl.x, fl.y * 0.6 + 0.2, smoothstep(fedge, fedge + 0.35, fl.z) * 0.4, dayF, nightM, sunsetF, flash, gloom, 1.0, cloudSun, 0.0);
        if (cuBack > 0.0) fc = mix(fc, cuRim * mix(1.0, 0.85, fl.x), cuBack);
#ifdef FEAT_CB
        if (cbMask > 0.001) fc = overTower(fc, 1.0 - smoothstep(fedge, fedge + 0.30, fl.z), cbMask, cbCol, cbBack, cbGlow);
#endif
        fc = mix(fc, airCu, cuAir);
        OVERM(fc, falpha * 0.9, MV_PLANE(CU_ALT, 1.0 / CU_L) + MV_WOB(CU_ALT));
      }
    }
  }
#endif
  // Stratus St (fog cloud) — hangs low. Denser toward the horizon
#ifdef FEAT_CLOUD_LAYERS
  if (u_low.x > 0.001 && above && stack) {
    vec2 s = stratiform(planeUV(rd, rdY, ALT_LOW * 0.5, u_windOff * 1.2), 0.45, 0.45);
    vec3 col = cloudColor(0.95, -0.25, 0.60,
                          dayF, nightM, sunsetF, flash, gloom, 1.2, cloudSun, 0.0) * 0.86;
    float lowBias = mix(1.0, 0.40, smoothstep(0.05, 0.55, rd.y));
    OVERM(col, s.x * u_low.x * lowBias * 0.95 * horizonFade, MV_STRAT(ALT_LOW * 0.5, 1.2));
  }
#endif
`;
