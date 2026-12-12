// GLSL for sky.ts. The order of the interpolations there defines the shader.

export const SNOWFLAKES = `
#ifdef FEAT_SNOW
// ── Snowflakes ──
// One flake, as the pixel at f in the flake's cell sees it: x how much of
// the pixel it covers, y that times how light it is. A cell is square on the
// sky, with the flake's way down it along y.
//   ch     the cell's hash seed, and want how surely it holds a flake (0..1)
//   k      x its largest radius in cells, y how much it sways and how lobed
//          it is (the flakes near enough to see the shape of; 0 for the
//          rest), z how soft its edge (the inner radius over the outer), w
//          the least radius a pixel can hold
//   drawn  how far it is drawn out along its way
vec2 snowFlake(vec2 f, vec2 ch, float want, vec4 k, float drawn) {
  // one hash a flake: whether it is there, and where in its cell
  vec3 hv = hash32(ch);
  float pick = hv.z - (1.0 - want);
  if (pick < 0.0) return vec2(0.0);
  // kept in from the cell's faces, where it fades (below)
  vec2 q = f - (0.2 + 0.6 * hv.xy);
  // of every size up to the layer's largest, which is where the layer
  // before's begin; and drawn out no longer than its cell (a gale's streaks
  // are a cell long, and fade at its faces)
  float size = mix(0.50, 1.0, min(pick / want, 1.0));
  float rad0 = min(k.x * size, 0.45 / drawn);
  float rad = max(rad0, k.w);
  // (as far as any of it can reach: its length, its lobes, its sway)
  float reach = rad * drawn * 1.13 + 0.08 * k.y;
  if (dot(q, q) > reach * reach) return vec2(0.0);
  // from here on, only the pixels a flake is on or beside
  vec3 hs = hash32(ch + 5.3);
  if (k.y > 0.0) {
    // it sways from side to side as it comes down, each at its own pace
    float ph = u_time * (0.9 + 1.5 * hs.x) + hs.y * 6.2832;
    q += vec2(sin(ph), 0.35 * cos(ph * 0.73 + hs.z * 6.2832)) * (0.08 * k.y);
  }
  // and turns over, so its width comes and goes
  float th = hs.z * 6.2832 + u_time * (hs.y - 0.5) * 2.6;
  vec2 turn = vec2(cos(th), sin(th));
  q.y /= drawn;
  // no flake is round: each has a longer way and a shorter
  vec2 qr = vec2(turn.x * q.x + turn.y * q.y, (turn.x * q.y - turn.y * q.x) * (1.0 + 0.5 * hs.x));
  float d = length(qr);
  // the near ones are clumps of crystals, with lobes to them
  float edge = rad * (1.0 + 0.12 * k.y * (qr.x * qr.x * qr.x - 3.0 * qr.x * qr.y * qr.y) / (d * d * d + 1e-7));
  // A flake widened to fill a pixel is as soft as it was widened: a hard dot
  // a pixel or two across is on one pixel and then between two as it comes
  // down, and twinkles
  float a = smoothstep(edge, edge * k.z * (rad0 / rad), d);
  // fainter by what it was widened, and by a third of what it was drawn
  // out; coming in softly as the fall thickens
  a *= (rad0 * rad0) / (rad * rad) * mix(1.0, 1.0 / drawn, 0.3) * smoothstep(0.0, 0.06, pick);
  // A pixel only looks in the cell it is in, so a flake lying across a
  // cell's face is not all there. Cut off square it showed, on a round
  // flake; these fade toward the face instead, and a flake that has lost a
  // side to it is one more shape among shapes that are all different
  vec2 e = min(f, 1.0 - f);
  a *= smoothstep(0.0, 0.07, min(e.x, e.y));
  return vec2(a, a * (0.88 + 0.26 * hs.y));
}

// A layer of them: the flakes of one distance, all of about a size and a
// speed. Its cells are n to the turn round the axis the snow comes down, a
// whole number, so there is no seam.
//   g    this ray's place in the layer's lattice, kk the layer
//   run  how far the layer has come, in cells
//   on   how many flakes a cell holds, up to two
vec2 snowLayer(vec2 g, float n, float run, float kk, float on, vec4 k, float drawn) {
  float y = g.y - run;
  float row = floor(y);
  // shift each row of cells round the axis. Without this the lattice shows
  // straight through as lanes the flakes come down
  float x = g.x + hash21(row * 1.37 + kk * 13.0).x * 4.0;
  float col = floor(x);
  vec2 f = vec2(x - col, y - row);
  vec2 ch = vec2(mod(col, n), row) + kk * vec2(37.1, 91.7);
  vec2 c = snowFlake(f, ch, min(on, 1.0), k, drawn);
  // (a cell's second flake, where the fall is that thick)
  if (on > 1.0) c += snowFlake(f, ch + vec2(19.7, 53.1), on - 1.0, k, drawn);
  return c;
}
#endif
`;

export const PRECIPITATION = `
  // ── Rain ──
  // Rain is seen as depth more than as drops: a few long faint streaks close
  // by, coming down fast; shorter, finer, slower ones behind them, more and
  // more of them; and past those the rain that cannot be made out, which is
  // a greying of the view, deeper the lower one looks and where a heavier
  // curtain of it is passing.
  //
  // Laid out along the view ray, not the screen: columns stand at fixed
  // azimuths and the drops run down in elevation, so turning the camera
  // carries the rain with the sky instead of leaving it pasted on the glass.
  // A column of constant azimuth is exactly how a vertical line projects, so
  // looking up, the streaks converge on the zenith the way real rain does.
  // In a wind the drops still fall along parallel lines, only leaning ones,
  // and those converge on the point upwind that the rain comes from: so the
  // azimuths and elevations are taken about that point instead of the zenith.
  //
  // The scales are per radian of view — the default framing shows about
  // FALL_REF radians top to bottom — so zooming in magnifies the rain with the sky.
#ifdef FEAT_RAIN
  if (u_rain > 0.001) {
    // Ordinary rain falls nearly vertical; only high wind slants it
    // strongly, to some fifty degrees. The wind blows to the west, as it
    // does on the clouds and the snow, so the rain comes from the east of overhead
    float lean = atan(mix(0.06, 1.2, smoothstep(0.3, 1.0, u_wind)));
    vec3 from = vec3(sin(lean), cos(lean), 0.0);
    float fromY = dot(rd, from);
    // (with no lean these are az, which grows to the right on screen, and el)
    float rAz = atan(rd.x * from.y - rd.y * from.x, rd.z);
    float rEl = asin(clamp(fromY, -1.0, 1.0));
    float cosEl = sqrt(max(0.0, 1.0 - fromY * fromY));
    // heavier and lighter curtains of it, drifting across
    float sheet = vnoise(vec2(rAz * 2.6 + u_time * 0.13, rEl * 0.8 + u_time * 0.35));

    // the rain past making out
    float low = 1.0 - smoothstep(-0.05, 0.60, rd.y);
    float mist = min(u_rain * u_rain * (0.10 + 0.50 * low) * (0.60 + 0.80 * sheet), 0.85);
    disp = mix(disp, mix(vec3(0.12, 0.13, 0.16), vec3(0.60, 0.64, 0.70), dayF), mist);

    if (u_fall > 0.001) {
      float rain = 0.0;
      // four layers, near to far: the columns across a view's height, the
      // drops down it, how fast they come (in drops), how much of a drop's
      // spacing its streak fills, and how wide it is in pixels
      float colsV = 60.0, dropsV = 1.2, speed = 2.6, len = 0.45, wide = 2.2;
      float pxA = PX_ANGLE(rd);
      for (int i = 0; i < 4; i++) {
        float fi = float(i);
        float far = fi / 3.0;
        // a whole number of columns around the horizon, so there is no seam where
        // the azimuth wraps. That is due south — the middle of the default framing
        // — and with a whole number the wrap shifts gx by exactly cols, which the
        // mod below folds back onto the same column
        float cols = floor(6.2831853 / FALL_REF * colsV);
        float gx = rAz / 6.2831853 * cols;
        float colId = mod(floor(gx), cols) + fi * 57.0;
        // every column at its own pace
        vec2 hc = hash21(colId * 1.37 + fi * 91.0);
        float cyc = rEl / FALL_REF * dropsV + u_time * speed * (0.8 + 0.4 * hc.x) + hc.y * 13.0;
        float drop = fract(cyc);
        // and every drop down it its own: there or not, to one side of the
        // column or the other, longer or shorter, brighter or fainter
        vec2 hp = hash21(colId * 2.71 + floor(cyc) * 7.31 + fi * 3.1);
        // (never much over half the drops a column has room for: fuller than
        // that, the streaks down a column join up into a dotted line)
        float there = step(1.0 - min((0.10 + 0.72 * u_rain) * mix(0.55, 1.0, far), 0.55), hp.x);
        // columns crowd together by 1/cos(elevation) on screen as they converge
        // upward; keep that fraction of them so the density on screen holds
        there *= step(fract(hc.x * 23.7 + hc.y * 5.1), cosEl);
        // the thread, at a steady width on screen however narrow the column
        // has become, and never finer than a pixel
        float colA = 6.2831853 / cols * max(cosEl, 0.3);
        float hw = max(wide * (0.86 / 720.0), pxA) * 0.5 / colA;
        float x = abs(fract(gx) - 0.5 - (hp.y - 0.5) * (1.0 - 2.0 * hw));
        float line = smoothstep(hw, hw * 0.15, x);
        float l = len * (0.6 + 0.8 * fract(hp.x * 17.3));
        // bright at its head and trailing off behind
        float streak = smoothstep(l, 0.0, drop) * smoothstep(0.0, 0.012, drop);
        // the near streaks are faint for their size, the far ones thin and
        // thicken with the curtains
        rain += there * line * streak * mix(0.40, 0.80, far) * (0.35 + 1.0 * fract(hp.y * 31.7))
              * mix(1.0, 0.5 + sheet, far);
        colsV *= 1.9; dropsV *= 1.6; speed *= 1.28; len *= 0.85; wide *= 0.78;
      }
      // A drop shows the sky above it: lighter than a dark cloud behind it,
      // a glint at night — and against a sky brighter than itself, a shade darker.
      // (The last of a rain that is stopping fades: there is a tenth of the
      // streaks at any amount, and they would go out between two frames)
      vec3 glint = mix(vec3(0.26, 0.29, 0.36), vec3(0.80, 0.84, 0.90), dayF);
      float over = smoothstep(-0.06, 0.06, dot(disp - glint, vec3(0.30, 0.59, 0.11)));
      disp = mix(disp, mix(max(glint, disp), disp * 0.84, over), clamp(rain, 0.0, 1.0) * (0.28 + 0.32 * u_rain) * smoothstep(0.0, 0.02, u_rain) * u_fall);
    }
  }
#endif

  // ── Snow ──
  // What reads as snow to the eye is not white discs coming down at an even
  // pace. It is flakes of every size at once, each a little different in
  // shape and in how light it is, swaying as they fall and swung about
  // together by the air; and behind them the snow that is too far off to
  // make out, which is only a whitening of the view, deeper the lower one
  // looks and where a thicker fall is passing.
  //
  // So the whitening goes on first and the flakes over it: laid on after
  // them, as it was, it took half their contrast with it.
  //
  // The flakes are in layers by distance, and a flake once there stays: it
  // comes down the sky from the point the snow comes from to the point it is
  // going to and is in view all the way. They used to live in a thin shell
  // of a lattice round the eye, which a flake moving along the ray left: off
  // the middle of the frame the small ones were there for a tenth of a
  // second, and the fall flickered.
  //
  // Seen from inside, snow that all moves one way comes out of one point of
  // the sky and goes into the point opposite, along the great circles
  // between (straight lines in the frame). So each layer is a lattice in the
  // longitude round that axis and the Mercator latitude along it, which
  // keeps its cells square everywhere, smaller toward the two points as the
  // snow there is further off. A flake moves down its column and nowhere
  // else; u_snowRun is how far, integrated on the CPU (snowVelocity).
#ifdef FEAT_SNOW
  if (u_snow > 0.001) {
    // A slow field over the whole sky, read about the zenith so that it has
    // no seam: two of its values push the air about (below), and one says
    // where the fall is thick. The wind carries it across
    vec2 sq = rd.xz / (1.0 + max(rd.y, -0.4));
    // (a broad sway: the whole fall leaning one way and then the other, like a curtain)
    vec2 gp = sq * 2.0 + vec2(u_time * 0.45, u_time * 0.12);
    float airA = vnoise(gp) - 0.5;
    float airB = vnoise(gp * 1.13 + vec2(31.7, 11.3)) - 0.5;
    float squall = vnoise(sq * 1.3 + vec2(u_time * 0.045 + 5.0, 2.0 - u_time * 0.011));

    // the snow past making out: more of it along a low look, and in a squall.
    // a snowy sky is bright grey, unlike a rain cloud, so it lifts the view
    float low = 1.0 - smoothstep(-0.05, 0.60, rd.y);
    // (thicker than in proportion as the fall gets heavy: a blizzard is white overhead too)
    float depth = u_snow * (0.30 + 0.45 * u_snow * u_snow + (1.2 + 0.6 * u_snow) * low);
    float veil = min(1.0 - exp(-depth * (0.60 + 0.80 * squall)), 0.95);
    vec3 whiteout = mix(vec3(0.28, 0.30, 0.34), vec3(0.92, 0.93, 0.95), dayF);
    disp = mix(disp, whiteout, veil);

    if (u_fall > 0.001) {
      // where this ray is about the snow's way: how far round it, and how far
      // along (the wind blows along X, so the axis has no Z to it)
      float speed = length(u_snowVel);
      vec3 vd = u_snowVel / speed;
      float along = clamp(dot(rd, vd), -0.9998, 0.9998);
      float off = sqrt(1.0 - along * along);
      vec2 mp = vec2(atan(rd.x * vd.y - rd.y * vd.x, rd.z),
                     0.5 * log((1.0 + along) / (1.0 - along))) / 6.2831853;
      // Toward the two points every layer's flakes are further off, smaller
      // and slower, each layer 0.66 of the one before: so that many layers
      // further in, a nearer layer takes each one's place, and the snow looks
      // the same whichever way one turns. lodF is how far along the change
      // is. Four times and no more (a cell would be a wedge of the sky): in
      // the last few degrees the flakes only dwindle into the point
      float lod = 0.5 - 2.4067 * log(off);
      float lodI = min(floor(lod), 4.0), lodF = lod - lodI;
      // how fast the flakes cross the view against a calm fall: the eye draws
      // a fast flake out along its path, a little in still air and into a
      // streak in a gale
      float across = speed * pow(off, 0.4);
      float drawn = 1.0 + 0.20 * across + 0.90 * max(across - 1.15, 0.0);
      // A flake is lit by the whole sky and the ground: white, a little
      // greyer from below. It is the sky behind it that changes — a flake
      // shows light against a dark cloud and dim against a bright gap
      vec3 tone = mix(vec3(0.52, 0.55, 0.62), vec3(0.97, 0.98, 1.0), dayF)
                * mix(1.0, 0.92, smoothstep(0.02, 0.80, rd.y));

      // Six layers, each two thirds the size of the one before and four
      // fifths as fast, from the flakes at arm's length to the last that can
      // be told apart; a heavy fall's flakes clump, and are larger. The
      // three near ones are large enough to see the shape of. There are far
      // more of the far ones: two to a cell, in the heaviest falls
      vec2 acc = vec2(0.0);
      float cols = 84.0 * pow(1.5152, -lodI);
      float vA = 0.34 * pow(0.78, -lodI);
      // a pixel, in turns of the lattice
      float px = PX_ANGLE(rd) / (6.2831853 * off);
      // a flake's radius is at most a fifth of its cell
      float radius = 0.20 * mix(0.70, 1.0, u_snow);
      // how many cells hold a flake, before each layer's share
      float fill = (0.08 + 0.90 * u_snow + u_snow * u_snow * u_snow) * mix(1.30, 0.65, u_snow);
      // the air swings the near flakes further, as everything of theirs is larger
      float swing = (0.14 + 0.08 * u_wind) / 6.2831853;
      // right at the two points there is nothing to draw
      float open = smoothstep(0.02, 0.05, off);
      for (int i = 0; i < 6; i++) {
        // which layer this is, and where it stands among the six just here
        float kk = float(i) - lodI;
        float at = float(i) + lodF;
        float far = clamp((at - 0.5) * 0.2, 0.0, 1.0);
        float n = floor(cols + 0.5);
        float cellPx = px * n;
        // the nearest comes in and the furthest goes as they change places;
        // and a layer whose cells are a few pixels across is not drawn at all
        // (a smaller frame shows fewer of the far flakes, not a shimmer of them)
        float wt = smoothstep(0.0, 0.5, at) * smoothstep(6.0, 5.5, at) * smoothstep(0.26, 0.12, cellPx) * open;
        if (wt > 0.0) {
          // the air's push: each layer takes its own mix of the two, so that
          // the near snow swings one way while the far swings another
          float cs = cos(kk * 1.9), sn = sin(kk * 1.9);
          vec2 g = mp * n + kk * vec2(0.37, 0.61)
                 + vec2(airA * cs + airB * sn, 0.35 * (airB * cs - airA * sn)) * (swing * vA * n);
          float shape = i < 3 ? 1.0 - smoothstep(2.0, 3.0, at) : 0.0;
          // never finer than the pixels can hold: a flake under one is drawn
          // wider and that much fainter, where it used to flicker like grain
          vec4 k = vec4(radius, shape, mix(0.30, 0.65, far), min(1.1 * cellPx, 0.20));
          float on = min(fill * mix(0.22, 1.0, sqrt(far)), 1.0 + smoothstep(2.5, 3.5, at));
          // the far ones thin and thicken with the squalls
          wt *= mix(0.95, 0.85, far) * mix(1.0, 0.55 + 0.90 * squall, far);
          acc += snowLayer(g, n, u_snowRun * vA * n / 6.2831853, kk, on, k, drawn) * wt;
        }
        cols *= 1.5152;
        vA *= 0.78;
      }
      float cov = acc.x, lum = acc.y;
      vec3 flake = tone * (lum / max(cov, 1e-4));
      // toward a sun that is out, they catch its light
      flake += cloudSun * (0.30 * sunVis * dayF * exp(-sunAng * 2.5));
      disp = mix(disp, flake, clamp(cov, 0.0, 1.0) * 0.92 * smoothstep(0.0, 0.06, u_snow) * u_fall);
    }
  }
#endif

  // back to linear light for the flash, which adds
  sky = L(disp);

  // lightning's glow reflected across the whole sky
  sky += flash * L(vec3(0.85, 0.9, 1.1)) * (0.18 + 0.3 * (1.0 - h)) * FLASH_LUM;
  // the blue-white of a flash already runs past 1.0 and gets clipped; in P3 more
  // of it survives. Claimed at the glow's own weight, so it covers the whole sky
  // during a flash and nothing between flashes
  wide = max(wide, clamp(flash * (0.18 + 0.3 * (1.0 - h)), 0.0, 1.0) * 0.7);

#ifdef FEAT_BOLT
  // ── The bolt ──
  // The flash lights the clouds from inside; now and then the channel itself
  // shows beneath the base — a crooked line down to the horizon with a fork
  // off it, there for a few frames and gone, a white-violet core in a blue
  // glow, flickering as the return strokes follow. Drawn in ray space at a
  // fixed azimuth, so it stands in the sky as the view swings, and after the
  // clouds, which it hangs below. Every other slot or so; the rest are the
  // sheet lightning the flash alone is
  if (flash > 0.0 && ltPh < 0.10 && hash11(ltCell * 3.3) > 0.4) {
    float azB = hash11(ltCell * 5.9) * 6.2831853;           // where it strikes
    float top = 0.18 + hash11(ltCell * 7.1) * 0.25;         // the base it comes out of
    float dAz = az - azB;
    dAz -= 6.2831853 * floor(dAz / 6.2831853 + 0.5);        // the short way round
    // the channel wanders as it comes down: three octaves along the elevation
    float wob = (vnoise(vec2(el * 9.0, ltCell)) - 0.5) * 0.12
              + (vnoise(vec2(el * 31.0, ltCell + 7.0)) - 0.5) * 0.04
              + (vnoise(vec2(el * 90.0, ltCell + 13.0)) - 0.5) * 0.015;
    float dx = (dAz - wob) * sqrt(max(1.0 - rd.y * rd.y, 0.0));   // across it, in sky radians
    float span = smoothstep(top + 0.02, top - 0.04, el) * smoothstep(-0.01, 0.02, el);
    float core = exp(-dx * dx / 0.000004) * span;
    float glow = exp(-abs(dx) * 60.0) * span;
    // a fork leaving the channel partway down, leaning off to one side
    float forkAt = top * (0.35 + 0.4 * hash11(ltCell * 11.3));
    float lean = (hash11(ltCell * 2.7) - 0.5) * 2.0;
    float fdx = dx - (forkAt - el) * lean;
    float below = step(el, forkAt);
    float fork = (exp(-fdx * fdx / 0.000003) * 0.8 + exp(-abs(fdx) * 90.0) * 0.5)
               * smoothstep(forkAt - 0.14, forkAt - 0.02, el) * below * span;
    float strobe = 0.55 + 0.45 * step(0.5, fract(ltPh * 60.0 + ltCell));
    vec3 bolt = (L(vec3(0.95, 0.90, 1.0)) * (core + fork)
               + L(vec3(0.55, 0.60, 1.0)) * glow * 0.25) * strobe * FLASH_LUM * 1.5;
    sky += bolt;
    wide = max(wide, min(core + fork, 1.0) * 0.5);
  }
#endif

#ifdef FEAT_RAINBOW
  // ── Rainbow ──
  // Sunlight sent back by the raindrops: a ring 42° from the point opposite
  // the sun, red on the outside, and a fainter second ring outside it with
  // the colors reversed; between the two the air sends back less and the
  // sky is a shade darker — Alexander's band. Needs the rain and the sun at
  // once, so a downpour under a full deck shows none; a shower with the sun
  // out behind the camera is the sky it was made for. Drawn after the
  // clouds: the rain falls beneath them
  if (u_rain > 0.01 && sunVis > 0.0) {
    float ang = acos(clamp(-dot(rd, sunDir), -1.0, 1.0));
    // a light shower is bow enough; what the gloom took from the sun's disc
    // it takes from the bow only in part — a bow stands against dark rain
    float amt = smoothstep(0.03, 0.25, u_rain) * sqrt(sunVis) * smoothstep(-0.02, 0.06, rd.y);
    float deg = ang * 57.2958;
    if (deg > 25.0 && deg < 64.0) {
      // A bow is only where there are drops in the sunlight, and a shower is
      // never an even curtain: it comes and goes along the arc, and is most
      // often strongest low down, in front of the rain, fading as the arc
      // climbs into the drier air above
      float along = fbm2(rd.xz * 2.2 + vec2(rd.y * 3.1, 7.3) + u_evo * 0.04);
      amt *= smoothstep(0.25, 0.65, along) * mix(1.0, 0.35, smoothstep(0.05, 0.65, rd.y));
      vec3 bows = bowLight(deg);
      // the colors are light added to the sky, and never pure: the drops
      // span sizes, and the sun is half a degree across
      float lum = dot(bows, vec3(0.2126, 0.7152, 0.0722));
      bows = mix(vec3(lum), bows, 0.72);
      float dark = smoothstep(0.73, 0.76, ang) * smoothstep(0.90, 0.87, ang);
      sky *= 1.0 - dark * amt * 0.12;
      // already linear: the colors are mixed as light, not as paint
      sky += bows * amt * 0.8;
      // how far the light strays from white is what needs the wide gamut
      float chroma = max(bows.r, max(bows.g, bows.b)) - min(bows.r, min(bows.g, bows.b));
      wide = max(wide, min(chroma * 3.0, 1.0) * amt * 0.6);
    }
  }
#endif
`;
