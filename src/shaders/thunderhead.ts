// GLSL for sky.ts. The order of the interpolations there defines the shader.
import { NOISE_SIZE } from '../noise.js';
import { PROFILE_ROW, PROFILE_SAMPLES, SKIRT_TURRETS, TOWER_TURRETS, TURRET_ROWS, TURRET_SLOTS } from '../storm.js';

export const THUNDERHEAD_FUNCTIONS = `
// Everything from here to the anvil's plate is the cumulonimbus's alone, and
// compiled only into the variants that draw one (FEAT_CB) — save the storm's
// scale and clock, which the rain shafts read as well
#ifdef FEAT_CB
// A cluster of round lobes read as a pack of bubbles as well as a sum (the
// mammatus's pouches; the tower's lobes are lobes of their own, lobeCell).
// blobs() adds its spheres up, which is what a silhouette wants: the edge of a
// sum is a chain of arcs. But a sum has no front or back, and shading it gives
// smoke, not cauliflower. Read the same spheres as a pack instead — at each
// point the dome standing tallest is the one on top — and every lobe gets a
// normal of its own, meeting its neighbors in a crease.
//   x   the same sum blobs() returns, so the silhouette is unchanged
//   yz  the sideways part of the top dome's unit normal
//   w   the top dome's height
vec4 blobPack(vec2 p, float radius) {
  vec2 ip = floor(p), fp = fract(p);
  float sum = 0.0;
  vec3 top = vec3(0.0);
  float wsum = 1e-6;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = vec2(hash12(ip + g), hash12(ip + g + 31.7));
      float r = radius * (0.60 + 0.70 * hash12(ip + g + 7.3));
      vec2 d = g + o - fp;
      float q = max(1.0 - dot(d, d) / (r * r), 0.0);
      sum += q * q;
      // not a hard max: weighting each dome by the square of its height
      // lets the tallest win while rounding the crease where two meet. A
      // hard max (or a steep power) cuts the pack into a polygonal net, and
      // the fine octave reads as hammered metal or reptile skin
      float h = r * sqrt(q);
      float wt = h * h;
      top += vec3(-d / r, h) * wt;
      wsum += wt;
    }
  }
  return vec4(sum, top / wsum);
}

// The tower's lobes are not spheres. Read off a sum of perfect circles, every
// lobe was shaded as one: its outline a clean arc, and its rim drawn as a
// line — a sphere's term q² climbs straight out of nothing at its rim, so the
// face's tilt changed its rate there in a step, and the pack's normal
// (blobDome's) swung from flat to its full outward lean over the last few
// hundredths of the radius, a pixel or two. Up close, and wherever a big lobe
// overhung the one behind, the eye saw balls pressed into one another: a
// clean circular seam, stair-stepped on the pixels, a dark crescent along it
// where the rim leaned away from the sun, a smooth dome inside. A real lobe is
// a cauliflower's floret: its rim swells into smaller bulges and tucks in
// between them, no two alike, and its light dies away over its margin with no
// edge anywhere.
//
// So each lobe's outline is pushed in and out round its middle — two, three
// and five swellings at once (the second, third and fifth harmonics of the
// bearing, each turned by a phase of its own, together at most a quarter of
// the radius), so no two lobes are alike and none is round. The swellings
// are the rim's: faded in from nothing at the middle, where a bearing has no
// meaning — swelling there too, a lobe's crown came to a point the light
// picked out as a pinwheel. The face's slope, which is all the shading reads,
// is taken off q³ rather than q², and leaves the rim with neither a value nor
// a turn of the face to show: it dies away into the margin, and the lobe is
// modelled by the light alone.
//
// The lobes stand where the spheres stood: the tower's outline was shaped
// round them over many rounds, and laid out afresh the same envelope came
// up with new peaks. Their swellings must keep inside the 3×3 cells read —
// a lobe reaching past a whole cell from its middle is cut off along the
// cell two away — so no lobe is drawn wider than 0.795 (its widest bulge
// then reaches 0.99). The few largest are drawn that much smaller: left
// round instead, they were the very discs this is rid of, and big ones
// most of all. The sum is brought back to the mean and spread the spheres'
// had (lobeNorm, measured over the plane at the sizes the tower reads),
// so every threshold that reads it keeps its meaning.
//   x   q, how far inside the lobe (0 outside)
//   yz  q's gradient in p, uphill toward the middle
//   w   the lobe's radius along this bearing
vec4 lobeCell(vec2 c, vec2 g, vec2 fp, float radius, out vec2 d) {
  vec3 h = vec3(hash12(c), hash12(c + 31.7), hash12(c + 7.3));
  d = g + h.xy - fp;
  float r = min(radius * (0.60 + 0.70 * h.z), 0.795);
  float r2 = r * r;
  float dd = dot(d, d);
  // (the swellings reach out to 1.283 of the radius at most — the three
  // harmonics' weights against phases of at most a half each way — so the
  // lobe is let go only past that. Let go at 1.245, as it was, the widest
  // swellings were cut off along a circle: a step in the sum, which the
  // shading drew as a hard, stair-stepped arc across the face)
  if (dd >= r2 * 1.65) return vec4(0.0);
  // (the swellings' phases, stirred out of the three hashes the lobe has)
  vec3 a = fract(h * vec3(41.31, 27.17, 33.71) + h.zxy * 13.7) - 0.5;
  float ir = inversesqrt(dd + 1e-12);
  float rho = dd * ir;
  vec2 u = d * ir;
  // (cos kθ, sin kθ) for k = 2, 3, 5, by complex products of the bearing
  vec2 e2 = vec2(u.x * u.x - u.y * u.y, 2.0 * u.x * u.y);
  vec2 e3 = vec2(e2.x * u.x - e2.y * u.y, e2.x * u.y + e2.y * u.x);
  vec2 e5 = vec2(e3.x * e2.x - e3.y * e2.y, e3.x * e2.y + e3.y * e2.x);
  float b = 0.12 * dot(e2, a.xy) + 0.18 * dot(e3, a.yz) + 0.10 * dot(e5, a.zx);
  // and how it turns along the bearing, for the slope
  float db = 0.24 * dot(vec2(-e2.y, e2.x), a.xy) + 0.54 * dot(vec2(-e3.y, e3.x), a.yz)
           + 0.50 * dot(vec2(-e5.y, e5.x), a.zx);
  float k2 = 0.16 * r2;
  float iK = 1.0 / (dd + k2);
  float sF = dd * iK;
  float R = r * (1.0 + b * sF);
  float iR = 1.0 / R;
  float iR2 = iR * iR;
  float q = 1.0 - dd * iR2;
  if (q <= 0.0) return vec4(0.0);
  // q's gradient: the radius's turn along the bearing and its growth out
  // from the middle each lean the slope off the straight line to it
  float dRa = r * db * sF;
  float dRr = r * b * 2.0 * rho * k2 * iK * iK;
  vec2 gq = 2.0 * iR2 * (u * (rho - dd * dRr * iR) - vec2(-u.y, u.x) * (rho * dRa * iR));
  return vec4(q, gq, R);
}
// The sum's gain and offset (x, y) at a scale of this radius, and its
// slope's gain (z), which brings the slopes back to the spheres' spread so
// the faces lean as far as they did
vec3 lobeNorm(float radius) {
  float x = radius - 0.72;
  float k = 0.7086 + 0.4381 * radius;
  return vec3(k, 0.0206 + x * (0.40 + 1.78 * x), k * 3.20 / radius);
}
// The sum of a scale's lobes, as blobs() is of its spheres (what the outline
// is cut from, and what the shadows and the cut against floating pieces read)
float lobesS(vec2 p, float radius) {
  vec2 ip = floor(p), fp = fract(p);
  float sum = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 d;
      float q = lobeCell(ip + g, g, fp, radius, d).x;
      sum += q * q;
    }
  }
  vec3 nm = lobeNorm(radius);
  return sum * nm.x + nm.y;
}
// ── The lobes as a pack ──
// Read as a sum, the lobes are a smooth surface: it swells over each lobe
// and dips into a soft valley where two meet, and its slope turns the face
// toward or away from the sun. Shaded that way the tower was putty — a few
// big, smooth lumps under airbrushed gradients, the lobes' boundaries
// showing only as the soft valleys between them, nothing at all smaller
// than the finest octave a pixel or two across, and that octave far from a
// pixel across once the tower stood large on the screen. A cumulus head is
// not that. It is a cauliflower: florets on florets, each crowding the
// next, and where one meets the one beside it there is no valley but a
// fold, its light changing all at once — the bright top of a floret laid
// against the shaded underside of the one above it, a crisp line drawn by
// the light alone, at every scale down to what the eye can separate.
//
// So the same lobes are read as a pack as well: at each point the lobe in
// front wins, and lends the face its own normal (a sphere's, -d/R, flattened
// a little — a floret is a bulge, not a ball), so where one lobe gives way
// to the next the face turns over at once. Which lobe is in front is a
// score: how far inside it the point is (R·q, which climbs out of its rim
// at a finite slope, so the change-over between two lobes has a width that
// can be set), raised on a lobe's upper half and lowered on its lower one
// (PACK_TILT). A cauliflower's flank leans back as it climbs, so the lower
// floret stands in front of the one above it and its rounded top cuts
// across that one's shaded underside: the folds come out as arcs bowed
// upward, scallop over scallop, not as the straight creases between equal
// circles that read as a tortoise shell. And the change-over is a softmax
// whose width kc is a pixel or so on the screen, passed in by the caller in
// p's own units: the fold is as crisp as the screen can draw it, and
// antialiased — never a step that falls between two pixels.
//
// Where no lobe stands — a gap between them, or past a lobe's rim — the
// floor of the pack wins: the cloud deeper in, seen through the gap, facing
// the eye. How deep the point lies in the pack (z: 1 in a gap, falling from
// a lobe's rim to nothing at its middle as (1 − q)²) is how much of it is a
// recess, which sees less of the sky and less of the sun. Only gently
// inside a lobe: darkened hard round every rim, the lobes came out as balls
// each ringed in grey.
//   x   (lobePack's return) the sum lobesS reads, for the silhouette
//   pack.xy  the sideways part of the front lobe's normal, in p's axes
//   pack.z   how deep in the pack: 1 in a gap, 0 at a lobe's middle
//   pack.w   how high the front lobe stands there, as a sphere's height
//            (0 in a gap), where its shadow ray starts (lobeShadow)
// up is the screen's up in p's axes (the tower's dirc), for the tilt
const float PACK_TILT = 0.55;
const float PACK_FLAT = 0.82;
// one lobe into the softmax, kept relative to the best score so far. Its
// weight is also eased in from nothing over its first three folds' worth
// of score: at its rim a lobe's score meets the floor's, and taken at full
// weight there it went from half the say to none at all as the rim passed —
// its lean dropped by half in a pixel, a step in the light the folds'
// width did not smooth, and as the lobes drift it crawled, a pixel at a time
void packAdd(inout vec4 acc, inout float ws, inout float mx, float sc, vec4 v, float kc) {
  float s = min(sc / (3.0 * kc), 1.0);
  if (sc > mx) {
    float e = exp((mx - sc) / kc);
    acc = acc * e + v * s;
    ws = ws * e + s;
    mx = sc;
  } else {
    float e = exp((sc - mx) / kc) * s;
    acc += v * e;
    ws += e;
  }
}
float lobePack(vec2 p, float radius, float kc, vec2 up, out vec4 pack) {
  vec2 ip = floor(p), fp = fract(p);
  float sum = 0.0, mx = 0.0, ws = 1.0;
  vec4 acc = vec4(0.0, 0.0, 1.0, 0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 d;
      vec4 l = lobeCell(ip + g, g, fp, radius, d);
      sum += l.x * l.x;
      if (l.x > 0.0) {
        float iR = 1.0 / l.w;
        packAdd(acc, ws, mx, l.w * l.x * (1.0 + PACK_TILT * clamp(-dot(d, up) * iR, -1.0, 1.0)),
                vec4(-d * (iR * PACK_FLAT), (1.0 - l.x) * (1.0 - l.x), l.w * sqrt(l.x)), kc);
      }
    }
  }
  pack = acc / ws;
  vec3 nm = lobeNorm(radius);
  return sum * nm.x + nm.y;
}
// The florets below the finest lobes: the same pack, of round buds, one to
// a cell anywhere in it and up to a cell across (so the 3×3 cells round the
// point are all that can reach it). Kept as loose as that: held near their
// cells' middles, and four cells read instead of nine, the buds stood on a
// lattice, and the face came out quilted — a waffle of rows and columns.
// Shading only — the silhouette has its grain — and only as many octaves of
// them as the screen can hold (see the caller): a tower drawn large gets
// more of them, not bigger ones.
vec3 budPack(vec2 p, float kc, vec2 up) {
  vec2 ip = floor(p), fp = fract(p);
  float mx = 0.0, ws = 1.0;
  vec4 acc = vec4(0.0, 0.0, 1.0, 0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec3 h = hash32(ip + g);
      vec2 d = g + h.xy - fp;
      float R = 0.70 + 0.30 * h.z;
      float iR = 1.0 / R;
      float q = 1.0 - dot(d, d) * iR * iR;
      if (q > 0.0) {
        packAdd(acc, ws, mx, R * q * (1.0 + PACK_TILT * clamp(-dot(d, up) * iR, -1.0, 1.0)),
                vec4(-d * (iR * PACK_FLAT), (1.0 - q) * (1.0 - q), 0.0), kc);
      }
    }
  }
  return acc.xyz / ws;
}

#ifdef FEAT_CBVOL
// (The volumetric tower's florets: the same pack, its buds' places and sizes
// read out of the lattice's squares of four rather than hashed — three of
// one texel's four corners, the texel taken two cells apart so no two
// buds share one. A third of the arithmetic of hash32, nine times a pixel
// for each octave; the 8-bit places are fixed for a bud, so nothing steps)
vec3 budPackQ(vec2 p, float kc, vec2 up) {
  vec2 ip = floor(p), fp = fract(p);
  float mx = 0.0, ws = 1.0;
  vec4 acc = vec4(0.0, 0.0, 1.0, 0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec3 h = NOISEQ_FETCH(((ip + g) * 2.0 + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)}).xyz;
      vec2 d = g + h.xy - fp;
      float R = 0.70 + 0.30 * h.z;
      float iR = 1.0 / R;
      float q = 1.0 - dot(d, d) * iR * iR;
      if (q > 0.0) {
        packAdd(acc, ws, mx, R * q * (1.0 + PACK_TILT * clamp(-dot(d, up) * iR, -1.0, 1.0)),
                vec4(-d * (iR * PACK_FLAT), (1.0 - q) * (1.0 - q), 0.0), kc);
      }
    }
  }
  return acc.xyz / ws;
}
#endif

// The middle lobes' folds wander at the florets' scale. A fold between two
// lobes is where one's rim passes in front of the other, and drawn off the
// lobes alone it was the arc of a circle a hundred pixels long when the
// tower stood near — a smooth, ruled seam across the face. A real lobe's rim
// is its florets' outlines, so the point the middle lobes are read at is
// pushed about by two octaves of noise at about the florets' sizes, a
// twentieth of a lobe at most: the fold, and the outline the same lobes cut,
// come out bumpy. Read in the lobes' own drifting frame (wq), so the bumps
// travel with them rather than the lobes sliding through a fixed ripple
vec2 lobeWobble(vec2 wq) {
  return (vec2(vnoise(wq * 7.0 + 3.1), vnoise(wq * 7.0 + 41.7)) - 0.5) * 0.06
       + (vec2(vnoise(wq * 15.0 + 9.3), vnoise(wq * 15.0 + 27.1)) - 0.5) * 0.03;
}

// The shadows the lobes cast on one another. The pack's normals say which
// way each lobe faces, but a cauliflower in the sun is modelled as much by
// what each floret throws on the one under it: a high sun leaves a pool of
// shade under every bulge, a raking one a crescent in its lee. So a ray is
// sent from the point toward the sun — from the height the front lobe stands
// to there (h0, from lobePack; nothing in a gap) — and tried against the
// lobes round it as the spheres they nearly are (their middles and radii as
// lobeCell lays them, without the swellings, which a shadow does not need).
// A lobe the ray starts inside or on is the one it stands on, whose own
// turn the normal has already taken; one it passes through, ahead of it,
// hides the sun. How deep the ray goes into a lobe softens the shadow's
// edge, over about a twelfth of the lobe's radius — a crisp edge, but never
// one a pixel can fall between on the lobes this is read for.
//   L  the sun in p's axes: across the face (xy) and out of it (z)
float lobeShadow(vec2 p, float radius, float h0, vec3 L) {
  vec2 ip = floor(p), fp = fract(p);
  float sh = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 c = ip + g;
      vec3 h = vec3(hash12(c), hash12(c + 31.7), hash12(c + 7.3));
      float r = min(radius * (0.60 + 0.70 * h.z), 0.795);
      vec3 oc = vec3(fp - g - h.xy, h0);
      float b = dot(oc, L);
      float cc = dot(oc, oc) - r * r;
      float ir2 = 1.0 / (r * r);
      if (b < 0.0 && cc > 0.05 * r * r) {
        sh = max(sh, smoothstep(0.0, 0.45, (b * b - cc) * ir2) * smoothstep(0.05, 0.40, cc * ir2));
      }
    }
  }
  return sh;
}

#endif

// How much of the sky a cumulonimbus takes up, from how far off it stands
// (0 close, 1 far on the horizon): the factor its elevations and azimuths
// are read at, so the same towers stand larger or smaller. 1 at the middle
// distance, 0.65, the rest of the storm was drawn at — exactly, so the
// default sky is untouched — a half close by and 3.5 far off, through a
// curve that takes the near half slowly and the far half fast (angular
// size goes as one over the distance)
float cbScale(float d) {
  return exp(0.8515 * (exp(2.585 * (d - 0.65)) - 1.0));
}

// The storm's clock: how far its thrust's noise has drifted. A tower is
// born where the drift raises the mass over the cut, grows as it climbs,
// spreads its anvil while it stands at the tropopause, and decays as the
// drift carries the mass down again — so this is the clock every tower
// lives by, each at its own stage of the same drift. It runs at the speed
// the storm always drifted at, so every clock lays the sky out where it
// always stood: run at half that, with an offset that kept only the
// opening sky in place, every other clock moved, and a tower that stood
// square in front of a setting sun was gone from it, a low bank in its
// place. CB_LAG is how far back a tower's past is read: what it was doing
// a little while ago says whether it is growing or dying, how long its
// anvil has been spreading, and whether an anvil it fed has been cut loose
float cbClock() { return u_evo * 0.12; }
const float CB_LAG = 0.25;

// How much of the storm stands, from the amount of cumulonimbus: 1 for any
// real amount, falling to nothing as the amount runs out. The towers' size
// barely depended on the amount — the thrust is the noise's, the amount
// only its gain — so as a scene with a storm eased into one without, the
// towers stood nearly whole until the amount fell past the gate below which
// none is drawn, and went in a frame: whatever was left of them, and the
// skirt round their feet a little before. So the towers sink into their
// base as this falls (and rise out of it as it climbs), and the last of them
// thins away: nothing is left to see by an amount of 0.03, long before the
// gate. Read straight off the amount, from a third, where a storm is a
// storm: an eased amount leaves 0 fast and arrives at 0 slowly, so read
// off its logarithm the storm took the seconds a falling amount spends
// near nothing to go, and a frame or two to come
float cbLive() {
  return smoothstep(0.0, 0.30, u_low.w);
}

#ifdef FEAT_CB
// How high a cumulonimbus's thrust carries it: the height y solving
// rise − (y + 0.6y²) − 1 = 0, the thrust's own reach before anything shapes it
float cbReach(float rise) {
  return (sqrt(1.0 + 2.4 * max(rise - 1.0, 0.0)) - 1.0) / 1.2;
}
// ...and how high it stands on screen. The reach rises with the thrust as a
// parabola does with its axis, so read straight off it a tower's skyline
// across azimuth was a cone: every azimuth stood a little lower than the
// one inside it, and the cloud tapered to a spire half again as tall as it
// was wide — where a real cumulonimbus, seen from a few tens of kilometres,
// is a mountain at least as wide as it is tall, its flanks standing steep
// and bulging nearly to the top before they round over into a broad crown.
// So the reach is bent through a curve that climbs twice as fast at the
// foot and flattens as it nears the tropopause: low towers keep their
// height, a big one's flanks steepen, and everything near the top is
// gathered into one broad crown just under the ceiling (which still caps
// it — see the tropopause in main). The towers stand lower for it, their
// heads a quarter to a third of the way up the sky. What gets past the
// bend climbs on slowly, so a strong tower still reaches the ceiling
float cbShape(float y, float ceil) {
  float hs = ceil * 1.1;
  float x = y * 0.70;
  float u = 1.0 - min(x / hs, 1.0);
  return hs * (1.0 - u * u) + 0.25 * max(x - hs, 0.0);
}
// the inverse, for what still reasons in the bare reach (the tower's turn,
// in the shading)
float cbUnshape(float h, float ceil) {
  float hs = ceil * 1.1;
  float x = h < hs ? hs * (1.0 - sqrt(max(1.0 - h / hs, 0.0))) : hs + (h - hs) * 4.0;
  return x / 0.70;
}

// Whether the storm can show along rd at all — false only where that is
// certain from the gates in main, read here as they are read there (the
// storm's scale, cbS; the tropopause, ceilN) and with a margin for the
// rounding of reading them twice. A tower is drawn only over its base, less
// the 0.03 the block reads down to, and no base stands under 0.12; the
// veil hangs well above that; and the anvil's plate reaches no lower in the
// sky than its own gate says (anvilPlate's, in main). Everything else the
// block works out under the base — the thrust's mass and its two rings of
// erosion, the tropopause's undulation, the skyline's turrets — is read for
// a gate that then fails: in a framed shot the ground and the band of sky
// over the horizon, under the towers, are a third or more of the frame
bool cbPlateReach(vec3 rd, float cbS, float ceilN) {
  if (ANVIL_AMOUNT <= 0.001 || rd.y <= 0.0) return false;
  float tE = rd.y / max(length(rd.xz), 1e-4);
  float D0 = sqrt(1.0 - ceilN * ceilN) / ceilN;
  float elC = asin(ceilN) / cbS;
  float pS = cos(elC) / (sin(elC) * cbS * D0);
  float D = D0 * cbS;
  float L = D0 * (0.50 + 0.75 * ANVIL_AMOUNT);
  return tE * pS * (D + 0.25 * (1.5 * L + 0.3 + 0.45 * D)) > 0.80;
}
bool cbCanStand(vec3 rd, float cbS, float ceilN) {
  return cbPlateReach(rd, cbS, ceilN)
      || sin(clamp(asin(clamp(rd.y, -1.0, 1.0)) * cbS, -1.5707, 1.5707)) >= 0.085;
}

// The cells of a row of n round the sky (rowCell: laid out on the CPU, see
// rowCenter in storm.ts, and read back by rowTurret below). Each holds a
// turret at a jittered place in it; n need not be whole: the cells are a
// whole cell wide but the last, which takes what is left over, and its
// turret fades out as that runs to nothing — and back in, where it reaches
// a whole cell, at the center and size a whole cell's would have

// The skyline of a row of turrets standing side by side round the horizon,
// the way a cumulonimbus's head is a cluster of them: how high the cloud
// reaches at azimuth a. Each turret is a column with a domed head, sized on
// screen so it stays a head however tall the column is, never a spire; its
// flanks steepen as they fall but never go vertical — a vertical flank no
// lobe can move sideways rules a straight line up the sky. The row is the
// tallest of them at each azimuth, and where two meet the notch is rounded
// over: a hard max leaves a V there that the lobes cut on down into a slot.
//
// How high a turret may go is the thrust's business, and it must be read at
// the turret's own center: read per pixel, the height changes from one
// column of pixels to the next and the cap is no longer round. One read per
// turret is a constant across it, so it is read once a frame for every
// turret, on the CPU, and looked up here (rowTurret; see storm.ts — read
// through the texture filter here, it stepped in time with the storm's
// clock, the whole head at once). The tower's row (row 1) raises the thrust
// into a tower top as the thrust itself does, by the storm's gain, under the
// tropopause cbShape gathers the crown under, a quarter higher (see the
// turrets in main); the congestus skirt's (row 2) only needs the thrust's
// two coarse octaves to say whether a tower is near, times the skirt's
// height. Each grows and slumps on a clock of its own — by a quarter, not
// more: a turret that drops to half its neighbors' height leaves the tallest
// standing alone over the crown as a spire. All of that is the same for every
// pixel of the turret, and comes worked out in the table.
//   n0     turrets round the whole sky at the middle distance
//   cosEl  how much screen a radian of azimuth spans at this elevation
//   sc     the storm's scale (cbScale): n0·sc turrets round the sky
//
// n0·sc is rarely a whole number, so the row closes on itself through one
// narrower cell (rowCell), its turret sized down with it — the count can
// then change smoothly, as the storm draws nearer, without the row
// jumping. Beside that cell one more turret is read, the one past it,
// since it may hold next to nothing (turretStep is one turret)

// Turret id's thrust as the CPU read it this frame (u_turrets, see
// storm.ts, row 0), two bytes to a number: x its thrust, the full fbm4 at
// its center; y the thrust as it stood CB_LAG ago (the coarse pair then,
// the fine pair now)
vec2 turretThrust(float id) {
  vec4 t = TURRET_FETCH(vec2((id + 0.5) * ${(1 / TURRET_SLOTS).toFixed(10)}, ${(0.5 / TURRET_ROWS).toFixed(10)}));
  return vec2(t.x + t.y * (1.0 / 255.0), t.z + t.w * (1.0 / 255.0));
}
// The storm's thrust round the sky as the CPU read it this frame (u_turrets
// from PROFILE_ROW, see stormProfile): the fbm4HQ round a circle that every
// read of the thrust between the turrets used to take per pixel, on
// PROFILE_SAMPLES azimuths, taken between the two either side of azw. Block 0
// holds the thrust (x) and its past (y), block 1 the thrust eroded (x). The
// bytes are mixed before they are put together, which is the same as mixing
// the numbers
vec4 cbProfileTexel(float i, float block) {
  float r = floor(i * ${(1 / TURRET_SLOTS).toFixed(10)});
  float x = i - r * ${TURRET_SLOTS.toFixed(1)};
  float row = ${PROFILE_ROW.toFixed(1)} + block * ${(PROFILE_SAMPLES / TURRET_SLOTS).toFixed(1)} + r;
  return TURRET_FETCH(vec2((x + 0.5) * ${(1 / TURRET_SLOTS).toFixed(10)}, (row + 0.5) * ${(1 / TURRET_ROWS).toFixed(10)}));
}
vec2 cbProfile(float azw, float block) {
  float u = fract(azw * 0.1591549431) * ${PROFILE_SAMPLES.toFixed(1)};
  float i = min(floor(u), ${(PROFILE_SAMPLES - 1).toFixed(1)});
  vec4 t = mix(cbProfileTexel(i, block), cbProfileTexel(i < ${(PROFILE_SAMPLES - 1.5).toFixed(1)} ? i + 1.0 : 0.0, block), u - i);
  return vec2(t.x + t.y * (1.0 / 255.0), t.z + t.w * (1.0 / 255.0));
}
// the storm's thrust at an azimuth (with the wind's offset, azw)
float cbMass(float azw) { return cbProfile(azw, 0.0).x; }
// Turret k of a row of n round the sky (k a whole number, counted on from
// cell 0 any number of times round — rowCell's count), as the CPU laid it
// out this frame: x its id, y its center in the row's own count (on k's side
// of the seam, so distances to it can be taken straight), z how high it
// stands, w how broad (its hash, 0..1); and aux its two hashes, for its
// breadth and the depth it stands at. row 1 is the tower's, 2 the skirt's.
// (The row is m cells to a turn, the narrow one included; k's turn is read
// half a cell on, where a whole k can never round to the wrong side of it)
vec4 rowTurret(float k, float n, float row, out vec2 aux) {
  float m = ceil(n);
  float wrap = floor((k + 0.5) / m);
  float id = k - wrap * m;
  float u = (id + 0.5) * ${(1 / TURRET_SLOTS).toFixed(10)};
  vec4 t = TURRET_FETCH(vec2(u, (row + 0.5) * ${(1 / TURRET_ROWS).toFixed(10)}));
  vec4 h = TURRET_FETCH(vec2(u, ${(3.5 / TURRET_ROWS).toFixed(10)}));
  aux = row < 1.5 ? h.xy : h.zw;
  return vec4(id, wrap * n + id + t.z + t.w * (1.0 / 255.0), (t.x + t.y * (1.0 / 255.0)) * 2.0, aux.x);
}

// one turret of the row (cell kk, read from c along it), laid onto the
// skyline so far
float turretStep(float sky, float kk, float c, float n, float row, float cell) {
  float k = 0.6 * cell;
  vec2 aux;
  vec4 tr = rowTurret(kk, n, row, aux);
  float R = (0.80 + 0.25 * tr.w) * cell;
  float yk = tr.z;
  float d = abs(c - tr.y) * cell;
  // the head is a broad dome, nearly level across its middle, and the
  // flanks steepen as they fall, down to half the turret's height at R —
  // where the body they share takes over — and past that steeply: a
  // turret still standing where the three read move on would leave a
  // straight slot
  float u = d / R;
  float t = u < 1.0 ? yk * (1.0 - 0.5 * u * u * u) : yk * 0.5 - (d - R) * 6.0;
  float hm = clamp(0.5 + 0.5 * (t - sky) / k, 0.0, 1.0);
  return mix(sky, t, hm) + k * hm * (1.0 - hm) * 0.5;
}
float turretRow(float a, float n0, float row, float cosEl, float sc) {
  float n = n0 * sc;
  float c = mod(a, 6.2831853) * n / 6.2831853;
  float ic = floor(c);
  float cell = 6.2831853 / n0 * cosEl;
  float sky = 0.0;
  for (int j = -1; j <= 1; j++) {
    sky = turretStep(sky, ic + float(j), c, n, row, cell);
  }
  // and beside a narrow cell the one past it: in cell 0 the one two back,
  // in the two cells before the seam the one two on. (Only while there
  // is a narrow cell at all: at the middle distance there is none, and
  // the row reads its three as it always did)
  if (fract(n) > 0.0 && (c < 1.0 || c >= floor(n) - 1.0)) {
    sky = turretStep(sky, c < 1.0 ? ic - 2.0 : ic + 2.0, c, n, row, cell);
  }
  return sky;
}

// One scale of lobes laid on a cumulonimbus's surface f (positive inside,
// zero on the silhouette): n is the lobes' noise about its mean. The dents
// may carve at full strength, but only so deep — a valley deep enough to
// cut through leaves sky showing through the tower, or its head floating
// over it. The swellings are kept weaker, and only close over the surface
// they ride on, within band: a bump is the surface swelling, so it has the
// surface under it, while a lobe the noise raised well clear of it has open
// sky beneath wherever the noise dips between — the small grey turret
// hanging detached over the tower. Laid scale by scale, a floret can only
// sit on a lobe and a lobe only on the mass. lift scales the swellings
// alone: where it is 0 the lobes only dent the surface
float lobeLayer(float f, float n, float band, float dent, float lift) {
  return f + max(min(n, 0.0), -dent) * (1.0 - smoothstep(0.0, 2.0 * dent, f))
           + max(n, 0.0) * 0.60 * lift * smoothstep(-band, -0.02, f);
}

#ifdef FEAT_CBVOL
// ── The volumetric thunderhead (RendererOptions.cumulonimbus) ──
//
// The same towers the 2D field draws, standing where it puts them, but as a
// body of cloud with depth: turrets that stand in front of and behind one
// another, and lobes that are lumps in three dimensions shadowing one
// another — found and lit by marching a ray into it, rather than painted
// onto a silhouette.
//
// It is laid out in the storm's own sky (the one cbScale stretches the real
// one into), in storm units — a radian of that sky: across the tower (x,
// along the azimuth, from this pixel's column), up it (y, the sine of the
// elevation, ty) and through it (z, away from the eye, from the ring the
// towers stand on). The ray is marched through that depth at its own x and
// y: a tower some tens of kilometres off is a few deep, and the outline it
// shows is the one the 2D field gives it, so the anvil, the veil and the
// shafts still meet it where they always did.
//
// The body is the 2D field's own turrets (turretRow's cells, thrusts and
// clocks, read the same way), each now a round column standing at a depth
// of its own with a head a little flatter than a ball, the neighbours
// melted together as the 2D skyline's are, on the broad body the 2D tower
// stands its turrets on, and the congestus skirt's turrets crowding its foot
// a little nearer the eye. A distance to that surface, not a field in some
// measure of its own: a lobe laid on it swells a steep flank as far as a
// gentle head, and the march can step by it.

// Value noise in three dimensions, two fetches of the lattice's squares of
// four (u_noiseQ, see vnoiseHQ) a slice apart, blended here in full
// precision: a surface found where a field crosses zero shows every step a
// texture filter leaves in its blend, as contour lines round every lobe.
// Slice z of the lattice is the 2D lattice shifted by z·(113, 71), which
// only comes back on itself 133 cells away
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  vec2 uv = (i.xy + vec2(113.0, 71.0) * i.z + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)};
  vec4 q = mix(NOISEQ_FETCH(uv), NOISEQ_FETCH(uv + vec2(113.0, 71.0) * ${(1 / NOISE_SIZE).toFixed(10)}), f.z);
  return mix(mix(q.x, q.y, f.x), mix(q.z, q.w, f.x), f.y);
}
// ...and the same field through the texture filter: two fetches of the
// filtered lattice (as vnoise reads it) a slice apart. The filter blends in
// steps of a 256th of a cell, so where the surface's own place or light is
// read off it the steps show (see above); but a march only asking how far
// off the surface still is, or a tap read through a smoothstep many times
// wider than a step, cannot tell the two apart — at a fraction of the cost
float vnoise3f(vec3 p) {
  vec3 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  vec2 uv = (i.xy + f.xy + vec2(113.0, 71.0) * i.z + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)};
  return mix(NOISE_FETCH(uv).r, NOISE_FETCH(uv + vec2(113.0, 71.0) * ${(1 / NOISE_SIZE).toFixed(10)}).r, f.z);
}
// ...and which way it climbs (yzw, per unit of p), from the same two
// fetches and the slopes of the blend between them
vec4 vnoise3d(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  vec2 uv = (i.xy + vec2(113.0, 71.0) * i.z + 0.5) * ${(1 / NOISE_SIZE).toFixed(10)};
  vec4 a = NOISEQ_FETCH(uv), b = NOISEQ_FETCH(uv + vec2(113.0, 71.0) * ${(1 / NOISE_SIZE).toFixed(10)});
  vec4 q = mix(a, b, u.z), dq = b - a;
  float x0 = mix(q.x, q.y, u.x), x1 = mix(q.z, q.w, u.x);
  return vec4(mix(x0, x1, u.y),
              vec3(mix(q.y - q.x, q.w - q.z, u.y), x1 - x0,
                   mix(mix(dq.x, dq.y, u.x), mix(dq.z, dq.w, u.x), u.y)) * du);
}

// the coarsest lobes' size, in storm units: two or three to a turret's head
const float CBV_L0 = 0.090;
// how far each scale of lobes swells the surface, as a share of its size
const float CBV_AMP = 0.80;
// how far apart the turrets may stand in depth, and the skirt's in front
const float CBV_ZT = 0.26;
const float CBV_ZS = 0.10;
// how much flatter than a ball a turret's head is, at the flattest
const float CBV_HEAD = 1.30;
// how fast the broad body the turrets stand on rounds off through its
// depth (its height falls by this times the depth squared): a ridge a
// turret or so deep. Twice as deep, its smooth front stood out before the
// turrets' feet all along the lower tower, a grey band ruled across it
const float CBV_BODYZ = 20.0;
// the extinction the march's light sees: toward the sun, from the sky
// overhead, and back along the eye's own ray
const float CBV_SIGL = 110.0;
const float CBV_SIGA = 9.0;
const float CBV_SIGV = 220.0;

// The cauliflower: lobes on lobes, each scale half the size of the one
// before. Each scale is billowed value noise, |2n − 1|: rounded where the
// noise is high or low and creased sharp where it crosses the middle — a
// dome between two folds, which a sum of smooth noise is not (it swells and
// sags as softly as it rises, and a face of it reads as putty). Centred on
// its mean (0.30), so the surface swells and creases about the body rather
// than inflating past it, and each scale swells only within its own reach
// of the surface the coarser ones left: a floret sits on a lobe and a lobe
// on the body, and none stands clear of it with sky beneath (lobeLayer's
// rule, in three dimensions). Where no lobe may rise (lift: the anvil's
// flat) they only crease.
//
// Only the two coarse scales are the surface itself. The field climbs as
// steeply through every scale of lobes as through the first — each swells
// by four fifths of its own size — so the finer scales' rims were cliffs a
// march could not find to within a pixel without stepping a pixel at a
// time, and taken as surface they sparkled along every rim and crawled
// along the outline as they drifted, three scales of them five times over
// what two did. The florets past them are the 2D tower's own (budPack),
// laid on the light alone where the ray met the body (see the light).
//
// Each scale is laid on only where the screen can hold it, from two pixels
// to five (fp: storm units to a pixel), so a scale never shimmers at the
// size of a pixel. And the lobes evolve: each scale drifts slowly up the
// tower, as a growing tower's lobes rise and roll over, and boils in place
// — the noise slid through the depth, so lobes swell out of the face and
// sink back into it — the finer the faster.
//
// What a scale swells by and where it has got to in its evolution are the
// same for every read of the body a pixel makes, so they are set once per
// pixel (cbLobeSetup): g_cbA the swell of each (the lobes' weight, the fade
// and the size folded in), and g_cbE0..1 each one's drift. The second is
// the first taken twice as fine with its axes turned (yzx), so up, which
// is y in the first, is x in the second, and through, z, is y
vec2 g_cbA;
vec3 g_cbE0, g_cbE1;
// Each scale is read where the point it lies over on the surface below it
// is, not at the point itself: shifted back along the surface's outward
// turn by how far off the surface the point is (g_cbU, in the lobes' noise,
// a storm unit of shift for a storm unit of field: see the turrets in main).
// Read where it stood, a lobe was a lump of the noise in three dimensions,
// and the band it may swell in a lump's own size: where the noise ran high
// some way out from a narrow crown but crossed its middle nearer in, the
// lump stood clear of the crown with sky under it, and where it ran high in
// a narrow streak it stood up off the crown as a finger. Read along the
// surface's turn, each scale is a swelling of the surface itself, as high as
// its noise says where it stands: a dome on the face under it, never apart
// from it. (Only across and up the sky: through the depth, along the eye's
// ray, a lump in front of a face only ever shows as a bump on it)
vec3 g_cbU;
void cbLobeSetup(float fp, float lobe) {
  vec2 lam = CBV_L0 * vec2(1.0, 0.5);
  g_cbA = CBV_AMP * lam * smoothstep(2.0, 5.0, lam / fp) * lobe;
  // (rising a hundredth of a storm unit for every unit of evolution,
  // whatever the scale; boiling faster the finer it is)
  vec2 r = u_evo * 0.010 / lam;
  g_cbE0 = vec3(0.0, -r.x, u_evo * 0.20);
  g_cbE1 = vec3(-r.y, u_evo * 0.30, 0.0);
}
// the most the lobes can move the surface by, all told (the second scale
// alone, for a march that has read the first)
float cbLobeRest(float from) {
  return 0.70 * (from < 0.5 ? g_cbA.x + g_cbA.y : g_cbA.y);
}
// one scale laid on the surface f: q is where in its noise, a its swell
float cbLobe(float f, vec3 q, float a, float lift) {
  float b = abs(2.0 * vnoise3(q) - 1.0) - 0.30;
  return f + a * (b < 0.0 ? b : b * lift * smoothstep(-a, 0.0, f));
}
// (through the filter: for the march and the taps, see vnoise3f)
float cbLobeF(float f, vec3 q, float a, float lift) {
  float b = abs(2.0 * vnoise3f(q) - 1.0) - 0.30;
  return f + a * (b < 0.0 ? b : b * lift * smoothstep(-a, 0.0, f));
}
//   f     the surface so far (storm units, > 0 inside)
//   N     where in the lobes' noise (storm units)
//   oct   how many scales to read (taps a long way off need one)
//   win   how near the surface the caller can still tell one value from
//         another: a tap reads its value through a smoothstep that far
//         either side. Once the surface so far stands further than that
//         from zero and the scales left can no longer bring it back, they
//         would not change what the caller sees, and are not read —
//         exactly: a tap deep in the cloud or well out in the air reads
//         only the coarse scale, or none
float cbLobes3(float f, vec3 N, float lift, float oct, float win) {
  if (oct < 0.5 || abs(f) > win + 0.70 * (g_cbA.x + g_cbA.y)) return f;
  vec3 p = N * (1.0 / CBV_L0);
  vec3 u = g_cbU * (1.0 / CBV_L0);
  f = cbLobeF(f, p + u * clamp(f, -g_cbA.x, g_cbA.x) + g_cbE0, g_cbA.x, lift);
  if (oct > 1.5 && g_cbA.y > 0.0 && abs(f) < win + 0.70 * g_cbA.y) {
    p = (p + u * clamp(f, -g_cbA.y, g_cbA.y)).yzx * 2.03 + vec3(17.3, 9.1, 5.7);
    f = cbLobeF(f, p + g_cbE1, g_cbA.y, lift);
  }
  return f;
}

// One turret of a row, read as turretStep reads it (the same cell, height
// and size, out of the table): x its center across from the pixel's place c
// in the row (storm units), y its top, z its radius, w the hash it stands in
// depth by
vec4 cbTurret(float kk, float c, float n, float row, float cell) {
  vec2 aux;
  vec4 tr = rowTurret(kk, n, row, aux);
  return vec4((tr.y - c) * cell, tr.z, (0.80 + 0.25 * tr.w) * cell, aux.y);
}

// a smooth max: two fields melted together over k, as two turrets' heads
// are where they meet (a hard max leaves a crease the lobes cut into a slot)
float smaxK(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return max(a, b) + h * h * k * 0.25;
}

// What a pixel's march reads the body from, set once per pixel in main:
// the turrets near its column (the tower's row, T, and the skirt's, S), and
//   g_cbP  the broad body the turrets stand on (x), the ceiling over them
//          (y), how far it caps them (z: only under a spreading anvil) and
//          how many of the tower's cells to a storm unit here (w)
//   g_cbQ  the base (x), a pixel in storm units (y), the lobes' weight (z),
//          the pixel's own height (w)
//   g_cbN  where the pixel's column is in the lobes' noise, and the
//          directions across it and through it there
vec4 g_cbT0, g_cbT1, g_cbT2, g_cbT3;
vec4 g_cbS0, g_cbS1, g_cbS2, g_cbS3;
// (the height the skirt's turrets reach no higher than, with room to spare:
// over it they are not read at all — see where they are looked up, in main)
float g_cbSkY;
vec4 g_cbP;
vec4 g_cbQ;
vec3 g_cbN, g_cbTg, g_cbRad;

// One turret as a body: a round column of radius T.w under a head centered
// at height T.y and depth T.z, its field the distance inside its surface
// (> 0 inside). p is the point across, up and through.
//
// Only the heads stand at depths of their own. Down the tower the columns
// lean back in to the middle of it, to stand on the base together: kept at
// their heads' depths all the way down, every pair of neighbours left a
// slot between them, one in front of the other, ruled from the head to the
// base, and in the shadow each threw on the next the tower came out a
// bundle of organ pipes. And each widens a little toward its foot
// (CBV_FLARE a storm unit down): plumb, its walls stood square to a high
// sun and every lobe on them threw its shadow straight down the wall.
//
// The lean runs over twice the height of the head's center over the base —
// about the turret's whole height — eased in and out (where it stopped short
// the face turned over in a line ruled across the turret, and the line
// climbed it as the turret grew), and only the tower's own turrets lean:
// run over the head's center alone, now the head is a tall dome, a column
// leaning toward the eye overhung its foot as steeply as a roof, and the
// skirt's short ones (ref > 0, see cbHead) were all overhang — a band of
// faces turned to the ground along the whole foot of the tower, the sun's
// light gone from them. The skirt stands in front at its own depths, plumb
const float CBV_FLARE = 0.6;
// (the flare starts under the head's middle, eased in over a twentieth of
// a storm unit: begun at a stroke, the wall turned over there in a line)
float cbFlare(float h) {
  return h > 0.05 ? h - 0.025 : max(h, 0.0) * max(h, 0.0) * 10.0;
}
float cbLeanH(vec4 T) {
  return 1.0 / max(2.0 * (T.y - g_cbQ.x), 0.10);
}
float cbLean(float y, vec4 T, float ref) {
  float l = clamp((y - g_cbQ.x) * cbLeanH(T), 0.0, 1.0);
  return ref > 0.0 ? T.z : T.z * l * l * (3.0 - 2.0 * l);
}
// The head is as tall as the turret stands over the body it rises from (ref
// under its center: the horizon for the tower's row, as the 2D skyline
// measures it, the base for the skirt's) — a dome two fifths of the turret's
// height deep, near enough turretStep's, which falls to half at its radius:
// taller than it is wide on a big turret. (Half, the tallest stood as
// fingers, the lobes on their narrow crowns piled up like grapes.) Heads a little flatter than a ball on columns run
// down to the base stood as a row of drums, their tops level with one
// another: a mesa, and from the side a ledge ruled along it
const float CBV_DOME = 0.40;
float cbHead(vec4 T, float ref) {
  return T.w / max((T.y - ref) * (CBV_DOME / (1.0 - CBV_DOME)), T.w / CBV_HEAD);
}
float cbColumn(vec3 p, vec4 T, float ref) {
  float r = T.w * (1.0 + CBV_FLARE * cbFlare(T.y - p.y));
  return r - length(vec3(p.x - T.x, max(p.y - T.y, 0.0) * cbHead(T, ref), p.z - cbLean(p.y, T, ref)));
}
// How far the columns sway at a height (across, through): a turret does not
// climb plumb, and two plumb columns melted together meet in a crease ruled
// straight up the tower. All of them sway together, by a few hundredths
// and a little differently from one place across the tower to the next
vec2 cbSway(float y, float x) {
  return 0.035 * vec2(sin(y * 14.0 + x * 9.0 + 1.7), sin(y * 11.0 - x * 7.0 + 4.2));
}


// The body at p — across from the pixel's column, the height (ty) and the
// depth — as a distance inside its surface, the lobes laid on at oct scales
float cbFinish(float f, vec3 p, float oct, float win) {
  // capped under the ceiling where an anvil spreads, met in a rounded
  // shoulder; and there the lobes only crease the flat, never swell it
  float ceilD = g_cbP.y - p.y;
  f = mix(f, -smaxK(-f, -ceilD, 0.04), g_cbP.z);
  float lift = mix(1.0, smoothstep(0.02, 0.10, ceilD), g_cbP.z);
  vec3 N = g_cbN + g_cbTg * p.x + vec3(0.0, p.y, 0.0) + g_cbRad * p.z;
  f = cbLobes3(f, N, lift, oct, win);
  // and nothing under the base: a flat underside, ruled across the tower
  return min(f, p.y - g_cbQ.x);
}
// How far a turret is drawn down, for cbBare, standing c of its row's
// cells across from the pixel. The pixel looks up the four turrets nearest
// it in a row, and as it passes from one cell to the next the farthest of
// them, two cells off, gives way to the next one along on the other side.
// That is nothing to the surface — no turret two cells off reaches the
// ray — but the tower-wide tap toward the sun reads the body up to two
// cells across, where the turret that came or went stands: the light it
// found stepped there, a line ruled straight down the tower at every cell,
// bright on one side and grey on the other. So the bare body read whole
// takes no turret further off than a cell and four fifths (a cell's center
// stands up to a fifth of a cell off its middle), drawn out of it over the
// half cell before: looked up or not, it is already gone. (Only the two at
// the ends of the four can stand that far off; the middle two are within a
// cell and a fifth)
float cbFar(float c) {
  return 0.3 * smoothstep(1.3, 1.8, abs(c));
}
float cbBare(vec3 p) {
  // the broad body, rounded off through its depth (and taken as a distance:
  // divided by how steeply it climbs there)
  float f = (g_cbP.x - p.y - CBV_BODYZ * p.z * p.z) / sqrt(1.0 + 4.0 * CBV_BODYZ * CBV_BODYZ * p.z * p.z);
  vec3 q = p;
  q.xz += cbSway(p.y, p.x);
  // (written out turret by turret: kept in an array and read in a loop, the
  // eight of them went through memory at every read of the body, and the
  // march reads it some forty times a pixel)
  f = smaxK(f, cbColumn(q, g_cbT0, 0.0) - cbFar(g_cbT0.x * g_cbP.w), 0.05);
  f = smaxK(f, cbColumn(q, g_cbT1, 0.0), 0.05);
  f = smaxK(f, cbColumn(q, g_cbT2, 0.0), 0.05);
  f = smaxK(f, cbColumn(q, g_cbT3, 0.0) - cbFar(g_cbT3.x * g_cbP.w), 0.05);
  if (p.y < g_cbSkY) {
    // (the skirt's cells are narrower than the tower's)
    float iS = g_cbP.w * ${(SKIRT_TURRETS / TOWER_TURRETS).toFixed(4)};
    f = smaxK(f, cbColumn(q, g_cbS0, g_cbQ.x) - cbFar(g_cbS0.x * iS), 0.03);
    f = smaxK(f, cbColumn(q, g_cbS1, g_cbQ.x), 0.03);
    f = smaxK(f, cbColumn(q, g_cbS2, g_cbQ.x), 0.03);
    f = smaxK(f, cbColumn(q, g_cbS3, g_cbQ.x) - cbFar(g_cbS3.x * iS), 0.03);
  }
  return f;
}

// The bare body at p before cbFinish — the broad body and the turrets
// melted together, no cap, no lobes — and which way it climbs there (x the
// value, yzw the gradient), worked out alongside rather than by reading it
// again either side. The light's short taps all lie within a twentieth of
// a storm unit of where the ray met the surface, where the bare body is as
// good as a plane (a turret is a dozen hundredths across): each takes the
// body from that plane and lays the cap and the lobes on it as cbBody does,
// so the eight turrets are read once for all of them rather than once each
// (two smooth maxima's gradient: each side weighted by how much of the
// blend it holds)
vec2 smaxW(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  float wa = 0.5 + 0.5 * sign(a - b) * (1.0 - h);
  return vec2(max(a, b) + h * h * k * 0.25, wa);
}
vec4 cbColumnG(vec3 q, vec4 T, float ref) {
  float hy = q.y - T.y, hd = cbHead(T, ref);
  float inv = ref > 0.0 ? 0.0 : cbLeanH(T);
  float l = (q.y - g_cbQ.x) * inv;
  float lc = ref > 0.0 ? 1.0 : clamp(l, 0.0, 1.0);
  vec3 v = vec3(q.x - T.x, max(hy, 0.0) * hd, q.z - T.z * lc * lc * (3.0 - 2.0 * lc));
  float len = max(length(v), 1e-5);
  float r = T.w * (1.0 + CBV_FLARE * cbFlare(-hy));
  // d(lean)/dy, inside the stretch the lean runs over
  float dl = 6.0 * T.z * lc * (1.0 - lc) * inv;
  float dy = -T.w * CBV_FLARE * clamp(-hy * 20.0, 0.0, 1.0) - (v.y * (hy > 0.0 ? hd : 0.0) - v.z * dl) / len;
  return vec4(r - len, -v.x / len, dy, -v.z / len);
}
vec4 cbBodyG(vec3 p) {
  float s = sqrt(1.0 + 4.0 * CBV_BODYZ * CBV_BODYZ * p.z * p.z);
  float nb = g_cbP.x - p.y - CBV_BODYZ * p.z * p.z;
  vec3 gb = vec3(0.0, -1.0 / s, (-2.0 * CBV_BODYZ * p.z - nb * 4.0 * CBV_BODYZ * CBV_BODYZ * p.z / (s * s)) / s);
  // the sway moves the point the turrets are read at: its Jacobian
  float a1 = p.y * 14.0 + p.x * 9.0 + 1.7, a2 = p.y * 11.0 - p.x * 7.0 + 4.2;
  vec2 sw = 0.035 * vec2(sin(a1), sin(a2));
  vec2 cs = 0.035 * vec2(cos(a1), cos(a2));
  vec3 q = p + vec3(sw.x, 0.0, sw.y);
  // the value, how much of it is still the broad body's, and the turrets'
  // share of its gradient (taken against q)
  float f = nb / s, wB = 1.0;
  vec3 gq = vec3(0.0);
  vec4 c; vec2 m;
  c = cbColumnG(q, g_cbT0, 0.0); m = smaxW(f, c.x, 0.05); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
  c = cbColumnG(q, g_cbT1, 0.0); m = smaxW(f, c.x, 0.05); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
  c = cbColumnG(q, g_cbT2, 0.0); m = smaxW(f, c.x, 0.05); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
  c = cbColumnG(q, g_cbT3, 0.0); m = smaxW(f, c.x, 0.05); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
  if (p.y < g_cbSkY) {
    c = cbColumnG(q, g_cbS0, g_cbQ.x); m = smaxW(f, c.x, 0.03); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
    c = cbColumnG(q, g_cbS1, g_cbQ.x); m = smaxW(f, c.x, 0.03); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
    c = cbColumnG(q, g_cbS2, g_cbQ.x); m = smaxW(f, c.x, 0.03); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
    c = cbColumnG(q, g_cbS3, g_cbQ.x); m = smaxW(f, c.x, 0.03); f = m.x; wB *= m.y; gq = gq * m.y + c.yzw * (1.0 - m.y);
  }
  // q.x = p.x + 0.035 sin(a1), q.z = p.z + 0.035 sin(a2)
  vec3 gp = vec3(gq.x * (1.0 + 9.0 * cs.x) - 7.0 * gq.z * cs.y,
                 gq.y + 14.0 * gq.x * cs.x + 11.0 * gq.z * cs.y,
                 gq.z);
  return vec4(f, gp + wB * gb);
}

// ...and the same along the pixel's own ray, where only the depth z
// changes. Everything about a turret there but its depth is fixed for the
// pixel, so it is read once (g_cbR the tower's turrets, g_cbK the skirt's):
// x the square of how far the ray passes from its axis across and up, y its
// radius at this height (the flare), z the depth its axis stands at here
// (the lean, less the sway through the depth). A turret is then a distance in
// depth alone. So are the cap under the ceiling, the base and where the
// lobes' noise is read: the march reads the body a dozen or two times a
// pixel, and each read is the bare body and the lobes over it and nothing
// else. (The taps that leave the ray, above, read it whole)
vec3 g_cbR0, g_cbR1, g_cbR2, g_cbR3, g_cbK0, g_cbK1, g_cbK2, g_cbK3;
float g_cbBody;
// g_cbY: the ray's own (cap under the ceiling, lift, base), g_cbM where in
// the lobes' noise the ray is at depth 0
vec3 g_cbY, g_cbM;
float cbRayCol(float z, vec3 R) {
  float dz = z - R.z;
  return R.y - sqrt(R.x + dz * dz);
}
// the bare body along the ray, capped as cbFinish caps it
float cbRayBare(float z) {
  float f = (g_cbBody - CBV_BODYZ * z * z) / sqrt(1.0 + 4.0 * CBV_BODYZ * CBV_BODYZ * z * z);
  f = smaxK(f, cbRayCol(z, g_cbR0), 0.05);
  f = smaxK(f, cbRayCol(z, g_cbR1), 0.05);
  f = smaxK(f, cbRayCol(z, g_cbR2), 0.05);
  f = smaxK(f, cbRayCol(z, g_cbR3), 0.05);
  if (g_cbQ.w < g_cbSkY) {
    f = smaxK(f, cbRayCol(z, g_cbK0), 0.03);
    f = smaxK(f, cbRayCol(z, g_cbK1), 0.03);
    f = smaxK(f, cbRayCol(z, g_cbK2), 0.03);
    f = smaxK(f, cbRayCol(z, g_cbK3), 0.03);
  }
  return mix(f, -smaxK(-f, -g_cbY.x, 0.04), g_cbP.z);
}
// the lobes on it, through the filter: what the march reads
float cbRayLobes(float f, float z) {
  vec3 p = (g_cbM + g_cbRad * z) * (1.0 / CBV_L0);
  vec3 u = g_cbU * (1.0 / CBV_L0);
  f = cbLobeF(f, p + u * clamp(f, -g_cbA.x, g_cbA.x) + g_cbE0, g_cbA.x, g_cbY.y);
  p = (p + u * clamp(f, -g_cbA.y, g_cbA.y)).yzx * 2.03 + vec3(17.3, 9.1, 5.7);
  if (g_cbA.y > 0.0) f = cbLobeF(f, p + g_cbE1, g_cbA.y, g_cbY.y);
  return f;
}
// the whole of it at depth z — and read exactly, not through the filter:
// this is where the surface is put, and where the march's nearest pass is
// taken from for the fade at the outline
float cbRay(float z) {
  float f = cbRayBare(z);
  vec3 p = (g_cbM + g_cbRad * z) * (1.0 / CBV_L0);
  vec3 u = g_cbU * (1.0 / CBV_L0);
  f = cbLobe(f, p + u * clamp(f, -g_cbA.x, g_cbA.x) + g_cbE0, g_cbA.x, g_cbY.y);
  if (g_cbA.y > 0.0) {
    p = (p + u * clamp(f, -g_cbA.y, g_cbA.y)).yzx * 2.03 + vec3(17.3, 9.1, 5.7);
    f = cbLobe(f, p + g_cbE1, g_cbA.y, g_cbY.y);
  }
  return f;
}

// The whole body where the ray met it, at depth z, and which way it climbs
// there (yzw), from the bare body's own (B, cbBodyG): capped, every scale of
// lobes laid on and the base, as cbRay, with the slopes carried through.
// The light's nearest taps — a hundredth or two of a storm unit off — read
// the body from the plane this gives instead of reading it again each
// (one scale of lobes: its swell, and the swell's slope)
//
// The crease where a scale's noise crosses its middle turns the surface over
// in a line no wider than the noise is fine: under a pixel, the light read
// off this plane flipped from one side of it to the other there, and as the
// lobes drifted the line crawled. So the slope turns over across three
// pixels instead (lam: the scale's size, in storm units — its noise climbs
// some three times its range across one of them)
vec4 cbLobeG(vec4 F, vec4 n, vec3 g, float a, float lam) {
  float s = 2.0 * n.x - 1.0;
  float b = abs(s) - 0.30;
  // (and on a soft cloud, features.softness, across a quarter of the
  // noise's range however large the scale: a fold between two lobes is a
  // rounded valley, not a crease)
  float e = max(9.0 * g_cbQ.y / lam, 0.25 * u_cbFeat.w);
  // (and a scale under ten pixels across turns the light with less of its
  // slope, none under four: a floret a few pixels wide turned its pixels
  // lit and unlit one by one as it drifted, a sparkle over the face. Its
  // swell stays — the outline and the taps further off still see it)
  vec3 gb = s * inversesqrt(s * s + e * e) * 2.0 * g * smoothstep(4.0, 10.0, lam / g_cbQ.y);
  if (b < 0.0) return F + a * vec4(b, gb);
  float t = clamp(F.x / a + 1.0, 0.0, 1.0);
  float S = t * t * (3.0 - 2.0 * t), dS = 6.0 * t * (1.0 - t) / a;
  float l = a * g_cbY.y;
  return vec4(F.x + l * b * S, F.yzw + l * (S * gb + b * dS * F.yzw));
}
vec4 cbFieldG(float z, vec4 B) {
  // the cap (a smooth minimum with the ceiling, which falls as y climbs)
  vec2 c = smaxW(-B.x, -g_cbY.x, 0.04);
  vec4 F = mix(B, vec4(-c.x, B.yzw * c.y - vec3(0.0, 1.0 - c.y, 0.0)), g_cbP.z);
  // each scale's noise is read at p, the one before taken twice as fine
  // with its axes turned (yzx), so its slope comes back to the noise's own
  // axes turned the other way (zxy) for every scale it has passed through;
  // and to the body's (across, up, through) as the noise is laid on it
  // (each read along the surface's turn, g_cbU: the noise's slope taken
  // on through the shift, which climbs with the field's own)
  vec3 p = (g_cbM + g_cbRad * z) * (1.0 / CBV_L0);
  vec3 u = g_cbU * (1.0 / CBV_L0);
  vec3 uB = vec3(dot(g_cbU, g_cbTg), g_cbU.y, 0.0);
  float sh = clamp(F.x, -g_cbA.x, g_cbA.x);
  vec4 n = vnoise3d(p + u * sh + g_cbE0);
  vec3 gN = n.yzw * (1.0 / CBV_L0);
  vec3 gB = vec3(dot(gN, g_cbTg), gN.y, dot(gN, g_cbRad));
  gB += dot(gB, uB) * F.yzw * step(abs(F.x), g_cbA.x);
  F = cbLobeG(F, n, gB, g_cbA.x, CBV_L0);
  if (g_cbA.y > 0.0) {
    sh = clamp(F.x, -g_cbA.y, g_cbA.y);
    p = (p + u * sh).yzx * 2.03 + vec3(17.3, 9.1, 5.7);
    n = vnoise3d(p + g_cbE1);
    gN = n.wyz * (2.03 / CBV_L0);
    gB = vec3(dot(gN, g_cbTg), gN.y, dot(gN, g_cbRad));
    gB += dot(gB, uB) * F.yzw * step(abs(F.x), g_cbA.y);
    F = cbLobeG(F, n, gB, g_cbA.y, CBV_L0 * 0.5);
  }
  // and the base: flat, climbing straight up
  return F.x < g_cbY.z ? F : vec4(g_cbY.z, 0.0, 1.0, 0.0);
}

// The light's near reading where the ray meets the body, at depth z along
// it (or comes nearest it): the whole body and its slope there (F), the
// bare body's (B), and how much cloud stands a floret, a lobe and a turret
// toward the sun (x, weighted as the light sums them), a lobe up (y) and
// back toward the eye (z), and behind the surface along the ray (w). See
// the light, in main, for what each is.
//
// fr: the point is instead the edge of a turret standing in front of
// another (cF in main), where the ray passes nearest it, just off its
// surface. There the bare body is the two turrets melted together across
// the seam, and stands deeper than the edge itself does: read as it is,
// the taps toward the sun and the sky found the turret behind standing
// over the edge, and lit it as a crease — a dark line down every seam. So
// for the edge the bare body is taken no deeper than the surface
vec4 cbNear(float z, vec3 Ls, float wEs, bool fr, out vec4 B, out vec4 F) {
  vec3 P = vec3(0.0, g_cbQ.w, z);
  B = cbBodyG(P);
  F = cbFieldG(z, B);
  // (a point the ray only came near — the outline, or the edge of a
  // turret in front of another — is lit as the surface it nearly touched:
  // the plane through it, at the slope the field has there)
  float sh = min(F.x, 0.0);
  F.x -= sh; B.x -= sh;
  // (a soft surface turns with the blurred density's gradient: less of
  // the lobes' own slope, more of the body's under them. The near taps,
  // the face's turn and the light through it all read the blend)
  F.yzw = mix(F.yzw, B.yzw, 0.5 * u_cbFeat.w);
  if (fr) B.x = min(B.x, F.x);
  float w2 = 0.012 + wEs;
  float t0 = smoothstep(-0.002 - wEs, 0.002 + wEs, F.x + 0.005 * dot(F.yzw, Ls));
  float t1 = smoothstep(-0.005 - wEs, 0.005 + wEs, F.x + 0.015 * dot(F.yzw, Ls));
  float t2 = smoothstep(-w2, w2, cbFinish(B.x + 0.045 * dot(B.yzw, Ls), P + Ls * 0.045, 1.0, w2));
  // (the sky's: up, a lobe off, and back toward the eye — a point in a
  // crease has lobe standing over it and in front of it on the way out,
  // where one on a bulge has open air)
  float u1 = smoothstep(-w2, w2, cbFinish(B.x + 0.045 * B.z, P + vec3(0.0, 0.045, 0.0), 1.0, w2));
  float u3 = smoothstep(-0.006 - wEs, 0.006 + wEs, F.x + 0.006 * F.z - 0.02 * F.w);
  // (and the eye's own ray: little cloud behind a grazing margin)
  float v1 = smoothstep(-0.003 - wEs, 0.003 + wEs, F.x + 0.010 * F.w);
  return vec4(0.005 * t0 + 0.010 * t1 + 0.030 * t2, u1, u3, v1);
}

// ── The crossfade's second draw ──
// Inside CB_AUTO_BAND a frame is drawn twice: the 2D tower's variant, and
// over it the volumetric one's at its share (u_xfade). The two programs are
// the same but for the tower — its turrets, and how the anvil's plate is laid
// over them — so wherever neither can stand the second draw only repeats the
// first, pixel for pixel, at the whole cost of a frame. There it is dropped,
// wherever that is certain from the storm's own gates, read as the tower's
// block reads them and with a margin for the rounding of reading them twice:
// no storm at all, or none that can stand here (cbCanStand), or no plate
// within reach and the thrust's mass under the 0.20 below which no turret
// is read and the skyline is nothing. The rest of the sky the tower's block
// itself rules out, where its gate fails (see there). Under the towers'
// bases and between them that is a third of a framed shot, and a frame in
// the band, some twenty milliseconds where either tower alone is eight to
// eleven (an M2 Max, 1080p), came out a tenth shorter for it; what it still
// costs is the two towers' own pixels, each drawn by its own program.
//
// Dropped by writing nothing over it: the draw is blended by the alpha it
// writes (the share, or 0 here) rather than by a constant, since a discard
// anywhere in the program cost every frame the volumetric tower draws, in
// the band or not, some 3-5% — the GPU runs a program that may discard a
// pixel in a slower mode. So it is only the one-pass draw that drops pixels
// (mode 0): the split's cloud stack is drawn into its own target without a
// blend, where a pixel left alone would have to be discarded
bool cbXfadeSkip(vec3 rd, float gloom) {
  if (u_low.w * (1.0 - gloom * 0.6) < 0.0009) return true;
  float cbS = cbScale(u_cbFeat.z);
  float ceilN = 0.44 + 0.11 * max(u_low.w, 0.30) * (1.0 - gloom * 0.6);
  if (cbPlateReach(rd, cbS, ceilN)) return false;
  if (!cbCanStand(rd, cbS, ceilN)) return true;
  float azw = atan(rd.x, rd.z) + u_windOff * 0.15;
  return cbMass(azw) < 0.195;
}
#endif

// The anvil's plate, where the view ray crosses a level plane at the
// tropopause (X; the plane at height 1 and the eye under its middle).
//
// The towers are read as standing round a ring of radius D on that plane —
// the distance at which a top at height 1 sits at the elevation the
// cylinder puts it at — one per turret (turretRow's own cells, read the
// same way, so a plate only ever spreads from a turret that is there to
// feed it). Every turret that reached the ceiling spreads a plate: out
// round its head a little, and downwind of it for two or three times the
// tower's width, widening as it goes. Which turrets can reach X is a
// question of where the upwind line through X crosses the ring, so only
// the few turrets either side of the crossing are read.
//
// The plate is laid out in the plane, so it takes the plane's perspective:
// side-on a band drooping a little as its far end recedes, a sheet
// reaching up over the eye from a tower upwind, its underside in view. In
// one respect it is not: its depth along the line of sight is counted
// four times over. Taken at its true depth a plate twice a tower's width,
// seen from under thirty degrees, is a ceiling a quarter of the sky deep,
// where what the eye knows from photographs (taken from much further off)
// is a thin flat band; the cylinder the towers stand on keeps them at
// their angular size the same way.
//
// What it covers and how dense it is are kept apart. Read as one, the
// plate's far end thinned by narrowing — the cross-section's edge closing
// in on its middle as the density fell — and every plume ended in a point:
// a grey cigar laid across the sky, the tower that fed it often out of the
// frame. A plume does not narrow as it runs out; it fans out and thins, a
// veil of ice the sky shows through, so the cover keeps its width to the
// end and only the density falls.
//   x  how much of the plate's cross-section the ray is inside, 0..1
//   y  how far downwind of its turret X is
//   z  how dense the plate is there, as a share of its thickness over its
//      tower: thinning downwind, and to nothing past its reach
//   w  where across the band the ray is: < 0 its near edge, toward the
//      top, > 0 its underside, below
// fib is the fibres (anvilFibre), read once by the caller
float anvilFibre(vec2 X) {
  // the upper wind: the way the cirrus drift, toward −x
  vec2 up = vec2(0.9889, 0.1483);
  float b = dot(X, up);
  float l = dot(X, vec2(-up.y, up.x));
  // Fibrous: the ice is drawn out into strands along the wind, so the
  // noise runs long along it and fine across it, and it carries the
  // leading edge out in fingers rather than a clean front
  return vnoise(vec2(l * 11.0, b * 0.8 - u_evo * 0.04) + 5.0) * 0.62
       + vnoise(vec2(l * 27.0, b * 1.9 - u_evo * 0.07) + 9.0) * 0.38;
}
vec4 anvilPlate(vec2 X, float tE, float D, float gain, float L, float th0, float fib, float sc,
                out float orphan) {
  vec2 up = vec2(0.9889, 0.1483);
  float b = dot(X, up);
  float l = dot(X, vec2(-up.y, up.x));
  // and the plate's margins billow where they meet the sky, rather than
  // running ruled along the wind
  float bil = vnoise(X * 4.3 + vec2(11.0, u_evo * 0.05)) - 0.5;
  vec4 best = vec4(0.0);
  float orph = 0.0;
  vec2 rh = X / max(length(X), 1e-3);
  vec2 tg = vec2(rh.y, -rh.x);
  // where the upwind line crosses the ring; past the ring's edge, the
  // nearest point of it
  float sq = sqrt(max(D * D - l * l, 0.0));
  float N = ${TOWER_TURRETS.toFixed(1)} * sc;
  for (int k = 0; k < 2; k++) {
    float s0 = -b + (k == 0 ? -sq : sq);
    if (s0 > -0.6 && s0 < L * 1.5) {
      vec2 Q = X + s0 * up;
      float cQ = mod(atan(Q.x, Q.y) + u_windOff * 0.15, 6.2831853) * N / 6.2831853;
      float ic = floor(cQ);
      for (int j = -2; j <= 2; j++) {
        // the turret: the same cell, center and thrust turretRow reads
        vec2 aux;
        vec4 tr = rowTurret(ic + float(j), N, 1.0, aux);
        float id = tr.x;
        float h2 = aux.x;
        float cc = tr.y;
        // (how much of a turret its cell holds: the narrow one's is less)
        float rcz = id > floor(N) - 0.5 ? smoothstep(0.0, 0.6, fract(N)) : 1.0;
        float ak = cc * 6.2831853 / N;
        // (faded out toward the ends of the window read, or where the
        // window moves on a turret would drop out of it at a stroke and
        // cut a seam through its plate)
        float winC = 1.0 - smoothstep(1.4, 2.4, abs(cc - cQ));
        // Where its plume lies, before anything says whether it feeds one:
        // most of the turrets read lie nowhere near X, and their thrust
        // need not be looked up at all
        float aw = ak - u_windOff * 0.15;
        vec2 T = vec2(sin(aw), cos(aw)) * D;
        vec2 rel = X - T;
        // downwind of the turret, and to the side of its plume: across
        // the line of sight, and along it (counted four times, above)
        float s = -dot(rel, up);
        vec2 lat = rel + s * up;
        float la = dot(lat, tg);
        float lr = dot(lat, rh);
        float sp = max(s, 0.0);
        // as wide as the turret's head where it leaves it, and fanning
        // out downwind
        float wA = (0.26 + 0.08 * h2) + 0.50 * sp;
        // thickest over the turret, and thinning from the moment it
        // spreads: the ice that fans out is the same ice over more sky.
        // Kept a sheet the sky does not show through most of the way
        // out, a plate overhead was a flat grey ceiling across the frame
        float thf = 1.0 - 0.82 * smoothstep(0.0, 0.85 * L, s);
        // (along the line of sight it fans out less: seen side-on the
        // fan is a band that lengthens as it goes, and if it deepened as
        // fast it came out a grey wedge across the top of the frame)
        float wR = (wA - 0.25 * sp) * 0.30 + 0.6 * th0 * thf / tE;
        // the margins billow near the root and are drawn out into
        // strands further on: never a ruled edge along the wind
        float q = length(vec2(la / wA, lr / wR)) - bil * 0.55 * smoothstep(0.0, 0.5, sp)
                - (fib - 0.5) * 0.50 * smoothstep(0.1 * L, 0.6 * L, sp);
        // The plume's cover below is nothing upwind of its root, past its
        // reach or out past its margins, however the turret lives: the
        // root drifts only downwind when it is cut loose, the reach is
        // longest for a plate that is not young, and a loose plate's
        // margins move by at most |fib − 0.5| · 0.6
        float reachM = L * (0.85 + 0.30 * fib) * (0.85 + 0.30 * h2);
        if (winC * rcz > 0.0 && s > -0.10 - wA && s < reachM * 1.12
            && q - abs(fib - 0.5) * 0.6 < 1.05) {
          // (the turret's own thrust, as the CPU read it: see turretThrust)
          vec2 thr = turretThrust(id);
          float riseC = pow(max(thr.x - 0.42, 0.0) * 4.6, 1.5) * gain;
          // ── The anvil's life ──
          // and where it stood a while ago (CB_LAG). A turret that reaches
          // the tropopause feeds a plate; one that has only just got there
          // has spread it a little way, one that has stood there a while
          // the whole way. Once the turret sinks the plate is cut loose —
          // an orphan anvil — and drifts on downwind of where it stood, a
          // thin fibrous sheet, until the last of it is gone with the
          // reading from the past
          float riseP = pow(max(thr.y - 0.42, 0.0) * 4.6, 1.5) * gain;
          float fN = smoothstep(1.7, 2.3, riseC), fP = smoothstep(1.7, 2.3, riseP);
          float cut = fP * (1.0 - fN);
          float young = fN * (1.0 - fP);
          float feedC = sqrt(max(fN, fP)) * winC * rcz;
          if (feedC > 0.01) {
            float reach = L * (0.85 + 0.30 * fib) * (0.85 + 0.30 * h2) * (1.0 - 0.55 * young);
            // (cut loose, its root has drifted off downwind of the turret)
            float cov = feedC * smoothstep(-0.10 - wA, -0.02, s - cut * 0.35 * L) * (1.0 - smoothstep(0.35, 1.05, q + cut * (fib - 0.5) * 0.6))
                      * (1.0 - smoothstep(reach * 0.95, reach * 1.12, s));
            float dn = thf * (1.0 - smoothstep(0.55 * reach, reach * 1.1, s)) * (1.0 - 0.6 * cut);
            // neighbors' plates are one plate: summed, not the thickest of
            // them, or each turret's shows as a pleat of its own
            best += vec4(cov, cov * s, cov * dn, cov * lr / wR);
            orph += cov * cut;
          }
        }
      }
    }
  }
  float sum = max(best.x, 1e-4);
  orphan = orph / sum;
  return vec4(min(best.x, 1.0), best.y / sum, best.z / sum, best.w / sum);
}
#endif
`;
