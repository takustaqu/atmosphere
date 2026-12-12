// GLSL for sky.ts. The order of the interpolations there defines the shader.

export const CELESTIAL_FUNCTIONS = `
/**
 * The Milky Way, as a band around a fixed galactic pole.
 *
 * The renderer has no sidereal time — the star field is pinned to the view
 * direction, not to a rotating celestial sphere — so the galactic plane is a
 * fixed great circle too. Chosen to arc overhead at an angle that reads like a
 * summer sky rather than to match any particular date.
 *
 * Returns additive light, which is only correct because the composite is linear
 * now: a faint band over a near-black sky is exactly the case where adding in
 * gamma-encoded values goes wrong.
 */
#ifdef FEAT_DARKSKY
float milkyWayBand(vec3 rd, float amt, out float bulgeOut, out float riftOut,
                   out float glowOut, out float baseOut) {
  bulgeOut = 0.0;
  riftOut = 0.0;
  glowOut = 0.0;
  baseOut = 0.0;
  if (amt < 0.001) return 0.0;
  const vec3 POLE = vec3(0.4338, 0.8073, 0.4000);
  float lat = asin(clamp(dot(rd, POLE), -1.0, 1.0));

  // a coordinate running ALONG the band, so structure can be stretched the way
  // a galaxy's is instead of being isotropic blobs
  vec3 e1 = normalize(cross(POLE, vec3(0.0, 1.0, 0.0)));
  vec3 e2 = cross(POLE, e1);
  float lon = atan(dot(rd, e2), dot(rd, e1));

  // The galactic-centre bulge: the band is not uniform along its length — one
  // stretch swells wide and bright, and the rest thins away from it. Chord
  // distance (2 sin(dl/2)) keeps the falloff periodic in lon with no seam.
  // -2.45 sits low in the default framing's field of view (measured, not
  // guessed), so the band reads brightest near the horizon and thins overhead.
  float dl = 2.0 * sin(0.5 * (lon + 2.45));
  float bulge = exp(-dl * dl * 2.2);
  bulgeOut = bulge;

  // width swells around the bulge (smaller exponent = wider profile) and the
  // whole band brightens there
  float w = mix(1.45, 0.70, bulge);
  float band = exp(-lat * lat * 30.0 * w) * 0.62 + exp(-lat * lat * 6.0 * w) * 0.38;
  band *= 0.40 + 1.05 * bulge;
  // the SMOOTH band, before the star-cloud structure and the dust: the star
  // grain follows this. Real star density varies gently along the band — the
  // patchiness the eye sees is absorption, which the rift term carries — and
  // driving the grain off the structured value instead punches holes of
  // missing stars into every dip of the glow
  baseOut = band * amt;

  // star clouds: two octaves, stretched along the band
  vec2 q = vec2(lon * 2.6, lat * 7.0);
  float structure = fbm4(q) * 0.62 + fbm(q * 3.4) * 0.38;
  band *= 0.30 + 1.25 * structure;

  // Dust, three scales. All of it lives close to the plane, so skip the whole
  // stack for the wide faint skirts of the profile.
  if (abs(lat) < 0.45) {
    // the Great Rift: one long dark lane running along the band past the bulge,
    // wandering off-axis, its width and depth uneven along its length. This is
    // deliberately a path in (lon, lat), not a threshold on isotropic noise —
    // that is what keeps it reading as a rift and not as blobs. A second,
    // finer wobble roughens the shoulders so the edge reads torn, not drawn.
    float riftPath = (fbm2(vec2(lon * 1.1, 2.7)) - 0.5) * 0.24
                   + (fbm2(vec2(lon * 6.3, 4.4)) - 0.5) * 0.055;
    float riftHalf = 0.035 + 0.060 * fbm2(vec2(lon * 1.7, 8.9));
    float rp = (lat - riftPath) / riftHalf;
    float riftDepth = smoothstep(0.04, 0.50, bulge)
                    * (0.45 + 0.55 * fbm2(vec2(lon * 2.3, 15.1)));
    // exported: the dust sits in FRONT of the star field, so the star layers
    // multiply this in — a rift that only dims the glow floats behind the
    // stars. Faded with amt (saturating well below full) or the rift-hidden
    // stars would pop back the instant the Milky Way crosses zero
    riftOut = exp(-rp * rp) * riftDepth * min(amt * 2.0, 1.0);
    band *= 1.0 - 0.85 * riftOut;

    // Several soft irregular mid-scale lanes, not one drawn line — and their
    // latitude sheared by a longer noise so they cross the band at shifting
    // angles instead of stacking into corduroy parallel to it
    float laneLat = lat + (fbm2(vec2(lon * 3.1, 7.7)) - 0.5) * 0.16;
    float dust = fbm(vec2(lon * 1.9, laneLat * 5.5) + 11.0);
    float lanes = smoothstep(0.40, 0.66, dust) * smoothstep(0.20, 0.02, abs(laneLat));
    band *= 1.0 - 0.42 * lanes;

    // small-scale mottling, sheared against the band axis for the same reason:
    // the patchiness that keeps the bright parts from reading as an airbrush
    float mott = smoothstep(0.46, 0.80, fbm(vec2(lon * 4.6 + lat * 2.2, lat * 14.0) + 31.0))
               * smoothstep(0.28, 0.05, abs(lat));
    band *= 1.0 - 0.50 * mott;
  }

  // the bulge as light, not only as width: a broad band-shaped swelling for the
  // glow pass to add in the core color. Rift-cut here so it cannot fill the
  // dark lane back in
  glowOut = bulge * bulge * exp(-lat * lat * 7.0) * (1.0 - 0.75 * riftOut) * amt;

  return max(band, 0.0) * amt;
}
#endif


/**
 * One meteor from one independent stream. See meteorStreak for the rate maths.
 */
vec3 meteorOne(vec3 rd, float t, float rate, float hasRadiant, vec2 radiant, float seed) {
  const float CELL = 1.2;                       // seconds per slot
  // Fraction of the slot the head takes to cross its nominal span. It does not
  // stop there: BURN_IN..BURN_OUT is when it goes out, and it keeps travelling
  // the whole time. Halting it and then dimming — which is what this did at
  // first — reads exactly as "it stopped", because it did.
  const float FLIGHT = 0.22;
  const float BURN_IN = 0.72;                   // in units of the nominal flight
  const float BURN_OUT = 1.20;
  float slot = floor(t / CELL) + seed;
  float p = hash11(slot * 1.37);
  if (p > clamp(rate / 3600.0 * CELL, 0.0, 0.92)) return vec3(0.0);
  // one in sixteen is a fireball: far brighter, wider, slower to burn out,
  // and it leaves a train that lingers
  float fb = step(0.94, hash11(slot * 23.7));

  float ph = fract(t / CELL);
  float travel = ph / FLIGHT;                   // 1.0 at the nominal end, keeps rising
  if (travel > BURN_OUT) return vec3(0.0);

  float a = hash11(slot * 3.11) * 6.2831;
  float e = 0.12 + hash11(slot * 5.77) * 1.15;
  vec3 origin = dirFromAngles(e, a);
  vec3 dir;
  if (hasRadiant > 0.5) {
    vec3 rad = dirFromAngles(radiant.x, radiant.y);
    vec3 away = normalize(origin - rad * dot(origin, rad));
    origin = normalize(rad + away * (0.10 + hash11(slot * 7.3) * 0.35));
    // re-derive the tangent AT the moved origin. Reusing away would leave dir
    // non-orthogonal to origin, and the perp term below — which subtracts both
    // components — would then never reach zero, hiding the streak completely
    dir = normalize(origin - rad);
    dir = normalize(dir - origin * dot(dir, origin));
  } else {
    vec3 up = abs(origin.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 rt = normalize(cross(up, origin));
    vec3 uu = cross(origin, rt);
    float th = hash11(slot * 9.13) * 6.2831;
    dir = normalize(rt * cos(th) + uu * sin(th));
  }

  float along = dot(rd, dir);
  float front = dot(rd, origin);
  if (front < 0.45) return vec3(0.0);
  float perp = length(rd - dir * along - origin * front);

  // how far it crosses, in radians. 0.58..1.06 is 33 to 61 degrees
  float span = 0.58 + hash11(slot * 11.7) * 0.48;
  float head = travel * span;                   // never clamped — it never halts
  float back = head - along;
  if (back < 0.0) return vec3(0.0);

  // the trail marks where the head has already been, so it grows out of nothing
  // rather than existing at full length on the first frame
  float maxTrail = span * 0.88;
  float trailLen = min(maxTrail, head);
  if (back > trailLen) return vec3(0.0);
  float u = back / max(trailLen, 1e-4);

  // near-constant width, about a pixel: any taper draws a wedge, and a wedge
  // reads as a comet. Brightness carries the shape instead
  float width = mix(0.0019, 0.0016, clamp(u, 0.0, 1.0)) * (1.0 + 1.6 * fb);
  float core = exp(-(perp * perp) / (width * width));

  float u01 = clamp(u, 0.0, 1.0);
  float prof = smoothstep(0.0, 0.07, u01) * (1.0 - smoothstep(0.30, 1.0, u01));
  // decay on age, not position, so the tail is left behind rather than towed
  prof *= exp(-(back / max(span, 1e-4) * FLIGHT) * 3.2);

  // It burns out over a long, smooth ramp while still moving, so there is never a
  // frame where it is stationary and visible. Squared so the last of it goes
  // gently rather than stepping off.
  float burn = 1.0 - smoothstep(BURN_IN, BURN_OUT + 0.6 * fb, travel);
  burn *= burn;
  float life = smoothstep(0.0, 0.035, ph) * burn;
  // the fireball's train: its wake, decaying slower than the trail does
  prof = mix(prof, max(prof, exp(-(back / max(span, 1e-4) * FLIGHT) * 1.2) * 0.35), fb);

  float hue = hash11(slot * 17.3);
  vec3 trailCol = hue < 0.38 ? vec3(0.62, 1.00, 0.70)
                : hue < 0.72 ? vec3(1.00, 0.88, 0.55)
                             : vec3(0.86, 0.92, 1.00);
  vec3 col = mix(trailCol, vec3(1.0), (1.0 - smoothstep(0.0, 0.30, u01)) * 0.7);

  return col * core * prof * life * (0.55 + 0.45 * hash11(slot * 13.9)) * (1.0 + 5.0 * fb);
}

/**
 * Meteors — the same event machinery as lightning: chop the clock into slots,
 * hash each one, and fire if it clears the threshold.
 *
 * Drawn in ray space, so a meteor stays where it is in the sky while the view
 * swings rather than being glued to the frame.
 *
 * zhr is a real ZHR, and a ZHR is defined for an observer watching the *whole
 * sky*. A 49-degree frame covers under a tenth of it, so an honest ZHR 100 puts
 * roughly one meteor in shot every few minutes — correct, and useless as a
 * control. What was actually wrong was the ceiling: one meteor per slot capped
 * the whole-sky rate no matter how high the number went. Several independent
 * streams run in parallel now, each carrying its share, so the rate means
 * something across the range and more than one can be in the air at once (which
 * is what shower photographs show anyway).
 */
vec3 meteorStreak(vec3 rd, float t, float zhr, float hasRadiant, vec2 radiant) {
  if (zhr < 0.01) return vec3(0.0);
  const int STREAMS = 4;
  vec3 total = vec3(0.0);
  for (int k = 0; k < STREAMS; k++) {
    float fk = float(k);
    // offset each stream's clock and its hash, or all four fire together
    total += meteorOne(rd, t + fk * 0.31, zhr / float(STREAMS), hasRadiant, radiant, fk * 131.7);
  }
  return total;
}




#ifdef FEAT_AURORA
// ── Aurora ──
// Curtains of light standing in the upper air toward the north, folding along
// wavy lines that run east to west and shimmering in vertical rays. A curtain
// is a vertical sheet between two altitudes, so a ray crosses it along some
// length of the sheet — which is what makes the folds: seen edge-on the sheet
// is a bright rib, seen face-on a faint veil. Marched in a few steps of
// altitude; each step projects the ray onto that altitude's plane, the way the
// cloud planes do, and asks how close it lands to the curtain's line. The
// curtains come overhead as the activity rises.
//
// Linear light; the caller gates it on night and cloud and scales it.
vec3 aurora(vec3 rd, float amt) {
  if (amt < 0.001 || rd.y < 0.02) return vec3(0.0);
  const int STEPS = 12;
  const float A_LO = 1.0;     // the lower edge, ~100 km up: the bright green rim
  const float A_HI = 2.8;     // the top, where the red has faded
  float stand = mix(3.2, 0.3, amt);
  float t = u_time;
  // the march is coarse, and a coarse march through a thin sheet draws the
  // sheet once per step, as a stack of bands. Starting each pixel's march at
  // its own fraction of a step turns the stack into grain, which the eye
  // reads as the curtain's own shimmer; the sheet also thickens with height
  // (the top of a curtain is a diffuse glow, not a rib), so the upper steps
  // overlap into one. The fraction is interleaved gradient noise rather than
  // a hash — evenly spread over any few neighbouring pixels, so the grain
  // stays fine instead of clumping — stepped along the golden ratio each
  // frame so it never settles into a pattern
  float jitter = fract(52.9829189 * fract(0.06711056 * gl_FragCoord.x + 0.00583715 * gl_FragCoord.y)
                       + floor(t * 30.0) * 0.618034);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    float k = (float(i) + jitter) / float(STEPS);
    float a = mix(A_LO, A_HI, k);
    vec2 p = rd.xz / rd.y * a;          // where the ray crosses this altitude
    // the main curtain's line across the sky: a slow, drifting wander
    float wander = (fbm2(vec2(p.x * 0.22 + t * 0.012, 3.1)) - 0.5) * 2.2
                 + (fbm2(vec2(p.x * 0.9 - t * 0.02, 7.7)) - 0.5) * 0.5;
    float d = p.y - (stand + wander);
    // the sheet's thickness varies along its length — folds bunch and
    // spread — and grows with height
    float w = (0.10 + 0.16 * fbm2(vec2(p.x * 0.5 + 11.0, t * 0.01))) * (1.0 + 2.2 * k);
    float band = exp(-d * d / (w * w));
    // a second, fainter curtain further north
    float d2 = p.y - (stand + 1.4 + (fbm2(vec2(p.x * 0.3 - t * 0.009, 19.0)) - 0.5) * 2.0);
    float w2 = 0.25 * (1.0 + 2.2 * k);
    band += 0.5 * exp(-d2 * d2 / (w2 * w2));
    // rays: vertical striations along the curtain, shimmering, softer up top
    float ray = vnoise(vec2(p.x * 7.0 + t * 0.35, 1.3)) * 0.6
              + vnoise(vec2(p.x * 19.0 - t * 0.6, 5.1)) * 0.4;
    ray = mix(ray * ray * 1.6 + 0.15, 0.75, k * 0.7);
    // bright at the lower edge, thinning upward
    float prof = exp(-k * 2.2);
    // green at the foot, red up top; at high activity a purple fringe below the green
    vec3 col = mix(vec3(0.20, 1.00, 0.45), vec3(0.95, 0.25, 0.40), smoothstep(0.25, 1.0, k));
    col = mix(col, vec3(0.70, 0.35, 1.00), smoothstep(0.2, 0.0, k) * amt * 0.6);
    sum += col * band * ray * prof;
  }
  // the path through the slab lengthens as the ray flattens toward the
  // horizon. Brightness rises faster than the amount: a quiet night's arc is
  // faint, a storm's curtains are not
  return sum * (1.0 / float(STEPS)) * amt * (0.35 + 0.65 * amt)
       * min(1.0 / max(rd.y, 0.15), 3.0) * 0.35;
}
#endif
`;

export const CELESTIAL_LIGHT = `
  // ── Stars (night, low cloud. Determined by direction, so they stay pinned to the celestial sphere as the view swings) ──
  // Every term in here is scaled by this product — the star field, all three
  // grids and the Milky Way — so where it is zero (all day, and under heavy
  // cloud or gloom at night) the block adds exactly nothing and is skipped.
  // It is uniform across the frame, so the branch never diverges.
  if (starF * clamp(1.0 - u_cover * 1.4, 0.0, 1.0) * (1.0 - gloom) > 0.0 && skyLight) {
    // fold the view direction onto a cubemap-like 2D grid.
    // pulling from a 3D grid leaves most lattice points off the sphere the
    // view ray actually passes through, so almost no stars show up
    vec2 sg = starGrid(rd) * 62.0;
    vec2 cell = floor(sg);
    float sr = hash12(cell);
    // Nearly the full cell. At the old +/-0.25 every star sat in the middle of its
    // own cell, which reads as a lattice the moment enough of them are visible —
    // and the magnitude model made a lot more of them visible.
    vec2 off = (vec2(hash12(cell + 7.7), hash12(cell + 3.3)) - 0.5) * 0.84;
    float d = length(fract(sg) - 0.5 - off);

    float darkness = (9.0 - u_sky.x) / 8.0;
    // The Milky Way is a star cloud, not luminous fog: it reaches deeper into the
    // field where the band runs, and most of its brightness arrives as resolved
    // stars. The diffuse term below is only the unresolved remainder.
    // how far below the suburban default this site sits: gates every
    // dark-sky-only term, so Bortle 6 and up stay exactly the sky this has
    // always drawn
    float deep = clamp((6.0 - u_sky.x) / 5.0, 0.0, 1.0);
    float mwBulge; float mwRift; float mwGlow; float mwBase;
#ifdef FEAT_DARKSKY
    float mwHere = milkyWayBand(rd, u_sky.y, mwBulge, mwRift, mwGlow, mwBase);
#else
    float mwHere = 0.0;
    mwBulge = 0.0; mwRift = 0.0; mwGlow = 0.0; mwBase = 0.0;
#endif

    // Intrinsic brightness, power-law distributed: a handful of bright stars, a
    // great many faint ones. This is what carries the variation — deriving
    // brightness from distance above the visibility limit instead (as this did at
    // first) puts most of the visible population against the clamp at maximum
    // size, and every star ends up the same.
    float mag0 = pow(sr, 8.0);

    // The limit decides *whether* a star shows, not how bright it is. It falls as
    // the sky darkens, so dragging light pollution reveals fainter stars rather
    // than switching populations on and off.
    float cutoff = mix(0.002, 0.93, clamp((u_sky.x - 1.0) / 8.0, 0.0, 1.0));
    // The band is a star cloud first and a glow second, so it has to reach much
    // deeper into the field than it did — at 0.55 the density inside the band was
    // barely distinguishable from the sky beside it and the whole thing read as a
    // smooth smear. Squared so the dense core pulls far harder than the wings.
    // (floored: the bulge can push the band past 1, and a negative cutoff would
    // invert the renormalisation below)
    cutoff *= max(1.0 - 0.93 * mwHere * (0.45 + 0.55 * mwHere), 0.02);
    // dust extinction raises the limiting magnitude: inside the Rift the faint
    // stars vanish outright, not just dim — that is what makes it read as a
    // thing standing in front of the field
    cutoff = min(cutoff * (1.0 + 2.5 * mwRift), 0.93);
    float shows = smoothstep(cutoff * 0.75, cutoff * 1.9 + 0.004, mag0);

    // renormalised across the surviving population so the full range of sizes is
    // present at every Bortle. cutoff tops out at 0.93, so this cannot blow up
    float m = clamp((mag0 - cutoff) / max(1.0 - cutoff, 0.07), 0.0, 1.0);
    float radius = mix(0.030, 0.20, m * m);
    float amp = mix(0.05, 1.0, m * m * m);          // cubed: the bright ones carry
    float star = smoothstep(radius, 0.0, d) * amp * shows * (0.55 + 0.45 * darkness);
    // The band's extra depth cannot come through the cutoff at a dark site —
    // it is already saturated by Bortle 1 — so it arrives as amplitude, and
    // the Rift takes it back away: the dust is in front of these stars.
    star *= (1.0 + 1.0 * mwBase) * (1.0 - 0.70 * mwRift);
    float twinkle = 0.8 + 0.2 * sin(u_time * (1.0 + fract(sr * 13.0) * 2.0) + sr * 40.0);
    vec3 tint = L(mix(vec3(0.8, 0.88, 1.0), vec3(1.0, 0.93, 0.85), fract(sr * 71.0)));
    // at a dark site the top of the population splits into its two real color
    // classes — hot blue-white and cool amber — instead of a uniform grey
    tint = mix(tint, L(mix(vec3(0.60, 0.76, 1.00), vec3(1.00, 0.78, 0.55),
                           step(0.5, fract(sr * 71.0)))),
               deep * smoothstep(0.70, 0.92, m) * 0.85);
    // atmospheric extinction: near the skyline stars redden and dim rather
    // than switching off (the suburban horizon keeps its old hard fade)
    tint *= mix(vec3(1.0), vec3(0.95, 0.72, 0.52), deep * smoothstep(0.30, 0.02, h));
    // stars reach the skyline at a dark site; under light pollution the
    // horizon dome still swallows the lowest ones (0.16 is the old suburban
    // behavior, kept exactly)
    // the lower edge dips below the horizon at a dark site, so the grain meets
    // the skyline instead of stopping on a visible line just above it
    float horizonGate = smoothstep(mix(0.02, -0.02, deep), mix(0.16, 0.05, deep), h);
    float vis = star * twinkle * starF
              * horizonGate
              * clamp(1.0 - u_cover * 1.4, 0.0, 1.0) * (1.0 - gloom);
    sky += tint * vis * STAR_LUM;
    // a star's blue or amber is genuinely outside sRGB — the strongest claim here
    wide = max(wide, vis * 0.9);

    // the Milky Way shares the star field's occlusion exactly — same night, same
    // cloud, same gloom — so it is gated here rather than duplicating all of it
    float mwGate = starF * horizonGate
                 * clamp(1.0 - u_cover * 1.4, 0.0, 1.0) * (1.0 - gloom);
    float mw = mwHere * mwGate;

    // ── Second, finer star layer: the unresolved-into-resolved crowd ──
    // One star per cell tops out the density the main grid can reach, and a real
    // dark-sky band is grain, not a ceiling. A denser grid of small faint stars
    // fills in underneath: thickest inside the band, spreading over the whole
    // sky as the site darkens. Scaled by deep so it is *exactly* zero at Bortle
    // 6 and up — the default sky never pays for it or shows it — and fades in
    // continuously below.
#ifdef FEAT_DARKSKY
    if (deep > 0.0) {
      vec2 sg2 = starGrid(rd) * 158.0;
      vec2 cell2 = floor(sg2);
      float sr2 = hash12(cell2 + 19.19);
      vec2 off2 = (vec2(hash12(cell2 + 5.1), hash12(cell2 + 9.7)) - 0.5) * 0.88;
      float d2 = length(fract(sg2) - 0.5 - off2);
      float mag2 = pow(sr2, 6.0);
      // how far down the population this site+direction reaches: the band shows
      // most of it, the dark sky beside it a decent fraction
      // in-band reach tops out near half the cells: any denser and the grains
      // sit inside each other's contrast radius and fuse into a plateau
      // the band term starts a little above the profile's skirt, so the deep
      // wings do not smear the band's density gain over the whole sky
      float reach = deep * (0.16 + 0.46 * clamp(mwBase * 1.2 - 0.10, 0.0, 1.0))
                  * (1.0 - 0.60 * mwRift);
      float c2 = pow(1.0 - 0.88 * reach, 6.0);
      float shows2 = smoothstep(c2 * 0.6, c2 * 1.9 + 0.003, mag2);
      float m2 = clamp((mag2 - c2) / max(1.0 - c2, 0.2), 0.0, 1.0);
      // small and dim on purpose: these read as texture between the resolved
      // stars, not as a second population of discs
      // radius floor: cells are ~6px, so anything under ~0.12 cell radius
      // starts skipping pixel centers and the population thins out unseen
      float radius2 = mix(0.15, 0.26, m2);
      // brightened inside the band — the cutoff has no depth left to give at a
      // dark site, so the density contrast is carried by amplitude — and cut
      // by the Rift, which stands in front of these stars too. The boost is
      // moderate on purpose: pushed harder, the grains merge into a texture
      // and stop reading as stars at all
      float amp2 = mix(0.06, 0.42, m2 * m2) * deep
                 * (1.0 + 1.6 * clamp(mwBase - 0.08, 0.0, 1.2)) * (1.0 - 0.75 * mwRift);
      float star2 = smoothstep(radius2, 0.0, d2) * amp2 * shows2;
      vec3 tint2 = L(mix(vec3(0.84, 0.89, 1.0), vec3(1.0, 0.93, 0.87), fract(sr2 * 53.0)));
      sky += tint2 * star2 * mwGate * STAR_LUM;
      wide = max(wide, star2 * mwGate * 0.5);

      // Third grid, band-only: the near-continuous sand of the star clouds.
      // One dim, half-resolved star per finer cell; the sky outside the band
      // never evaluates it, and the default sky never reaches here at all
      float band3 = deep * clamp(mwBase * 1.1 - 0.12, 0.0, 1.0) * (1.0 - 0.85 * mwRift);
      if (band3 > 0.0) {
        vec2 sg3 = starGrid(rd) * 258.0;
        vec2 cell3 = floor(sg3);
        float sr3 = hash12(cell3 + 41.7);
        vec2 off3 = (vec2(hash12(cell3 + 13.1), hash12(cell3 + 27.9)) - 0.5) * 0.86;
        float d3 = length(fract(sg3) - 0.5 - off3);
        float mag3 = pow(sr3, 4.0);
        // visible fraction is 0.30*band3 exactly (the pow4 cancels against the
        // mag3 distribution): a third of the cells lit keeps the grains
        // separable — at 90% they fuse into a plateau and stop reading as stars
        float c3 = pow(1.0 - 0.40 * min(band3, 1.0), 4.0);
        float shows3 = smoothstep(c3 * 0.6, c3 * 1.9 + 0.003, mag3);
        float m3 = clamp((mag3 - c3) / max(1.0 - c3, 0.25), 0.0, 1.0);
        // radius floor matters: these cells are ~3.6px, so a disc under ~0.2
        // cell radius falls between pixel centers and never draws at all
        // deliberately just under the eye's "one star" threshold: this layer is
        // the sand between the countable stars, not a third countable class
        float star3 = smoothstep(mix(0.22, 0.36, m3), 0.0, d3)
                    * mix(0.10, 0.25, m3 * m3) * band3 * shows3
                    * (1.0 - 0.78 * mwRift);
        vec3 tint3 = L(mix(vec3(0.86, 0.90, 1.0), vec3(1.0, 0.94, 0.88), fract(sr3 * 37.0)));
        sky += tint3 * star3 * mwGate * STAR_LUM;
        wide = max(wide, star3 * mwGate * 0.4);
      }
    }
#endif

#ifdef FEAT_DARKSKY
    if (mw > 0.0001) {
      // Colour follows the band's own structure: lavender through the body of
      // the band, pink-magenta where the bulge swells (reddened by its own
      // dust), blue out along the thin reaches — the hue map of a long-exposure
      // photograph, carried well below photographic saturation. Light pollution
      // then does what it does to everything — washes the colour out and pulls
      // it toward the sky glow — so the same slider that thins the stars also
      // drains the band.
      vec3 core = vec3(1.00, 0.62, 0.80);        // the bulge, reddened by its own dust
      vec3 body = vec3(0.63, 0.54, 0.94);        // the band's lavender midriff
      vec3 edge = vec3(0.38, 0.52, 1.00);        // hot young stars out along the arms
      float dens = clamp(mwHere / max(u_sky.y, 1e-4), 0.0, 1.0);
      vec3 mwCol = mix(edge, body, smoothstep(0.03, 0.40, dens));
      mwCol = mix(mwCol, core, mwBulge * smoothstep(0.20, 0.75, dens));
      float wash = clamp((u_sky.x - 2.0) / 5.0, 0.0, 1.0);
      mwCol = mix(mwCol, vec3(0.74, 0.75, 0.70), wash * 0.8);
      // Only the unresolved remainder — the stars carry the rest. Kept low, and
      // weighted toward the dense parts, so it does not flatten into fog.
      sky += L(mwCol) * mw * (0.30 + 0.70 * dens) * 0.050;
      // the bulge carried as luminance too, so the swelling reads as light and
      // not only as width (rift-cut inside milkyWayBand)
      sky += L(mix(core, vec3(0.74, 0.75, 0.70), wash * 0.8)) * mwGlow * mwGate * 0.047;
      wide = max(wide, mw * 0.22);
    }
#endif

#ifdef FEAT_AURORA
    // ── Aurora ──
    // Light in the upper air, so it shares the stars' night and cloud — and
    // is drawn after them: the curtains hang in front of the star field
    if (u_aurora > 0.001) {
      vec3 au = aurora(rd, u_aurora) * mwGate * AURORA_LUM;
      sky += au;
      // its green and its red are both well outside sRGB
      wide = max(wide, min(max(max(au.r, au.g), au.b), 1.0) * 0.8);
    }
#endif
  }

  // ── Moon ──
  // Where the ephemeris puts it, lit by the sun from where the sun actually
  // is: the disc is drawn as a sphere, so the terminator's curve and which
  // limb is bright follow from the two positions — a thin crescent with its
  // horns away from the sun, a gibbous moon, a full one. Up by day as well,
  // where the lit face still shows against the blue and the dark face does
  // not. Every contribution below carries vis, so a zero vis is an exact no-op
  vec3 moonDir = dirFromAngles(u_moon.x, u_moon.y);
  float moonUp = smoothstep(-0.03, 0.03, moonDir.y);
  float moonVis = moonUp * clamp(1.0 - u_cover * 0.9 - gloom, 0.0, 1.0);
  // how much moonlight there is for the clouds and the night: a full moon
  // high up gives all of it, a crescent a sliver, a set moon none — with a
  // floor for the starlight and airglow a night keeps regardless. u_moon.z
  // already carries an eclipse (see bind), so a moon in the Earth's shadow
  // leaves the night nearly as dark as a new one
  float nightM = nightF * mix(0.3, 1.0, moonUp * u_moon.z);
  float moonAng = acos(clamp(dot(rd, moonDir), -1.0, 1.0));
  // for the clouds: how much of the moon's light a thin cloud this far from
  // it carries on forward — not cut by the cover, since the cloud is the
  // thing in front — and the corona it is colored with
  // Measured from the limb, not the centre: the disc is drawn some ten times
  // its real size, and a glow peaking at its centre put a hot spot inside a
  // moon behind a cloud, with the corona's rings inside the disc
#ifdef FEAT_MOONLIT
  float moonLimb = max(moonAng - 0.046, 0.0);
  g_moonFwd = moonUp * u_moon.z * nightF
            * (exp(-moonLimb / 0.03) * 1.6 + exp(-moonLimb / 0.13) * 0.65 + exp(-moonLimb / 0.40) * 0.12);
  g_corona = corona(moonLimb);
#endif
  // the sun's, likewise from its limb (the drawn disc's flat core reaches
  // about 0.035 rad out at the default size, u_sunLook.w as drawn) and not
  // cut by the cover. Within ten degrees or so; past fifteen there is
  // nothing a thin cloud makes of it
#ifdef FEAT_IRIDESCENCE
  float sunLimb = max(acos(clamp(dot(rd, sunDir), -1.0, 1.0)) - u_sunLook.w, 0.0);
  g_sunLimb = sunLimb;
  g_sunFwd = dayF * smoothstep(-0.02, 0.08, sunEl)
           * (exp(-sunLimb / 0.10) + exp(-sunLimb / 0.20) * 0.40)
           * smoothstep(0.30, 0.18, sunLimb);
  g_sunCorona = corona(sunLimb);
#endif
  if (moonVis > 0.0 && skyLight) {
    float ang = moonAng;
    float moon = smoothstep(0.048, 0.043, ang);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), moonDir) + vec3(1e-6, 0.0, 0.0));
    vec3 up = cross(moonDir, right);
    float vis = moonVis;

    // Moon-fixed frame: the ray projected onto the disc plane, in units of the
    // disc radius, x toward the right of the sky and y up. The face is drawn
    // in this frame, so it stays glued to the surface however the camera
    // swings (and turns with the moon's position the way the real face does
    // against the horizon).
    vec2 muv = vec2(dot(rd, right), dot(rd, up)) / 0.048;
    // the surface under this ray, the disc being the near face of a sphere:
    // its normal, the cosine of the sun's incidence on it and of our view of it
    float rr = min(dot(muv, muv), 1.0);
    float mu = sqrt(1.0 - rr);
    vec3 nrm = right * muv.x + up * muv.y - moonDir * mu;
    float mu0 = dot(nrm, sunDir);
    // Lunar regolith reflects by Lommel-Seeliger, not Lambert: 2·μ0/(μ0+μ),
    // which is flat across a full moon (no limb darkening — the full moon is a
    // flat disc, famously) and falls to nothing at the terminator with the
    // slow gradient a crescent shows. The surge near full is the opposition
    // effect, what makes a full moon so much brighter than two half moons
    // the shape is the phase's, not the light's: take the eclipse back out
    float phase = u_moon.z / (1.0 - 0.9 * u_moonEclipse);
    float ls = max(mu0, 0.0) * 2.0 / max(mu0 + mu, 1e-3);
    ls *= 1.0 + 0.5 * smoothstep(0.7, 1.0, phase);
    float lit = moon * ls;

    // ── the Earth's shadow ──
    // In an eclipse the umbra crosses the face as a circle near three times
    // the moon's width, its centre the point opposite the sun — which, seen
    // on the disc, lies the way the sun's direction leans off it, so the
    // shadow bites in from the limb the moon is moving toward (its east) and
    // its curved edge is the Earth's own outline. How far it reaches is
    // set by the coverage the ephemeris gives, not by the shader's
    // geometry: the drawn disc is ten times its real size and the sun here
    // is a coarser sun. Inside it, sunlight bent through every sunset on
    // the Earth's rim: dim, copper, darker toward the shadow's middle. Just
    // outside, the penumbra takes a little off
    float umbra = 0.0, deep = 0.0, penDim = 0.0;
    if (u_moonEclipse > 0.0) {
      vec2 toShadow = normalize(-vec2(dot(sunDir, right), dot(sunDir, up)) + vec2(1e-7, 0.0));
      const float UMBRA_R = 2.7;          // in moon radii, about
      // where the edge crosses the line to the shadow's centre, +1 at the
      // first touch to −1 at the last: the inverse of the two circles'
      // overlap, fitted to within half a percent of the disc. Pushed on past
      // the far limb as totality comes, so the soft edge leaves no lit rim
      float t = pow(max(1.0 - u_moonEclipse, 1e-6), 0.6667) - pow(max(u_moonEclipse, 1e-6), 0.6667);
      float edge = -0.0633 + 0.9666 * t + 0.0601 * t * t - 0.35 * smoothstep(0.96, 1.0, u_moonEclipse);
      float dist = length(muv - toShadow * (UMBRA_R + edge));
      umbra = smoothstep(UMBRA_R + 0.2, UMBRA_R - 0.2, dist);
      deep = clamp((UMBRA_R - dist) / 1.8, 0.0, 1.0);
      penDim = smoothstep(UMBRA_R + 1.8, UMBRA_R, dist) * smoothstep(0.0, 0.05, u_moonEclipse);
    }

    // ── the face ──
    // The near side's maria, where they are: the large dark basins as
    // ellipses with noise-torn edges, over a fine grain of highland. Read
    // only through the disc, so off it none of this runs
    float albedo = 1.0;
    if (moon > 0.0) {
      vec2 q = muv + (fbm4(muv * 2.6 + 3.0) - 0.5) * 0.18;   // torn edges
      float m = 0.0;
      #define MARE(cx, cy, rx, ry, k) { vec2 e = (q - vec2(cx, cy)) / vec2(rx, ry); m += k * smoothstep(1.25, 0.75, dot(e, e)); }
      MARE(-0.55,  0.12, 0.34, 0.44, 0.55)   // Oceanus Procellarum
      MARE(-0.24,  0.48, 0.30, 0.22, 0.62)   // Imbrium
      MARE( 0.22,  0.42, 0.18, 0.17, 0.62)   // Serenitatis
      MARE( 0.42,  0.12, 0.22, 0.20, 0.58)   // Tranquillitatis
      MARE( 0.62, -0.22, 0.14, 0.21, 0.52)   // Fecunditatis
      MARE( 0.45, -0.37, 0.11, 0.11, 0.50)   // Nectaris
      MARE(-0.30, -0.32, 0.21, 0.15, 0.52)   // Nubium
      MARE(-0.52, -0.44, 0.10, 0.10, 0.50)   // Humorum
      MARE( 0.76,  0.30, 0.10, 0.13, 0.62)   // Crisium
      MARE(-0.10,  0.78, 0.45, 0.07, 0.42)   // Frigoris
      #undef MARE
      m = min(m, 1.0);
      // the highlands: bright, cratered — a grain, and a few bright ray craters
      float grain = fbm4(muv * 9.0 + 17.0) - 0.5;
      float tycho = exp(-dot(muv - vec2(-0.16, -0.72), muv - vec2(-0.16, -0.72)) / 0.0025) * 0.35
                  + exp(-dot(muv - vec2(0.36, -0.08), muv - vec2(0.36, -0.08)) / 0.0012) * 0.2;
      albedo = mix(1.0, 0.52, m) * (1.0 + grain * 0.22) + tycho;
      // shadows lengthen toward the terminator and the relief comes out
      albedo *= 1.0 + (fbm(muv * 14.0 + 41.0) - 0.5) * 0.5 * smoothstep(0.5, 0.0, mu0);
    }

    // Earthshine. The shadowed disc is rock, not glass: it occludes the stars
    // behind it (a replace, not an add) and holds a faint blue-grey glow of
    // sunlight bounced off the Earth, far under the lit face, strongest when
    // the Earth is fullest from there — at a thin crescent. The occlusion
    // saturates early so a clear-night vis of 0.9 does not leak 10% of every
    // star through the rock, yet it still follows vis down under cloud so a
    // heavy overcast dims the disc away instead of punching a dark hole in
    // the cloud glow. By day the sky in front of it outshines it and the dark
    // face is not there at all.
    vec3 shine = L(vec3(0.62, 0.68, 0.78)) * albedo * 0.012 * (1.4 - phase) * MOON_LUM;
    // (none on the shadowed part: the Earth turns its night side to it)
    sky = mix(sky, shine * (1.0 - umbra), moon * smoothstep(0.0, 0.55, vis) * nightF);

    // The lit face. Held just over the tone curve's knee, not blown out: a
    // moon that saturates to paper white loses its seas and reads as a disc
    // of paper, which is exactly what it did. By day the daylit sky in front
    // takes the edge off it — a white about a cloud's
    float face = 0.42 * mix(0.55, 1.0, nightF);
    // the shadowed part in linear light, already dim: the outer umbra a
    // lighter orange, its middle a deep brick red. Lit from all round the
    // Earth's rim rather than from the sun's side, so not by ls. While part
    // of the face is still in sunlight the eye is held by it and the shadow
    // reads near black; only in totality does the copper come up
    vec3 copper = mix(vec3(0.70, 0.17, 0.04) * 1.3, vec3(0.50, 0.07, 0.02) * 0.6, deep)
                * 0.16 * mix(0.3, 1.0, smoothstep(0.9, 1.0, u_moonEclipse)) * moon;
    vec3 faceCol = L(vec3(1.0, 0.97, 0.90)) * lit * (1.0 - 0.4 * penDim);
    sky += mix(faceCol, copper, umbra) * albedo * vis * MOON_LUM * face;
    lit *= 1.0 - umbra * 0.9;

    // Bloom: a little scatter around the lit limb, warm like the light that
    // causes it, growing with the phase. Kept small — a wide halo is what a
    // camera sees, not an eye, and it swallowed the disc
    vec2 litDir = normalize(vec2(dot(sunDir, right), dot(sunDir, up)) + vec2(1e-5, 0.0));
    float sideW = 0.5 + 0.5 * dot(muv, litDir) / max(length(muv), 1e-3);
    sideW = 0.12 + 0.88 * sideW;
    float rim = exp(-max(ang - 0.045, 0.0) * 55.0) * (1.0 - moon) * (0.1 + 0.9 * u_moon.z)
              * (1.0 - 0.85 * u_moonEclipse);
    sky += L(vec3(1.0, 0.95, 0.87)) * rim * sideW * 0.10 * vis * nightF;
    // a whisper of scattered moonlight haze just past the limb, all around
    sky += L(vec3(0.45, 0.55, 0.75)) * exp(-max(ang - 0.045, 0.0) * 11.0)
         * (1.0 - moon) * 0.025 * vis * u_moon.z * nightF;
    wide = max(wide, max(lit * 0.5, rim * sideW * 0.10) * vis * 0.7);
  }

  // ── Meteors ──
  float meteorVis = starF * clamp(1.0 - u_cover * 1.2, 0.0, 1.0) * (1.0 - gloom);
  if (meteorVis > 0.0 && skyLight) {
    vec3 m = meteorStreak(rd, u_time, u_sky.z, u_sky.w, u_radiant);
    float mi = max(max(m.r, m.g), m.b);
    if (mi > 0.0001) {
      float vis = meteorVis;
      // burns hot enough to claim gamut like the other light sources
      sky += L(m) * vis * STAR_LUM * 0.85;
      wide = max(wide, mi * vis * 0.85);
    }
  }

  // ── Sun (an overexposed blowout. The core saturates flat, the edge falls off steeply) ──
  float sunVis = smoothstep(-0.06, 0.06, sunEl)
               * clamp(1.0 - u_cover * 0.75 - gloom * 0.95, 0.0, 1.0);
  float sunAng = acos(clamp(dot(rd, sunDir), -1.0, 1.0));
  if (sunVis > 0.0) {
    vec3 sunCol = L(mix(vec3(1.0, 0.98, 0.92), vec3(1.05, 0.6, 0.3), sunsetF));
    // gain the core and clamp → produces a flat, saturated white patch at the
    // center. Its falloff (900 by default) sets how wide it is drawn
    float core = clamp(exp(-sunAng * sunAng * u_sunLook.x) * 2.2, 0.0, 1.0);
    // At the horizon the disc itself is dimmed and reddened by the air it
    // comes through — an orange you can look at, not a white you cannot.
    // The blowout is kept for a sun with any height
    float low = smoothstep(0.14, -0.02, sunEl);
    vec3 disc = mix(vec3(SUN_LUM), L(vec3(1.0, 0.42, 0.16)) * SUN_LUM * 0.12, low);
    sky = mix(sky, disc, core * sunVis);
    // keep the surrounding bleed subtle (a scattering halo), as strong as the glare asks
    float halo = exp(-sunAng * 4.0) * u_sunLook.z;
    sky += sunCol * halo * 0.22 * sunVis * HALO_LUM;
    // no sunsetF gate: at midday sunCol is near-white and the widening is
    // self-cancelling, so this only bites once the halo has turned orange.
    // halo carries the same 0.22 as its bleed — see the invariant above
    wide = max(wide, max(core, halo * 0.22) * sunVis * 0.6);
  }

  // night city lights (a warm glow along the horizon — a Tokyo-like sky)
  // 0.4 at Bortle 6, which is what this has always drawn; nothing at Bortle 1
  sky += L(vec3(0.26, 0.16, 0.09)) * exp(-h * 8.0) * starF
       * (0.4 * (u_sky.x - 1.0) / 5.0) * (1.0 - gloom * 0.6);

  // airglow: at a truly dark site the horizon carries a faint green-grey rim of
  // atmospheric chemiluminescence instead of city light. A thin rim — a fat
  // scale height reads as haze and swallows the lowest stars. Shares the second
  // star layer's gate, so it is exactly absent at Bortle 6 and up.
  float agDeep = clamp((6.0 - u_sky.x) / 5.0, 0.0, 1.0);
#ifdef FEAT_DARKSKY
  if (agDeep * starF > 0.0 && skyLight) {
    // rippled around the compass — real airglow hangs in uneven waves, and a
    // uniform rim reads as a printed strip. Seeded off the horizontal ray
    // components, so it is seamless in azimuth and pinned as the view swings
    float agN = fbm2(vec2(rd.x, rd.z) * 2.5 + 31.0);
    sky += L(vec3(0.30, 0.52, 0.38)) * exp(-h * (9.0 + 7.0 * agN)) * starF
         * (0.07 * (0.55 + 0.90 * agN) * agDeep)
         * clamp(1.0 - u_cover * 1.2, 0.0, 1.0) * (1.0 - gloom);

    // ── Zodiacal light ──
    // Sunlight off the dust that lies in the plane of the planets: at a dark
    // site, once twilight has gone, a faint cone leans up from where the sun
    // went down (and, before dawn, from where it will rise), along the
    // ecliptic. The ecliptic is taken as the sun's own path across the sky —
    // its daily arc about the pole — which is what sets the cone's lean.
    // Gone again once the sun is far enough down that the dust near it has set
    float zl = smoothstep(-0.16, -0.28, sunEl) * smoothstep(-0.60, -0.40, sunEl);
    if (zl > 0.0) {
      const vec3 POLE = vec3(0.0, 0.695, 0.719);     // a mid-northern latitude's celestial pole
      vec3 along = normalize(cross(sunDir, POLE) + vec3(1e-6));
      if (along.y < 0.0) along = -along;              // the branch that rises
      vec3 off = normalize(cross(sunDir, along));
      float u = atan(dot(rd, along), dot(rd, sunDir));   // up the ecliptic from the sun
      float v = dot(rd, off);                            // off the plane
      float halfW = 0.40 * (1.0 - clamp(u, 0.0, 1.4) / 1.8);
      float cone = exp(-max(u, 0.0) * 1.4) * exp(-v * v / (halfW * halfW)) * smoothstep(0.0, 0.15, u);
      sky += L(vec3(0.72, 0.75, 0.86)) * cone * 0.075 * zl * agDeep * starF
           * smoothstep(0.0, 0.03, h) * clamp(1.0 - u_cover * 1.2, 0.0, 1.0) * (1.0 - gloom);
    }
  }
#endif
`;
