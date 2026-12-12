// GLSL for sky.ts. The order of the interpolations there defines the shader.
import { SKIRT_TURRETS, TOWER_TURRETS } from '../storm.js';

export const THUNDERHEAD_LAYER = `
  // ── Cumulonimbus Cb (thunderhead) ──
  //
  // "Pick one height per azimuth, fill below it" — a 1D height profile — can
  // only ever produce a triangular hill. It can't give cauliflower-shaped
  // round bulges, or lateral overhang. Solve it as a 2D field over azimuth
  // and elevation instead.
  //
  // To connect around the full azimuth loop, embed a cylindrical surface
  // ("radius = height") as a 2D noise field. Higher up, the circumference is
  // longer so the mass also spreads wider — which happens to match how a
  // real tower actually spreads.
  float cbAmt = u_low.w * (1.0 - gloom * 0.6);
  // how much of this pixel the tower covers — later layers use it to avoid
  // dragging their translucent fringes across the bright mass
  float cbMask = 0.0;
  // and what it shows there, and how far it stands against the sun (its
  // backT): a small cloud drawn in front of it takes its tone from these
  vec3 cbCol = vec3(0.0);
  float cbBack = 0.0;
  // (a sky with no tower in it is compiled without any of this — see
  // FEATURE.CB — and the layers below see an empty cbMask)
#ifdef FEAT_CB
  // (and only where it can stand at all: see cbCanStand)
  if (cbAmt > 0.001 && stack
      && cbCanStand(rd, cbScale(u_cbFeat.z), 0.44 + 0.11 * max(u_low.w, 0.30) * (1.0 - gloom * 0.6))) {
    // how much of the storm stands (see cbLive, and the skyline below)
    float stand = cbLive();
    // and how big a storm it is. The towers' thrust grows with the amount,
    // but only over the amounts a storm is drawn at: below a third it is
    // held there, and what is left of the amount says how much of that
    // storm still stands (stand). Raised by the amount right down to
    // nothing, the thrust let each tower fall under its cut at an amount of
    // its own, a weak one at a tenth and a strong one not until the gate —
    // and an eased amount crosses a tenth in a second or two: a tower that
    // collapsed while its neighbor stood whole, then went at a stroke
    cbAmt = max(u_low.w, 0.30) * (1.0 - gloom * 0.6);
    float azw = az + u_windOff * 0.15;
    vec2 dirc = vec2(sin(azw), cos(azw));
    // ── How far off it stands ──
    // The storm's distance is how much of the sky it takes: nearer, the
    // same towers stand taller and wider; further, smaller, the base sunk
    // toward the horizon. Everything below reasons in the sky the storm
    // fills from the middle distance it was drawn at — elevations
    // stretched by cbS (ty is the view ray's height there), azimuths by
    // reading the noise round the horizon cbS times as finely — and only
    // what is seen through the air (the haze, the anvil's plane, the
    // lining against the sun) goes back to the real sky. At the middle
    // distance cbS is 1 and nothing moves
    float cbS = cbScale(u_cbFeat.z);
    float ty = sin(clamp(asin(clamp(rd.y, -1.0, 1.0)) * cbS, -1.5707, 1.5707));
    // "2–3 towers across the whole sky" is a fine distribution. A large
    // radius adds features along the circumference and produces a forest of
    // small towers, so pull this one at a deliberately low frequency only.
    // this also sets a tower's width-to-height proportion: at 1.4 the towers
    // come out as narrow totem-pole pillars — a real cumulonimbus is a
    // mountain about as wide as it is tall
    vec2 acir = dirc * (0.85 * cbS);
    // the noise must advance the same amount vertically as horizontally *on
    // screen*, or every stroke of texture stretches vertically. Per screen
    // radian, azimuth advances the noise by r/cosθ but elevation only by
    // r'·cosθ (rd.y = sinθ) — so isotropy needs r'/r = 1/cos²θ = 1/(1−rd.y²),
    // whose solution is r = r0·√((1+y)/(1−y)). Anything less (linear,
    // exponential) leaves a residual 1/cos²θ vertical smear that reads as
    // the cloud being painted with a vertical brush
    // (in the real sky's elevation, scaled as a whole: the map from the
    // sphere stays conformal, so a lobe stays round however near the storm)
    vec2 cyl = dirc * (2.6 * cbS * sqrt((1.0 + rd.y) / max(1.0 - rd.y, 0.045)));

    // which azimuth a tower stands at. Keep the cutoff high for a "stands
    // here and there" distribution (too low connects into a band along the horizon).
    // growth/decay rides on the integrated offset u_evo, not u_time —
    // that lets growth speed be set externally (via StateAnimator's evo
    // speed), and keeps the phase from jumping when the weather changes
    float mass = cbMass(azw);
    // fbm maxima are sometimes knife-ridges crossing the azimuth circle at a
    // steep angle. Raised to a height they become tall needle towers — the
    // most common failure shape. Erode narrow peaks morphologically: clamp
    // to the taller of the two neighbors, which shaves any peak thinner
    // than ~2×0.08 rad and leaves broad mountains untouched
    //
    // The rings are read on the CPU, once a frame round the whole sky, and
    // the eroded thrust is looked up beside the thrust itself (stormProfile)
    float massE = cbProfile(azw, 1.0).x;
    // the tower's thrust. Whether this is peaked or not decides how boxy it looks.
    // left as a gentle hill, a wide range of azimuths reach the same height
    // and the top becomes a flat slab.
    // peaking it makes height drop off sharply across azimuth, so it can
    // stay tall while still narrowing upward
    float env = pow(max(massE - 0.42, 0.0) * 4.6, 1.5);
    // the tropopause. Give it a slight undulation across azimuth (perfectly
    // flat reads as a slab cutting across the sky).
    // if a tower grows past this, its top gets sliced perfectly flat and
    // reads as a slab. Leave the roundness to the tower's own tapering, and
    // place the tropopause at the height "only the tallest tower's tip reaches"
    //
    // A quarter to a third of the way up the sky: a cumulonimbus is 12 km
    // tall and stands a few tens of kilometres off, and placed higher it
    // read as a column leaning over the eye rather than a mountain on the
    // horizon. ceilN is its height without the undulation, for what must
    // agree across azimuths (the crown's shape, the anvil's plane)
    float ceilN = 0.44 + 0.11 * cbAmt;
    // (the undulation is read only where a tower or its skirt can stand:
    // under a thinner mass nothing below asks where the tropopause is)
    float anvilTop = ceilN;
    if (mass > 0.20) anvilTop += (fbm4(acir * 1.6 + 11.0) - 0.5) * 0.07;

    // The silhouette is decided by one formula: "thrust − height".
    //
    // Multiplying a cut by azimuth (a vertical flank) with a cut by height
    // (a flat ceiling) produces a mesa no matter what noise rides on top. If
    // thrust is a gentle hill across azimuth, subtracting height alone
    // naturally narrows it upward, with the top becoming a parabola — a
    // round head. Making the height term quadratic accelerates the tapering
    // higher up, giving a cumulonimbus with a wide base and a round top.
    float rise = env * (1.05 + 1.35 * cbAmt);
    // how strongly this azimuth's tower feeds an anvil: the same test the
    // plate makes upwind (anvilPlate). Where it does, the ceiling is the
    // plate's top — one level, not the tropopause's undulation, or the
    // column's flat top stood proud of the plate in places and sank under
    // it in others
    float feed = smoothstep(1.7, 2.3, rise) * ANVIL_AMOUNT;
    anvilTop = mix(anvilTop, ceilN, feed);
    // ── The tower's life ──
    // Where the thrust stood a while ago (CB_LAG) against where it stands
    // now says what stage this tower is at. Climbing, it is young: the
    // hard, crisp cauliflower of a towering cumulus, and the anvil comes
    // only once it reaches the tropopause (feed). Sinking, it is dying —
    // the updraft gone out of it — and its lobes slump and go soft as the
    // cloud glaciates and wastes away, while the anvil it fed is cut loose
    // (see anvilPlate). Read off the thrust before the erosion, as the
    // past is: a peak the erosion shaved would read as dying. And faded
    // out toward the thrust's cut, so it ends where the reading does
    // (read below, only where the tower is drawn)
    float decay = 0.0, growth = 0.0;
    // ── The base ──
    // A tower's base is flat: it is the condensation level, one height across
    // the whole cloud, and from tens of kilometres off it sits a few degrees
    // over the horizon. The middle of a tower is nearer than its flanks, so
    // the line bows up a little across it, and a bigger (nearer) tower's
    // stands higher. The same line the rain shafts hang from (see there, and
    // read off the same raw thrust), so a curtain starts where the cloud ends
    float baseY = 0.12 + 0.06 * smoothstep(0.6, 2.0, rise);
    // how far this azimuth's tower reaches (cbShape). Used for shading and
    // the companion forms' attachment height
    float towerTop = cbShape(cbReach(rise), ceilN);
    // ── Backlit ──
    // how far this tower stands between the eye and the sun. Squashed
    // vertically while the sun is low, so a tower over it is dark to the
    // top; a high sun lights the heads from above, and then only what
    // actually crowds the disc is
    // (a sky where no sun can light anything from behind is compiled
    // without any of it, the four below held at nothing — FEATURE.BACKLIT)
#ifdef FEAT_BACKLIT
    float apart = sunApart(rd, sunDir, mix(0.35, 1.0, smoothstep(0.15, 0.60, sunEl)));
    float gateB = backGate(sunDir);
    float back = (1.0 - smoothstep(0.26, 0.60, apart)) * gateB;
#else
    const float back = 0.0, backT = 0.0, backI = 0.0, side = 0.0;
#endif
    // ── Side-lit ──
    // Under a low sun the backlight does not stop at a third of a radian.
    // A tower thirty or forty degrees round from a setting sun still shows
    // the eye mostly its shaded side — the sun is behind it more than
    // beside it — and photographs of one are all contrast: the flank
    // toward the sun lit gold, the body a blue-violet shade, the lining
    // only along the sunward edge. Ending the backlight where it ended for
    // a small cloud left that band to the front-lit shading, its face and
    // shade both half-lit, and then to the bright air: a flat pale
    // lavender, neither one thing nor the other. So the tower's own
    // backlight (backT) reaches on round to the sun's side while the
    // sun is low, and as it goes round (side) its lining narrows to the
    // sunward edge and the sunward flank takes the sun — all of the face
    // by the time the sun is square to one side, where the front-lit
    // shading takes over. A high sun lights the heads from above, and
    // keeps the narrow reach. The anvil's plate and the cap have no flank
    // to turn to the sun, only ice that is thick or thin, and theirs
    // (backI) ends where the tower's flank has taken most of it
#ifdef FEAT_BACKLIT
    float lowS = 1.0 - smoothstep(0.20, 0.55, sunEl);
    float backT = (1.0 - smoothstep(mix(0.26, 0.90, lowS), mix(0.60, 1.65, lowS), apart)) * gateB;
    float backI = (1.0 - smoothstep(mix(0.26, 0.42, lowS), mix(0.60, 1.10, lowS), apart)) * gateB;
    float side = smoothstep(0.24, 0.72, apart) * lowS;
#endif
    // the lining's color: the sun's own, run hot — at dusk past the orange
    // of the light itself toward gold, as anything blown out goes
    vec3 rimC = mix(cloudSun, vec3(1.0, 0.86, 0.58), 0.35 * sunsetF);

    // ── Competing turrets ──
    // One thrust per azimuth makes one hill per tower, and a hill read as a
    // height is a cone — or, where its top is broad, a plateau. A real
    // cumulonimbus is a cluster: a few turrets shouldering each other at
    // different heights, the tallest leading, over a body they share. So the
    // thrust only sets how high a turret may go, and a row of them
    // (turretRow) stands on a body half the thrust's height: a few to a
    // tower's span, the tallest where the thrust is.
    //
    // The heights are the thrust's with a quarter added: the noise used to
    // ride on the envelope with a bias that carried every tower's head that
    // much past it, and the lobes are laid on evenly now (see lobeLayer) —
    // without it a storm's smaller towers sank into their own skirts.
    //
    // ── Congestus skirt ──
    // A cumulonimbus does not stand alone on the horizon: it rises out of a
    // field of towering cumulus, the cells that have not made it yet, which
    // crowd its foot on either side. A second row of turrets, smaller and
    // closer together, stands on the same base line wherever the thrust is
    // near a tower's — the same mass read with a lower cut, so it reaches
    // out past the tower's flanks.
    //
    // Both rows are only read where a tower or its skirt can stand, and
    // never under the base, where there is nothing to draw.
    float topV = cbShape(cbReach(rise + 0.25), ceilN);
    float skirt = smoothstep(0.35, 0.47, mass);
    float skGain = 0.20 * (0.6 + 0.4 * cbAmt) * smoothstep(0.02, 0.20, cbAmt);
    float headY = topV * 0.5;
    float skTop = baseY + skirt * skGain * 0.3;
    // a radian of azimuth spans cosθ on screen, so the caps would come out
    // squeezed sideways the higher they stand — but taken at this pixel's
    // elevation it makes a turret's skyline change from one row to the next,
    // and a cap whose skyline drops as the rows climb leaves a gap under its
    // head. Taken at the head's own height instead
    float cosEl = sqrt(1.0 - min(topV * topV * 0.5, 0.5));
    float azT = azw;
    // height, with a quadratic term that tapers the tower as it climbs:
    // too strong, it pinches the upper half into a needle — a real tower's
    // head is still about half the base's width
    float hgt = ty + ty * ty * 0.6;
    // the cap the turrets' skyline is eased under (see the lobe stack)
    float capV = anvilTop + 0.01 + 0.05 * smoothstep(anvilTop, anvilTop + 0.25, topV);
    // ── Over the top ──
    // However the turrets fall, their skyline is eased under that cap (it
    // can overshoot it by no more than 0.005), and the skirt stands no higher
    // than its gain and the shoulders its turrets lean together with. What the
    // lobes lay on can lift the surface only where it is already near the
    // edge. So a ray well over both meets no cloud, and the turrets and the
    // whole lobe stack are skipped there — exactly: well over is where the
    // envelope has fallen far enough for nothing to show, nor the tower's
    // decay to be read, nor the glow round a backlit rim to reach (auraW:
    // the most of it there can be, at the envelope's own value — see aura)
#ifdef FEAT_BACKLIT
    float auraW = back * exp(-sunAng * 3.0) * stand;
#else
    const float auraW = 0.0;
#endif
    float hiY = capV + 0.005;
    float skMax = baseY + skGain + 0.03;
    float overF = max(hiY + 0.6 * hiY * hiY - hgt, (skMax - ty) * 2.5 - 0.03);
    bool over = overF <= -0.15 && ty >= skMax && auraW * smoothstep(-0.90, -0.11, overF) <= 0.001;
    if (mass > 0.20 && ty > baseY - 0.03 && !over) {
      // A flank read at one azimuth all the way up rules a straight line up
      // the sky, so the rows are read at an azimuth that wanders a little
      // with height — a flank leans out and tucks in as it climbs — by a 2D
      // noise, which cannot step (the lobes' own bulges come later)
      float wob = (vnoise(cyl * 1.3 + vec2(7.1, u_evo * 0.20)) - 0.5) * 0.50
                + (vnoise(cyl * 3.1 + vec2(3.3, 1.9 - u_evo * 0.3)) - 0.5) * 0.50;
      // (only down the flanks: up at the heads a cap's skyline drops fast
      // to either side, and read at a wandering azimuth it rises and falls
      // from row to row — scraps of the head left hanging over gaps, and
      // where a turret stood clear of its neighbors, its head on a thin
      // neck: a finger poking up out of the crown. So it dies out well
      // below the heads)
      azT = azw + wob * 0.08 / (cosEl * cbS) * smoothstep(0.70, 0.40, ty / max(topV, 0.05));
      headY = max(turretRow(azT, ${TOWER_TURRETS.toFixed(1)}, 1.0, cosEl, cbS), headY);
      skTop = max(baseY + turretRow(azT, ${SKIRT_TURRETS.toFixed(1)}, 2.0, cosEl, cbS), skTop);
    }
    // ── Going, and coming ──
    // As the storm runs out (stand, see cbLive) its skyline sinks into the
    // base, the towers and their skirt alike, all of a piece: each turret
    // keeps its place and its shape, only lower, and the low remnant thins
    // away (the alpha, below) as the heads come down onto the base line —
    // all of it before the amount reaches the gate, so nothing is left
    // there to vanish. Rising, they climb out of it the same way
    headY = min(headY, mix(baseY, headY, stand));
    float skStood = skTop - baseY;
    skTop = min(skTop, mix(baseY, skTop, stand));
    // (and the shading reasons in the tower as it stands, sunk or not)
    float topL = min(topV, mix(baseY, topV, stand));

    // ── Anvil (incus) ──
    // A tower with nowhere left to go at the tropopause spreads out under it:
    // a thin, flat plate of ice, the tower's head blown downwind for two or
    // three times the tower's own width and only a little way upwind. Built
    // as a widening of the tower's own silhouette it came out a mushroom —
    // as thick as the head and as lumpy, the same both ways. It is a plate
    // of its own instead, laid on a level plane at the tropopause
    // (anvilPlate): a few degrees thick over its tower and thinner as it
    // spreads, flat on top, its far reaches a translucent veil of ice
    // drawn out in strands.
    vec3 anvCol = vec3(0.0);
    float anvA = 0.0, anvNear = 1.0;
#ifdef FEAT_CBVOL
    // (whether the plate was laid on here at all: see the crossfade, below)
    float anvSeen = 0.0;
#endif
    if (ANVIL_AMOUNT > 0.001 && u_anvilFed > 0.5 && rd.y > 0.0) {
      float hor = length(rd.xz);
      float tE = rd.y / max(hor, 1e-4);
      // The plate is measured in the towers' own size, so it stays theirs
      // however near the storm. From the middle distance their tops stand
      // on a ring of radius D0; from where it stands now, at the elevation
      // its scale puts them, which is a ring pS·cbS·D0 out — so in the
      // towers' measure the ring is cbS·D0 away and the plane 1/pS up
      float D0 = sqrt(1.0 - ceilN * ceilN) / ceilN;
      float elC = asin(ceilN) / cbS;
      float pS = cos(elC) / (sin(elC) * cbS * D0);
      float D = D0 * cbS;
      float th0 = 0.16;
      // how far downwind it reaches: about the ring's radius when mature,
      // which carries a plate from a tower upwind out over the eye
      float L = D0 * (0.50 + 0.75 * ANVIL_AMOUNT);
      // (nothing of it lies lower in the sky than its far end, read four
      // times as deep: see below)
      if (tE * pS * (D + 0.25 * (1.5 * L + 0.3 + 0.45 * D)) > 0.85) {
        vec2 hdir = rd.xz / max(hor, 1e-4);
        // the plane a little under the top, so the band's upper edge is
        // level with the tower's flattened crown; and not quite level. Its
        // edges seen side-on are the plume's near and far margins, and
        // there the plane's depth barely moves them on screen: whatever
        // the plate does in its own plane, a band seen that way came out
        // ruled. So the plane itself is ruffled, in the sky's own angles —
        // a lumpy margin along the band, as the real one's ice billows
        float und = (vnoise(vec2(azw * 9.0 * cbS, ty * 14.0) + 3.0) - 0.5) * 0.6
                  + (vnoise(vec2(azw * 23.0 * cbS, ty * 36.0) + 8.0) - 0.5) * 0.4;
        float rX = (0.90 + 0.07 * und) / (tE * pS);
        // Past the ring the plate is beyond its towers, and there the plane
        // is read four times as deep. Taken at its true depth, a plate
        // spreading away from the eye sank toward the horizon as fast as it
        // spread — half the height by the time it had gone a tower's
        // distance further — and hid behind the towers that fed it; the
        // towers stand at their angular size the way a distant one would,
        // and the plate behind them now keeps to it too: a level shelf at
        // their tops, widening as it goes. Toward the eye it is left alone,
        // so a plate blown this way still comes out overhead
        // (eased in over the first stretch past the ring: a sudden change
        // of scale there put a jog in the band's edges)
        float xD = max(rX - D, 0.0), wD = 0.3 * D;
        float rP = rX + 3.0 * (xD < wD ? xD * xD / (2.0 * wD) : xD - 0.5 * wD);
        vec2 X = hdir * rP;
        float fib = anvilFibre(X);
        float orphan;
        vec4 pl = anvilPlate(X, tE, D, 1.05 + 1.35 * cbAmt, L, th0, fib, cbS, orphan);
        if (pl.x > 0.002) {
          float sP = pl.y;
          float spread = smoothstep(0.30, 0.95, sP / L);
          // Over its tower the plate is the tower's head spread flat, and
          // still billows like it; out along the wind it is ice drawn into
          // strands. Both as how much of it lies across the ray
          float billow = fbm4(X * 5.5 + vec2(u_evo * 0.06, 0.0));
          // How much of the plate hangs over the eye: on the eye's side of
          // its towers (inside the ring), or running toward the eye from a
          // tower upwind — its underside in view, the eye looking up into
          // the plume rather than across it. Seen from under it a plate is
          // a few kilometres of ice spread over tens, and most of what is
          // overhead is its spreading reach: a veil the sky shows through,
          // drawn into strands. Taken as thick as its root, the whole of it
          // came out a flat grey ceiling over the frame. Side-on from afar
          // the eye looks along the plume, through all of it, and there it
          // keeps most of the weight it has
          float upw = dot(hdir, vec2(0.9889, 0.1483));
          float ovh = max(smoothstep(0.95 * D, 0.40 * D, rX),
                          smoothstep(0.25, 0.85, upw) * smoothstep(1.20 * D, 0.85 * D, rX));
          float dens = mix(0.85 + 0.40 * billow, (0.55 + 0.80 * fib) * (0.70 + 0.60 * billow), max(max(spread, orphan), 0.7 * ovh));
          // ice, and thin: where little of it lies across the ray the sky
          // shows through. The path through it is its thickness over the
          // sine of the elevation. And it thins faster than it narrows —
          // the ice that spreads is the same ice, over more sky — the more
          // so overhead
          float thick = pl.x * pl.z;
          float tau = 60.0 * th0 * thick * mix(1.0, thick, 0.6 + 0.4 * ovh) / max(rd.y, 0.15) * dens * mix(1.0, 0.30, ovh);
          // Side-on, the eye looks along the plume through all of it, and
          // read that way the whole band came out solid: one smooth grey
          // sash across the top of the frame. But a plate seen edge-on is
          // thick only through its middle; toward its upper and lower
          // margins the ray grazes it, and downwind the ice is drawn into
          // strands with sky between them. So, side-on, the depth the ray
          // crosses falls off toward the band's margins and comes and goes
          // with the fibres out along the plume. (Side-on is what the eye
          // gets low in the sky as well, whichever side of its towers the
          // plate lies: at forty degrees up a plate spreading this way is
          // still seen more across than from under)
          float sideA = max(1.0 - ovh, 1.0 - smoothstep(0.45, 0.95, rd.y));
          tau *= mix(1.0, (0.35 + 1.30 * fib) * (0.55 + 0.45 * billow), sideA * spread)
               * mix(1.0, smoothstep(0.0, 0.85, pl.x), sideA);
          // (and its margins fade out over the last of its thickness, or
          // the plate's sides come out cut from card)
          anvA = (1.0 - exp(-tau)) * smoothstep(0.0, mix(0.30, 0.55, sideA), pl.x) * smoothstep(0.0, 0.08, rd.y);
          // Past the ring the plate runs on away from the eye, beyond the
          // towers — tens of kilometres off, read four times as deep as it
          // is (above), and that depth is what it should look: thinner and
          // further into the air the further it runs. A plume spreading
          // away behind its tower is a faint shelf over it, not a grey bar
          float beyond = smoothstep(D, D + 1.5 * L, rP);
          anvA *= 1.0 - 0.55 * beyond;
          // which face: the underside — most of what is seen of a plate
          // overhead, and the lower part of the band seen side-on — or the
          // near edge, the band's top: only what lies nearer than the
          // plume's middle, where a ray comes in through the plate's side
          // (side-on the two meet at a crease along the band, not in a grey
          // gradient down it: a bright edge over a flat dark underside)
          float under = smoothstep(mix(-0.45, -0.20, sideA), mix(0.25, 0.10, sideA), pl.w);
          float thin = 1.0 - smoothstep(0.15, 0.70, thick);

          // ── The anvil's light ──
          // The plate is at 10–12 km, the tower's crowns at a few: lit by
          // the same light (cloudLight), but at its own height, so it keeps
          // the sun for minutes after the tower has lost it — the orange or
          // pink plate over a grey tower of a summer sunset
          vec3 ambient, glow, sunL, shade, moon, leaden;
          float diffuse;
          cloudLight(dayF, nightM, sunsetF, cloudSun, 1.0, ambient, glow, sunL, shade, moon, leaden, diffuse);
          float gainA = mix(1.0, 0.82, dayF);
          float lz = -dot(sunDir.xz, hdir);
          // the near edge: a wall facing the eye, lit like a crown
          vec3 edgeC = (ambient + glow + sunL * (0.38 + 0.08 * smoothstep(-0.6, 0.6, lz)) + moon * 0.7) * gainA;
          // Side-on, the edge is the plate's billowing upper margin, turned
          // up toward the sun: the brightest of it is the ice the sun falls
          // on square, which a sun above the plate's level does. The
          // billows say which parts stand up into it
          edgeC += sunL * sideA * smoothstep(-0.05, 0.35, sunDir.y) * (0.10 + 0.30 * billow) * gainA;
          // the underside faces the ground, and sees only the sky's light
          // round the horizon and what comes up off the ground and the
          // clouds below: a grey under a white edge. Thin, the light
          // through it from above brightens it — the ice is translucent.
          // And a sun near or under the horizon (as the plate sees it,
          // from 10 km) shines up under it: the underside of a sunset anvil
          // (side-on, flat and in its own shadow: darker under a bright edge)
          vec3 underC = (mix(ambient + glow, shade, mix(0.55, 0.72, sideA)) + moon * 0.3) * gainA;
          // (thin as the ray finds it, fibre by fibre, so the underside is
          // streaked light and dark rather than one even grey)
          underC = mix(underC, edgeC * 0.92, max(thin, exp(-tau * 0.35)) * mix(0.60, 0.40, sideA));
          // and thin ice toward the sun carries its light on through it, so
          // the plate is brighter on the side the sun is on
          underC += sunL * exp(-tau * 0.5) * smoothstep(-0.1, 0.8, -lz) * 0.30 * gainA;
          float lowSun = smoothstep(0.16, -0.02, sunEl);
          underC += sunL * lowSun * 0.30;

          // ── Mammatus ──
          // Under the downwind spread of a mature anvil the cold air sinking
          // out of it bulges the underside down into pouches, a field of
          // them hanging side by side. Round domes on the underside
          // (blobPack, read on the plate's plane), each lit from below and
          // beside: bright where it bulges lowest, dark up in the necks
          // between, and the flank toward a low sun glowing in its light —
          // the orange pouches of a sunset storm.
          //
          // Each a dome hanging on its own: a sparse pack, so the pouches
          // stand apart in a net of the plate's own underside. Packed close
          // the gaps between them were what showed — isolated, and dark: a
          // field of spots, not of bulges
          // (a plate cut loose has no sinking air left under it to hang them)
          float mam = smoothstep(0.55, 0.85, ANVIL_AMOUNT) * (1.0 - orphan)
                    * smoothstep(0.12, 0.35, sP / L) * (1.0 - smoothstep(0.75, 1.0, sP / L))
                    * smoothstep(0.15, 0.40, thick) * under;
          if (mam > 0.001) {
            // (how far each bulges is read off the pack's sum, which falls
            // away smoothly between its spheres: read off the top dome's
            // height the necks came out as a net of cracks, a tortoise shell)
            vec4 pk = blobPack(X * 8.0 + vec2(u_evo * 0.05, 31.0), 0.60);
            // how far down the pouch hangs here: for a lone sphere the sum
            // is the square of 1 − d²/r², and the dome's height its root;
            // the pouch's bottom faces the eye and the ground's light, its
            // sides curve up into the plate's shade
            float bulge = sqrt(sqrt(clamp(pk.x, 0.0, 1.0)));
            vec3 nP = vec3(pk.y * 0.7, -sqrt(max(1.0 - 0.49 * dot(pk.yz, pk.yz), 0.0)), pk.z * 0.7);
            float sunP = (max(dot(nP, sunDir), 0.0) + 0.35 * lowSun) * bulge;
            vec3 pouch = underC * mix(0.74, 1.18, bulge * bulge) + sunL * sunP * 0.55;
            // (in fields, not evenly over the whole underside)
            underC = mix(underC, pouch, mam * smoothstep(0.30, 0.55, billow));
          }
          anvCol = mix(edgeC, underC, under);
          // the billows and the fibres, as grain
          // (not over the pouches, which hang below the strands)
          anvCol *= mix(0.86 + 0.28 * billow, mix(0.90 + 0.20 * fib, 0.80 + 0.40 * fib, sideA), spread * (1.0 - 0.8 * mam));
          // Against the sun the plate is what the tower's rim is: where it
          // is thick, over its tower, the light has kilometres of ice to
          // cross and it goes dark; where it is thin — and most of it is —
          // it glows with the sun's light carried on forward through it.
          // Further round the sky than a small cloud's (backI), or round to
          // the side of a low sun the plate was a pale lit veil laid over a
          // tower gone dark
          float backA = backI;
          if (backA > 0.0) {
            float fwd = exp(-sunAng * 5.0);
            // (as dark as the tower's own heart where it is thick, over the
            // tower, so the two read as one silhouette)
            vec3 dark = (shade * mix(0.80, 0.55, smoothstep(0.30, 0.80, thick)) + moon * 0.3) * gainA;
            vec3 rimA = mix(cloudSun, vec3(1.0, 0.86, 0.58), 0.35 * sunsetF);
            // Thin as the eye sees it: how much ice the ray itself crosses,
            // not how thick the plate is there — a plate crossed near its
            // edge, or far out where it is a veil, lets the light through.
            // Thin ice in front of the sun glows, and goes on glowing well
            // into the depth at which it would hide a disc; only thick ice
            // goes dark. Read as a straight blend between the two (and
            // floored by the plate's own thinness), a plate of middling
            // depth over the tower's crown came out a half-lit grey-brown
            // band: neither the anvil's dark nor its lining
            float thinB = smoothstep(0.05, 0.55, exp(-tau * 0.35));
            // (round to the side the ice scatters less of the light on
            // toward the eye: the glow is fainter, and keeps to the thinnest
            // of it, or the plate laid a pale lit band across a tower gone
            // dark)
            thinB *= mix(1.0, thinB, side);
            vec3 bcol = mix(dark, rimA * (1.25 + 0.9 * fwd) * mix(1.0, 0.60, side), thinB * mix(0.65, 1.0, fwd));
            anvCol = mix(anvCol, bcol, backA);
            // and a dark veil is no veil: ice the light does not come through
            // stands as solid as the tower, and where it is too little to be
            // solid it is too little to darken the sky — a half-covering of
            // dark ice laid a grey film over the crown and its lining
            anvA *= mix(1.0, smoothstep(0.30, 0.80, anvA), (1.0 - thinB) * backA);
          }
          anvCol = mix(anvCol, leaden, gloom * 0.85);
          anvCol += flash * vec3(0.75, 0.80, 1.0) * 0.45;
          // the air in front of it, as for the tower — thin up there, so
          // the sky as it stands behind the plate will do for its color
          float airA = 1.0 - exp(-(0.35 + 0.40 * u_haze) * 0.12 * (1.0 + 2.0 * beyond) / max(rd.y, 0.02));
          anvCol = mix(anvCol, disp, airA);
          // What of it stands in front of the tower and what behind: the
          // plate past the ring is beyond the tower's head, and the head
          // covers it; this side of the ring it hangs over the head. And
          // right over the tower the head itself stands in front: the plate
          // comes out from behind its crown rather than lying on it like a lid
          anvNear = smoothstep(D + 0.03, D - 0.06, rX) * smoothstep(0.06, 0.40, abs(sP));
          // (and a plate needs a tower under it: as the towers sink it thins
          // away, gone before they are)
          anvA *= smoothstep(0.20, 0.80, stand);
#ifdef FEAT_CBVOL
          // The volumetric tower's crowns stand in front of all of it. The
          // near side is laid over the head for the 2D tower, which reaches
          // the plate's plane only where it feeds it, and there the plate
          // comes out from behind its crown (sP). The march's turrets are
          // eased under the same cap but round, wide, a dome on each and the
          // lobes on that, and they stand up into the band of the plate's
          // near edge all along the row, not only at the root: laid over
          // them, the plate's lower margin cut each one off flat half way up
          // its head under a translucent grey slab, ruled along the wind by
          // its fibres. A plate nearer the eye than the ring stands higher
          // in the sky than its towers' tops, at the plane's height, and
          // where it hangs overhead there is no tower in front of it — so
          // behind the turrets, all of it
          anvSeen = 1.0;
          OVERM(anvCol, anvA, MV_AZ(0.15));
          anvA = 0.0;
#else
          OVERM(anvCol, anvA * (1.0 - anvNear), MV_AZ(0.15));
#endif
        }
      }
    }

#ifdef FEAT_CBVOL
    // ── The volumetric tower ──
    // (RendererOptions.cumulonimbus; the body is laid out by vnoise3 and
    // on.) The same gate as the 2D tower's: nothing stands under the base,
    // where no turret rises over it, or well over the turrets and the skirt
    if (!over && (headY > baseY || skTop > baseY + 0.004) && ty > baseY - 0.03) {
      float near = smoothstep(0.02, 0.24, headY);
      float skP = smoothstep(0.025, 0.06, skStood);
      // the tower's life, read at its core as the 2D field reads it
      float envL = headY + 0.6 * headY * headY - hgt;
      if (mass > 0.40 && envL > -0.15) {
        float gain0 = 1.05 + 1.35 * cbAmt;
        float massP = cbProfile(azw, 0.0).y;
        float riseN = pow(max(mass - 0.42, 0.0) * 4.6, 1.5) * gain0;
        float riseP = pow(max(massP - 0.42, 0.0) * 4.6, 1.5) * gain0;
        float here = smoothstep(0.40, 0.46, mass) * smoothstep(-0.15, -0.10, envL);
        float rel = (riseN - riseP) / max(max(riseN, riseP), 0.8);
        decay = smoothstep(0.30, 0.65, -rel) * here;
        growth = smoothstep(0.08, 0.35, rel) * here;
      }
      // (a dying tower's lobes slump: shallower, all of them)
      float lobe = max(near, skP) * (1.0 - 0.45 * decay);
      float shoot = 0.06 * smoothstep(0.60, 0.70, mass) * smoothstep(0.0, 0.15, headY - anvilTop)
                  * smoothstep(0.3, 0.7, cbAmt);

      // ── The turrets, in depth ──
      // The tower's row and the skirt's, the four turrets nearest this
      // pixel in each: each as the 2D skyline takes it — eased
      // into a dome over the tropopause, carried up into the anvil's root
      // where it feeds one, sunk with the storm as it runs out — standing at
      // a depth of its own, the skirt's a little nearer the eye. Where the
      // ray can meet any of them is known from these alone: no nearer than
      // the nearest one's front and the most the lobes can swell it (A),
      // nor further than the furthest one's back, and not at all if no
      // turret comes within that of this pixel (fUp, which is also what the
      // glow round a backlit rim reads, with no march).
      //
      // Four, not five: a turret is at most a cell and a third across at its
      // flared foot, and the lobes reach some two fifths of a cell past it,
      // so one whose cell is centred two cells off — the fifth nearest is
      // never nearer than that, less its jitter — cannot meet the ray. Five
      // to a row read the same picture and held a fifth more of the state
      // every read of the body works from, live the whole way through the
      // tower: the shader ran a tenth slower for it
      float fp = PX_ANGLE(rd) * cbS;
      cbLobeSetup(fp, lobe);
      g_cbQ = vec4(baseY, fp, lobe, ty);
      float A = cbLobeRest(0.0);
      float nT = ${TOWER_TURRETS.toFixed(1)} * cbS, nS = ${SKIRT_TURRETS.toFixed(1)} * cbS;
      float aT = mod(azT, 6.2831853) / 6.2831853;
      // (cTw: in the split variant OVER composites into the cloud stack's
      // own cT, and a local of that name here took the tower's cover off what
      // the stack lets through — the sky came through the tower whole, and
      // the tower was laid over it as light, near white)
      float cTw = aT * nT, cS = aT * nS;
      float cellT = 6.2831853 / ${TOWER_TURRETS.toFixed(1)} * cosEl;
      float cellS = 6.2831853 / ${SKIRT_TURRETS.toFixed(1)} * cosEl;
      float hb = min(topV * 0.5, mix(baseY, topV * 0.5, stand));
      float hs = baseY + skirt * skGain * 0.3 * stand;
      float bodyD = hb - ty;
      vec2 sw = cbSway(ty, 0.0);
      // (where the ray can meet a turret, from its own round section: the
      // stretch of depth over which the ray passes within the turret's radius
      // and the most the lobes can swell it, rather than the turret's whole
      // depth — a ray grazing a turret's side crosses only a sliver of it, and
      // marched in from its whole front it stepped all the way along the
      // flank in the small steps a grazing ray takes)
      float reach = 0.6 * A + 0.0125;
      // (the broad body's front, and the lobes' reach on before it: the body is
      // read as a distance along its own slope, which through its depth is
      // steep, so the reach is laid on in depth, not in its height — taken
      // in height, a ray started inside the body all along the foot of the
      // tower, and lit there what it found, one flat grey band)
      float fUp = bodyD, zLo = bodyD > -reach ? -sqrt(max(bodyD, 0.0) / CBV_BODYZ) - reach : 0.0, zHi = -zLo;
      // (and which way the surface the ray meets turns, across and up: each
      // turret's front face turns as far from the eye as the ray passes off
      // its axis, over its radius — and the broad body's up, less down its
      // front — weighed by how near the ray comes to each, so the turn
      // passes smoothly from one to the next where they meet. What the
      // lobes are read along: see g_cbU)
      float wU = exp(min(bodyD, 0.30) * 66.7), wSum = wU;
      vec2 uS = vec2(0.0, inversesqrt(1.0 + 80.0 * max(bodyD, 0.0))) * wU;
      // (and the glow round a backlit rim its own reading of the same: see
      // aura, below)
      float fA = bodyD;
      float wT = fract(cTw - 0.5), wS = fract(cS - 0.5);
      for (int j = 0; j < 4; j++) {
        vec4 t = cbTurret(floor(cTw - 0.5) + float(j - 1), cTw, nT, 1.0, cellT);
        float yk = t.y;
        float hv = clamp(0.5 + 0.5 * (capV - yk) / 0.10, 0.0, 1.0);
        yk = mix(capV, yk, hv) - 0.05 * hv * (1.0 - hv);
        yk = mix(yk, max(yk, anvilTop), feed * smoothstep(anvilTop - 0.20, anvilTop - 0.08, yk));
        yk = min(yk, mix(baseY, yk, stand));
        vec4 T = vec4(t.x, yk - max(CBV_DOME * yk, t.z / CBV_HEAD), (t.w - 0.5) * CBV_ZT, t.z);
        float dx = sw.x - T.x, dy = max(ty - T.y, 0.0) * cbHead(T, 0.0), d2 = dx * dx + dy * dy;
        vec3 R = vec3(d2, T.w * (1.0 + CBV_FLARE * cbFlare(T.y - ty)), cbLean(ty, T, 0.0) - sw.y);
        if (j == 0) { g_cbT0 = T; g_cbR0 = R; } else if (j == 1) { g_cbT1 = T; g_cbR1 = R; }
        else if (j == 2) { g_cbT2 = T; g_cbR2 = R; } else { g_cbT3 = T; g_cbR3 = R; }
        fUp = max(fUp, R.y - sqrt(d2));
        fA = max(fA, R.y - sqrt(d2) - 0.30 * (j == 0 ? wT : j == 3 ? 1.0 - wT : 0.0));
        float re = R.y + reach;
        if (re * re > d2) { float h = sqrt(re * re - d2); zLo = min(zLo, R.z - h); zHi = max(zHi, R.z + h); }
        wU = exp(min(R.y - sqrt(d2), 0.30) * 66.7);
        vec2 uT = vec2(dx, dy) / R.y;
        uS += uT / max(length(uT), 1.0) * wU; wSum += wU;
      }
      // (the skirt's turrets only where they can reach: nothing of a turret
      // stands higher than its own top, skMax at most, and over it the field
      // falls away at least as fast as the height climbs — and the light's
      // taps all climb from here toward a sun over the horizon. Higher up the
      // tower they stand nowhere, and are not looked up — with room to spare:
      // the bare body under a lobe can sit a few hundredths inside the
      // surface, and a turret melted into it from just under that reach
      // still moved it, a line ruled across the tower where they dropped out)
      g_cbS0 = g_cbS1 = g_cbS2 = g_cbS3 = vec4(0.0, -10.0, 0.0, 0.001);
      g_cbK0 = g_cbK1 = g_cbK2 = g_cbK3 = vec3(1.0, -1.0, 0.0);
      g_cbSkY = ty < skMax + reach + 0.08 ? skMax + reach + 0.08 : -10.0;
      if (g_cbSkY > 0.0) for (int j = 0; j < 4; j++) {
        vec4 t = cbTurret(floor(cS - 0.5) + float(j - 1), cS, nS, 2.0, cellS);
        float yk = baseY + t.y * stand;
        vec4 T = vec4(t.x, yk - max(CBV_DOME * (yk - baseY), t.z / CBV_HEAD), -CBV_ZS + (t.w - 0.5) * CBV_ZT, t.z);
        float dx = sw.x - T.x, dy = max(ty - T.y, 0.0) * cbHead(T, baseY), d2 = dx * dx + dy * dy;
        vec3 R = vec3(d2, T.w * (1.0 + CBV_FLARE * cbFlare(T.y - ty)), cbLean(ty, T, baseY) - sw.y);
        if (j == 0) { g_cbS0 = T; g_cbK0 = R; } else if (j == 1) { g_cbS1 = T; g_cbK1 = R; }
        else if (j == 2) { g_cbS2 = T; g_cbK2 = R; } else { g_cbS3 = T; g_cbK3 = R; }
        fUp = max(fUp, R.y - sqrt(d2));
        fA = max(fA, R.y - sqrt(d2) - 0.30 * (j == 0 ? wS : j == 3 ? 1.0 - wS : 0.0)
                     - 0.30 * smoothstep(g_cbSkY - 0.06, g_cbSkY, ty));
        float re = R.y + reach;
        if (re * re > d2) { float h = sqrt(re * re - d2); zLo = min(zLo, R.z - h); zHi = max(zHi, R.z + h); }
        wU = exp(min(R.y - sqrt(d2), 0.30) * 66.7);
        vec2 uT = vec2(dx, dy) / R.y;
        uS += uT / max(length(uT), 1.0) * wU; wSum += wU;
      }
      // (melted together, the turrets stand a little past the tallest one.
      // And the lobes reach A only where every scale of them is at its
      // highest at once, which none is for long: three fifths of it bounds
      // all but the rarest floret, and over a band round the whole tower
      // the march is a good deal shorter for it)
      // (the bare body's own reach, before that: how far inside its outline
      // this pixel is, which the lining and the margins read)
      float bare = fUp;
      fUp = min(fUp + 0.6 * A + 0.0125, ty - baseY);
      g_cbP = vec4(hb, anvilTop + shoot, smoothstep(0.0, 0.5, feed), 1.0 / cellT);
      g_cbBody = hb - ty;
      g_cbN = vec3(dirc.x * cbS, 0.0, dirc.y * cbS);
      g_cbTg = vec3(dirc.y, 0.0, -dirc.x);
      g_cbRad = vec3(dirc.x, 0.0, dirc.y);
      uS /= wSum;
      g_cbU = g_cbTg * uS.x + vec3(0.0, uS.y, 0.0);
      float ceilR = g_cbP.y - ty;
      g_cbY = vec3(ceilR, mix(1.0, smoothstep(0.02, 0.10, ceilR), g_cbP.z), ty - baseY);
      g_cbM = g_cbN + vec3(0.0, ty, 0.0);

      // ── A mixed edge ──
      // As the 2D tower's (see there): how soft the outline is here, sv, 0
      // crisp to 1 soft — crisp toward the crown and on a growing tower,
      // soft low down, on the skirt, under the ceiling and on a dying one,
      // and broken up along the outline by a slow noise. It widens the fade
      // at the silhouette (wE, a width in storm units: two or three pixels at
      // its crispest — any less, and a pixel on the outline flipped on and off
      // as the tower drifted) and lets the sky through the thin of a soft margin.
      // (The noise read through the texture filter: here it only says how
      // wide a fade a few pixels wide is, which its steps cannot move by a
      // fraction of a pixel, and read exactly it was eight fetches a pixel)
      float edgeN = vnoise(cyl * 2.0 + vec2(3.7, 1.3)) * 0.6 + vnoise(cyl * 4.4 + vec2(11.0, 5.0)) * 0.4;
      float upT = smoothstep(0.35, 0.90, (ty - baseY) / max(topV - baseY, 0.02));
      float underC = g_cbP.z * smoothstep(0.10, 0.0, anvilTop - ty);
      float skW = smoothstep(0.0, 0.03, hs - hb + 0.02) * (1.0 - near);
      float sv = clamp(0.30 + 0.35 * (1.0 - upT) + 0.20 * skW + 0.45 * decay - 0.25 * growth
                       + 0.30 * underC + (smoothstep(0.30, 0.70, edgeN) - 0.5) * 1.2, 0.0, 1.0);
      float wE = fp * (2.6 + 4.0 * sv);

      // ── The florets ──
      // Past the surface's two scales the cauliflower goes on in the light
      // alone, as the 2D tower's does past its finest lobes: its buds
      // (budPack), octave after octave down to a few pixels across — the
      // same packed florets turning over at a fold a pixel or so wide, read in
      // the same sky (cyl), drifting up as the lobes do. Each tilts the
      // face (lean, along the azimuth and up) and its gaps are recesses
      // (rec), seeing less of the sky and of the light scattered round
      // inside the cloud.
      //
      // And on the outline they stand out against the sky, as the 2D
      // tower's finest lobes fray its silhouette: each bud is a dome as
      // high as half its cell, falling away to its rim as its own squared
      // fall-off (bump: the domes of every octave stacked, in storm units),
      // which the fade at the outline reads as that much more cloud. No
      // steeper than that: where a dome climbed faster than the outline
      // falls away, its top stood out past the outline on its own, a speck
      // of cloud in the sky. Taken from the two scales of surface alone the
      // outline was a smooth, rolling line a lobe or two across, where the
      // 2D tower's is cauliflower down to a few pixels; and taken as more
      // scales of surface, the march could not find their rims to within a
      // pixel, and they sparkled as they drifted. Read in the sky, as the
      // light reads them, they stand still on the screen but for their
      // drift, and the fade a few pixels wide takes them in smoothly. (Less
      // on a soft margin, which has its own thin, ragged edge. And only on
      // the outline against the sky: laid on the edge of a turret in front
      // of another too, it took the light from the face behind to the edge
      // in front over a ragged band where the march's nearest pass came and
      // went, and the seams sparkled)
      float fpc = PX_ANGLE(rd) * length(cyl) / sqrt(max(1.0 - rd.y * rd.y, 1e-4));
      vec2 wfB = cyl - dirc * (u_evo * 0.026);
      // (and under a storm's gloom, which takes all but a sixth of the
      // tower's own light, not at all)
      vec2 lean = vec2(0.0);
      float rec = 0.0, bump = 0.0;
      float budW = lobe * (1.0 - smoothstep(0.5, 0.9, gloom));
      // (how far off the outline the march must look: the fade, and the
      // most the florets can stand out past it — the octaves' domes of a
      // cell at most fifty pixels high stacked, at their highest at once.
      // They are read only once the march says the ray came that near:
      // read for every ray the march takes, a band a lobe's reach wide
      // round the whole tower read them for nothing)
      float bumpS = 0.55 * fp * (1.0 - 0.6 * sv) * budW;
      float wF = wE + 51.0 * bumpS;

      // ── Softness ── (features.softness: 0 the cauliflower, 1 toward
      // cotton candy)
      // A cumulus's surface is not a skin but the last hundred metres or so
      // over which its droplets thin out into the air, and how sharply they
      // thin is the difference between a crisp, freshly risen head and the
      // soft, airy look of an older or more mixed one. Drawn as a surface
      // alone, every lobe was a hard-edged lump lit as a solid: the outline
      // a clean line, every fold a crease, every floret a bump. So the
      // surface is given a shell sW deep (storm units: a sixth of a coarse
      // lobe at the full softness, thinner where the edge is crisp, sv),
      // which the outline fades across — the sky showing through its thin
      // outer part — and the light reads it as the fuzzy medium it is: the
      // near taps see the surface through a wider window, so the shadows a
      // lobe casts on the next soften; the face turns with less of the lobes'
      // slope and more of the body's, as the gradient of a blurred density
      // does; the light wraps further round, and more of it reaches the folds
      // after scattering. Lobes stay lobes, only less modelled
      float soft = u_cbFeat.w;
      // (Not under a storm's gloom, though, which hides the shell as it
      // hides the florets: there the leaden mass is soft already, and the
      // shell's wider march cost a dark tower a tenth of its frame for
      // nothing to see)
      float sW = soft * 0.014 * (0.7 + 0.6 * sv) * (1.0 - smoothstep(0.5, 0.9, gloom));
      float wEs = wE + 0.4 * sW;
      // (and the march must look that much further out: the shell, and the
      // most its tufts push it out, below)
      wF += 1.4 * sW;
      //   fib   the shell's tufts (below), 0..1, mean a half
      //   thin  how far out in the shell the ray passes: 0 on the surface or
      //         inside it, 1 at its outer edge
      float fib = 0.5, thin = 0.0;

      float m = 0.0, zL = 0.0, zF = 0.0, cF = 0.0, crack = 0.0;
      if (fUp > -wF) {
        // ── The march ──
        // In from the near side, a step at a time by about as far as the
        // surface can be (the field is a distance to it, the lobes' slopes
        // aside), the lobes read through the texture filter. The nearest the
        // ray comes to the surface is kept: a ray that grazes the outline
        // without meeting it is the fade at the silhouette
        //
        // ...and so is the nearest it came to a turret in front before it
        // met the one behind (gmax, at zg: the last step it was still
        // closing on the surface before it drew off again). That is the
        // front one's edge, inside the outline, and it wants the same fade
        // the outline has: taken pixel by pixel as met or missed, the edge
        // between a turret and the one behind it stepped a whole pixel at a
        // time as the tower drifted, the whole contrast between a lit face
        // and a shaded one changing at once. So the edge in front fades over
        // the face behind across the few pixels the outline fades over (cF,
        // how much of the edge shows: see the light).
        //
        // The base is no part of where the ray meets the body, only of how
        // much of it shows: flat, ruled across the tower, it is the same
        // height all along the ray, and cut into the field the march read
        // there a ray just under it came within a hair of the surface the
        // whole way through, and crawled the length of the tower in its
        // finest steps
        //
        // Where that nearest pass lies is read off the parabola through the
        // step before, the step itself and the one after, not off the step:
        // a floret's edge is a few steps deep, and the steps fall at depths
        // that slide as the tower does, so the nearest step to the edge came
        // nearer and drew off again from frame to frame and the fade along
        // the edge sparkled
        float z = zLo, zp = z, fpv = -1.0, fmax = -1.0, zmax = z;
        float gmax = -1.0, gdip = 0.0, zg = z, zpp = z - 0.003, fpp = -1.0;
        bool hit = false;
        for (int i = 0; i < 28; i++) {
          if (z > zHi) break;
          float f = cbRayLobes(cbRayBare(z), z);
          if (f > fmax) { fmax = f; zmax = z; }
          if (f > 0.0) { hit = true; break; }
          if (f < fpv && fpv > gmax) {
            gmax = fpv; gdip = f;
            float d1 = max(zp - zpp, 1e-5), d2 = max(z - zp, 1e-5);
            float s1 = (fpv - fpp) / d1, s2 = (f - fpv) / d2;
            float cv = (s2 - s1) / (d1 + d2), sl = (s1 * d2 + s2 * d1) / (d1 + d2);
            zg = clamp(zp - sl / min(2.0 * cv, -1e-5), zp - d1, zp + d2);
          }
          gdip = min(gdip, f);
          zpp = zp; fpp = fpv;
          zp = z; fpv = f;
          // (finely where the ray grazes the surface, so the nearest it comes
          // is read to within a little of a pixel: read coarsely, the fade at
          // the outline stepped as the tower grew, and its pixels popped)
          z += max(-f * 0.6, f > -4.0 * wE ? 0.003 : 0.006 + 0.0006 * float(i));
        }
        // A ray that runs out of steps still short of the far side, well
        // inside the outline, is one threading a fold between two turrets
        // a hair off both: the cloud is there, a little further in. Taken
        // as a miss, the sky showed through the tower in cracks
        if (!hit && z < zHi && bare > 0.02) { hit = true; zp = z; fpv = -0.001; fmax = 0.0; }
        zL = zmax;
        if (hit) {
          // just crossed the skin: find where, between this step and the
          // last, halving three times and reading the crossing off the line
          // between the two ends — left wherever a step happened to land, the
          // surface sat at a different depth from one pixel to the next and
          // the light on it came out in contour lines
          float za = zp, fa = fpv, zb = z, fb = fmax;
          for (int j = 0; j < 2; j++) {
            float zm = mix(za, zb, clamp(-fa / max(fb - fa, 1e-5), 0.1, 0.9));
            float fm = cbRay(zm);
            if (fm > 0.0) { zb = zm; fb = fm; } else { za = zm; fa = fm; }
          }
          zL = mix(za, zb, clamp(-fa / max(fb - fa, 1e-5), 0.0, 1.0));
          fmax = 0.0;
          // (the edge in front, read exactly as the outline is, and faded
          // over the outline's own few pixels — not its soft shell's as
          // well: a band that wide round every turret's edge was a band
          // whose own inner and outer edges came and went as the tower
          // drifted, and twinkled down every seam.
          //
          // And only as far as the ray drew off from the edge before it met
          // the face behind (gdip, the least it read between them): where
          // two turrets melt into one another, the ray passes the one in
          // front, dips a hair and climbs straight on into the other — that
          // is no edge, only a fold, and lit as an edge for as long as the
          // march could tell the dip, it was one up to a point and gone past
          // it, a seam that broke off short and flickered where it ended)
          if (gmax > -wE) {
            float dip = gmax - gdip;
            gmax = cbRay(zg);
            cF = smoothstep(-wE, 0.0, gmax) * smoothstep(0.0, 0.5 * wE, dip);
            zF = zg;
          }
        }
        // (one octave of them at a time, twelve to thirty pixels a cell,
        // handed on to the next octave down across the last seventh of its
        // range as the next takes it up — the two weights sum to one there,
        // so the dappling neither thins nor pops — so a near or narrow view
        // gets finer florets, not bigger ones: an octave fixed at the coarse
        // end left a close view of the tower with nothing under twenty
        // pixels. Two at once, from nine pixels to forty, cost a twelfth of
        // the tower's frame for a second layer the eye barely tells from
        // one; three, from five to forty-six, a tenth)
        if (hit || fmax > -wF) {
          // kc: the octave, counted continuously, whose cells are 13 px
          float kc = log(1.0 / (13.0 * 7.6 * fpc)) * 1.3478;
          float kb = max(0.0, ceil(kc - 1.15));
          for (int j = 0; j < 2; j++) {
            float k = kb + float(j);
            float u = kc - k;
            float wB = smoothstep(-0.15, 0.15, u) * (1.0 - smoothstep(0.85, 1.15, u)) * budW;
            if (wB > 0.0) {
              float fq = 7.6 * pow(2.1, k);
              float cellPx = 1.0 / (fpc * fq);
              vec3 bud = budPackQ(wfB * fq + vec2(k * 37.1 + 5.3, 11.3), max(fpc * fq * 1.6, 0.18 * soft), dirc);
              lean += bud.xy * (0.69 * wB);
              rec += bud.z * (0.14 * wB);
              float q = max(1.0 - sqrt(bud.z), 0.0);
              bump += q * q * cellPx * (wB / max(budW, 1e-3));
            }
          }
          // The shell's tufts: two octaves of smooth noise read in the same
          // drifting sky as the florets, four to nineteen pixels a cell and
          // eased across from one octave to the next as the florets' are, so
          // a closer view gets finer tufts, never a pop. Smooth, not ridged:
          // ridged noise drew the fringe as hair, a caterpillar's fur round
          // the tower. Only ever a modulation of how much the shell holds and
          // of the face's brightness, never a surface the march must find —
          // taken as surface, a scale this fine sparkled as it drifted
          float fw = 0.0, fs = 0.0;
          float k0 = max(0.0, ceil(log(1.0 / (40.0 * 7.6 * fpc)) * 1.3478));
          if (soft * budW > 0.0) for (int j = 0; j < 2; j++) {
            float fq = 7.6 * pow(2.1, k0 + 1.0 + float(j));
            float c = 1.0 / (fpc * fq);
            float w = smoothstep(4.3, 9.07, c) * (1.0 - smoothstep(9.07, 19.05, c));
            fs += vnoise(wfB * fq + vec2(23.7 * (k0 + float(j)), 3.1)) * w; fw += w;
          }
          fib = fw > 0.0 ? fs / fw : 0.5;
          // (and the florets turn the face less: their folds are blurred
          // across a tenth of a cell as well, budPackQ's kc, so they stay as
          // a soft dappling rather than a pavement of little domes)
          lean *= 1.0 - 0.6 * soft;
          rec = clamp(rec, 0.0, 1.0);
          bump *= bumpS;
        }
        if (!hit && fmax > -wE - bump - 1.4 * sW) {
          // (a ray that grazed the outline: how near it came, read exactly.
          // Through the filter the nearest pass moved in its steps as the
          // lobes drifted, and the fade at the outline with it)
          zL = gmax >= fmax ? zg : zmax;
          fmax = cbRay(zL);
        }
        // The fade at the outline, across the shell as well (fo: how near
        // the ray came, the florets' domes counted in). Its tufts move the
        // shell's edge in and out a little — only once the ray is clear of
        // the surface itself, so a ray that meets it is still the whole
        // cloud — and mostly thin it or thicken it in place: pushed out by
        // as much as the shell is deep, the tufts stood off the tower as
        // specks of cloud in the sky, where a density that only thins can
        // never leave anything past the shell's edge
        float fo = fmax + bump;
        fo += (fib - 0.5) * 0.8 * sW * smoothstep(0.0, -0.5 * sW, fo);
        thin = smoothstep(0.0, -wE - sW, fo);
        m = smoothstep(-wE - sW, 0.0, min(fo, g_cbY.z)) * clamp(1.0 + (fib - 0.5) * 3.0 * thin, 0.0, 1.0);
        // A ray that passes inside a turret's bare column and still misses
        // has only gone through a crease the lobes cut through the column's
        // edge, where nothing stood behind it: a crack of sky, a pixel or two
        // wide, down a seam of the tower. The lobes' creases are folds in the
        // surface, not slots through it, so it is cloud, lit as the surface
        // the ray came nearest (but not lined: see behind). Not where the
        // cap under a spreading anvil or the base cuts the columns: a ray
        // there misses them rightly. (And it is the cloud's body, not its
        // shell: taken by how far it passed off the surface for the shell's
        // thin outer edge, it was lit through, toward the sun and the sky,
        // and the crease came out a jagged streak of sky-blue and white down
        // the middle of the tower)
        if (!hit) {
          crack = smoothstep(0.003, 0.015, min(mix(bare, min(bare, g_cbY.x), g_cbP.z), g_cbY.z));
          m = max(m, crack);
          thin *= 1.0 - crack;
        }
      }
      // just outside a backlit rim the tower's last wisps, too thin to see,
      // scatter the sun forward into a glow hugging the silhouette — read off
      // how near the ray could come to it, and laid under the tower.
      //
      // Read three tenths out, which is further than the turrets this pixel
      // looks up are exact: the four nearest in a row are, out to a cell
      // and a half, and the march needs no more — but the glow reaches out
      // past that, and as the next turret along took the place of the one
      // two cells off, the nearest the ray came jumped by a tenth or two
      // where the glow was still half on. Against a high sun, round to the
      // side of a turret, it was a pale panel laid over the blue, ruled
      // off up the sky where the window moved on and across it where the
      // skirt's turrets stop being looked up. So the glow reads the turrets
      // from fA: the same distances, each of the two at the ends of the
      // window drawn off by the whole of the glow's reach as it nears
      // leaving (the skirt's too as the height they stop at comes up),
      // and it falls to nothing under the base and where no turret
      // stands, before the tower stops being read there at all
#ifdef FEAT_BACKLIT
      float aura = smoothstep(-0.30, 0.0, min(fA + 0.6 * A + 0.0125, 10.0 * (ty - baseY)))
                 * smoothstep(0.0, 0.02, max(headY - baseY, skTop - baseY - 0.004)) * (1.0 - m) * auraW;
      if (aura > 0.001) {
        OVERM(rimC * 1.2, aura * 0.45, MV_AZ(0.15));
      }
#endif
      if (m > 0.001) {
        vec3 P = vec3(0.0, ty, zL);
        // the sun in the column's frame: across it (along the azimuth), up,
        // and on through it away from the eye
        vec2 hz = normalize(rd.xz + vec2(1e-5, 0.0));
        vec3 Ls = vec3(dot(sunDir.xz, vec2(hz.y, -hz.x)), sunDir.y, dot(sunDir.xz, hz));

        // ── The light's way in ──
        // Beer–Lambert along the way to the sun, read at five distances — a
        // floret's, a lobe's, two a turret's and the tower's — each standing for
        // the stretch before it, each read softer the further off it is (a
        // cone rather than a line: the shadow of a lobe a long way toward the
        // sun is a soft one) and with only the scales that can still tell at
        // that distance. A point on a bulge's sunward side looks out into the
        // sky at every one of them and is lit; one in the fold behind it
        // looks through the bulge and is not. That is the cauliflower's
        // modelling — bright domes over blue folds — which no tilt of a
        // painted normal gave. (The long ones count for less than their
        // length: over a turret's width the light has scattered round
        // whatever lobe stood in its way.)
        //
        // The nearest of them lie within a hundredth or two of the surface,
        // where it is as good as the plane it touches: they read the body off
        // that plane (F, the whole body and its slope where the ray met it).
        // A lobe off, the bare body is still the plane it touches here (B),
        // with the coarse lobes laid on it; only a turret's width or more
        // toward the sun, where the other turrets are what stands in the way,
        // is the bare body read whole
        vec4 B, F;
        vec4 tn = cbNear(zL, Ls, wEs, false, B, F);
        // (The longer ones read fewer scales than they could: the finer
        // lobes swell the surface by no more than a fifth of the window the
        // turret-wide tap reads it through, and the coarse ones by a fifth of
        // the tower-wide one's — what they hold back is the same to within a
        // shade, at two scales of noise fewer a pixel. The lobe-wide one, and
        // the sky's a lobe up, read the coarse scale alone: the fine one is
        // half a lobe across and swells the surface by a third of their
        // window, and the light it gave them is the florets' business)
        float t3 = smoothstep(-0.050, 0.050, cbFinish(B.x + 0.120 * dot(B.yzw, Ls), P + Ls * 0.120, 1.0, 0.050));
        float t4 = smoothstep(-0.120, 0.120, cbFinish(cbBare(P + Ls * 0.300), P + Ls * 0.300, 0.0, 0.120));
        // ...and whether another turret stands behind this one, a few
        // hundredths further along the ray (the bare turrets). How near the
        // outline this is (bare) is how near the ray passes the turrets'
        // axes, which is small along the seam where a turret in front meets
        // one behind as well as at the true outline: there the margin let
        // the sky through, and the lining lit up, in thin lines down the
        // inside of the tower. (Read off the turrets as bodies, which the
        // light holds anyway: read along the ray, as the march reads them,
        // the march's own numbers had to be kept to here, and the whole
        // shader ran a sixth slower for the room they took.) Only near the
        // outline: everything that reads it is gone 0.07 inside
        float behind = bare < 0.07 ? smoothstep(-0.02, 0.04, cbBare(P + vec3(0.0, 0.0, 0.06))) : 1.0;
        behind = max(behind, crack);
        // Where the edge of a turret in front fades over the face of one
        // behind (cF), the light is read on both — the face behind, where
        // the ray met it, and the edge, where the ray passed nearest it —
        // and the readings blended by how much of the edge shows: a soft
        // cloud's edge over another, lit as each is. The point the light
        // was read at used to slide from the one to the other through the
        // air between them, where neither surface is: in the crease the
        // taps found the edge overhanging it and the faces either side
        // turned away from the eye, and every seam was drawn in a thin dark
        // or light line, a pixel or two wide, that the softer tower's
        // softer turns round it left plain to see. Only the near reading is
        // taken twice (the turret-wide taps and the tower-wide one see the
        // same tower from either point, near enough), and the edge's only
        // across the few pixels it fades over
        if (cF > 0.0) {
          vec4 B1, F1;
          vec4 tf = cbNear(zF, Ls, wEs, true, B1, F1);
          tn = mix(tn, tf, cF);
          B.yzw = mix(B.yzw, B1.yzw, cF);
          F.yzw = mix(F.yzw, F1.yzw, cF);
        }
        // (out in a soft shell the light has little cloud to cross, toward
        // the sun or the sky: the fringe is lit through, not shaded)
        float tau = CBV_SIGL * (tn.x + 0.040 * t3 + 0.080 * t4) * (1.0 - 0.6 * thin);
        float ambVis = exp(-CBV_SIGA * (0.07 * tn.y + 0.04 * tn.z) * (1.0 - thin));
        float alphaV = 1.0 - exp(-CBV_SIGV * (0.003 + 0.020 * tn.w));

        // ── Its light ──
        // The palette is the 2D tower's (cloudLight), at the same authored
        // level: a face lit square by the sun about its head's white, the
        // shade the sky's light, blue-grey, and less of it in the folds
        vec3 ambient, glow, sunL, shade, moon, leaden;
        float diffuse;
        cloudLight(dayF, nightM, sunsetF, cloudSun, 0.3, ambient, glow, sunL, shade, moon, leaden, diffuse);
        float gain = mix(1.0, 0.82, dayF);
        // (the sky a face turned from a low sun sees is the far side of it,
        // the dim one: against the sun the mass goes dark, in the shade's
        // color, as the 2D tower's does.) With the sun down the sky's light
        // is all there is, and the tower takes it as the 2D one does, half
        // way to the shade's, the moon's a light share of it: lit by the
        // whole sky and most of the moon, a tower at night came out as
        // light as the glow over the horizon behind it, and stood in it
        // as nothing at all
        vec3 sky3 = mix(mix(ambient + glow, shade, 0.6 * (1.0 - dayF)), shade * 0.75, backT);
        vec3 deep = shade * mix(0.80, 0.50, backT);
        vec3 tcol = mix(deep, sky3, ambVis) + moon * (0.1 + 0.2 * ambVis);
        // The face's own turn, off the plane F gives: which way it looks (n:
        // across, up, toward the eye negative). The sky's light comes from
        // above, so a face turned up sees more of it than one turned down —
        // what still models a floret the sun does not reach, and the taps,
        // all of them a floret or more off, cannot tell from one pixel to
        // the next; and the sun's falls off across a dome as it turns away,
        // past the terminator the taps find (wrapped, as a cloud's light is,
        // through its outer hundred metres). So every lobe keeps a lit cap and
        // a dimmer flank even where nothing stands between it and the sun:
        // read off the taps alone, a face square to the sun was one flat white
        float gl = length(F.yzw);
        vec3 nrm = gl > 1e-4 ? -F.yzw / gl : vec3(0.0, 0.0, -1.0);
        nrm = normalize(nrm + vec3(dot(lean, vec2(dirc.y, -dirc.x)), dot(lean, dirc), 0.0));
        // (the sun's fall-off across a dome read off the face half turned
        // back toward the eye: a cloud's rim is its thin outer skin, lit
        // through rather than shaded as a ball's limb is, and taken edge-on
        // every turret's rim came out a dark line drawn round it)
        // (softer, it wraps further round: the outer hundred metres it is
        // lit through are deeper in a fuzzy cloud, and the turn modelled
        // less by the face's own nrm.y and its florets' recesses)
        float wrap = smoothstep(-0.55 - 0.25 * soft, 1.05 + 0.10 * soft, dot(normalize(nrm + vec3(0.0, 0.0, -1.0)), Ls));
        tcol *= (0.84 + (0.40 - 0.10 * soft) * nrm.y) * (1.0 - 0.5 * (1.0 - 0.5 * soft) * rec);
        // The sun's share: what comes straight through, and what comes after
        // scattering many times over, as a second and a third much fainter
        // extinction — what keeps a fold a luminous grey rather than a hole,
        // and lights the shade side a little. The phase is two Henyey–
        // Greenstein lobes, forward (g 0.6) and back (−0.3), normalised to
        // a face lit from the side: the back lobe is the near-white of a face
        // lit from behind the eye. Only a share of it on the dense faces,
        // where the light has scattered too often to remember its way in
        float cosT = dot(rd, sunDir);
        float hgF = 0.64 / pow(1.36 - 1.2 * cosT, 1.5);
        float hgB = 0.91 / pow(1.09 + 0.6 * cosT, 1.5);
        float ph = mix(hgF, hgB, 0.35) / 0.537;
        float Tsun = exp(-tau);
        // (a softer cloud's light diffuses further into its folds: the
        // first of the many-times-scattered terms dies off more slowly)
        float ms = 0.55 * exp(-(0.12 - 0.04 * soft) * tau) + 0.20 * exp(-0.03 * tau);
        // the powder look: the thin outer skin scatters less of the light
        // back than the cloud under it, a slightly darker rim just inside a
        // sunlit edge — only where the light comes from the eye's side
        float powder = mix(1.0, 0.75 + 0.25 * alphaV, 1.0 - smoothstep(-0.2, 0.6, cosT));
        // (and in the shade the light scattered many times over is most of
        // what there is: the 2D tower's shaded faces carry a third of the
        // sun's light, the luminous blue-white of a sunlit tower's shadow
        // side. Read off the taps' extinction alone the lower body, under
        // the heads that shade it from a high sun, sank into a flat dark
        // grey band; so the shade takes more of the scattered light the
        // less of the direct it has. And not only the light the taps let
        // through after many scatterings: the 2D tower's shade carries a
        // third of the sun's light whatever stands over it, and read off
        // the taps alone the vol's body under its heads stood a good tenth
        // greyer than the 2D tower's from the foot to half way up. So the
        // shade has a floor of the scattered light, less where the sky is
        // shut out — a fold keeps its depth)
        tcol += sunL * (0.48 * Tsun * mix(0.15 + 0.10 * soft, 1.0, wrap) * mix(1.0, ph, 0.25) + ((0.13 + 0.55 * (1.0 - Tsun)) * ms + 0.28 * (1.0 - Tsun) * (0.4 + 0.6 * ambVis)) * (1.0 - 0.35 * rec))
              * powder * (1.0 - diffuse * 0.75);
        // and where the cloud is thin enough that the light comes on through
        // it toward the eye: the silver lining, hottest by the disc. Thin is
        // the outermost of the outline — the lobes standing out past the bare
        // turrets, and the skin over them — where the light scattered on
        // forward has little cloud left to cross; a few taps toward the sun
        // find the thin skin there but not the forward-scattered glow that
        // spreads a little way in from it, so that is laid on by how near
        // the outline is
        float rimW = (1.0 - smoothstep(-0.01, 0.05, bare)) * (1.0 - behind);
        // (and the soft shell is outermost of all: as thin as cloud gets)
        rimW = max(rimW * rimW, thin * (1.0 - behind));
        tcol += rimC * min(hgF / 0.40, 8.0) * (0.10 * Tsun * (1.0 - alphaV * 0.85) + 0.10 * rimW * exp(-0.12 * tau))
              * (1.0 - diffuse);
        // (a soft face is fleecy rather than bumpy: the tufts that fray its
        // shell dapple its light a little, a few pixels across)
        tcol *= gain * (1.0 + (fib - 0.5) * 0.18 * soft * (1.0 - thin));

        // Less light reaches lower down a column kilometres thick than any
        // few taps can find: it comes in at the top and the sun side and is
        // spent on the way down. So, as the 2D tower does, the color sinks
        // toward the sky-lit base — but only over the foot of the cloud, the
        // last few hundred metres over the base in the shadow of the rest.
        // Run over the lower half and more, as it was, the whole body sank
        // into one long smooth grey band under white heads
        float cloudH = max(max(topL, skTop) - baseY, 0.04);
        float depth = 1.0 - smoothstep(baseY, baseY + min(cloudH * 0.30, max((anvilTop - baseY) * 0.35, 0.10)), ty);
        depth = mix(depth, 1.0 - smoothstep(baseY, baseY + (skTop + 0.02 - baseY) * 0.6, ty), skW);
        vec3 base = (mix(ambient, shade, 0.5) + moon * 0.3) * gain;
        tcol = mix(tcol, base, depth * depth * 0.8);
        // and right over the base the underside itself, flat and turned away
        // from the sky: the darkest band of the whole cloud
        float under = 1.0 - smoothstep(baseY, baseY + min(0.028, cloudH * 0.25), ty);
        tcol = mix(tcol, deep * gain * 0.95, under * 0.70);
#ifdef FEAT_BACKLIT
        // ── Against the sun ── (as the 2D tower's: see there)
        // The face turned this way is in the tower's own shadow, and what
        // comes through it has crossed kilometres of cloud: the mass goes
        // dark in the shade's color, its florets still told apart by which
        // way each turns to the sun, and only the rim — the outermost of the
        // outline, where the light has little cloud left to cross — blazes in
        // the sun's own color. Read off the taps alone a tower over a low sun
        // came out a flat lavender-grey, the multiply scattered light the
        // taps let through lighting the whole face evenly. With the sun round
        // to the side the lining keeps to the edge that faces it, and the
        // flank turned to the sun takes it straight, gold over the shade
        if (backT > 0.0) {
          // how far the light had to come: deep in the outline and low down
          // (bare, how far inside the turrets this is), less in a fold
          float through = clamp(smoothstep(0.0, 0.10, bare) * (0.62 + depth * 0.35) - (1.0 - ambVis) * 0.30, 0.0, 1.0);
          vec3 dark = (shade * mix(0.95, mix(0.55, 0.66, side), through) + moon * 0.3) * gain;
          float latL = max(length(Ls.xy), 1e-3);
          float toSun = dot(nrm.xy, Ls.xy) / latL;
          dark *= mix(0.84, 1.16, smoothstep(-0.45, 0.60, toSun)) * mix(0.72, 1.0, ambVis);
          float fwd = exp(-sunAng * 5.0);
          // the turrets' own turn, with no lobe on it: the flank's side
          float bl = length(B.yzw);
          vec3 nB = bl > 1e-4 ? -B.yzw / bl : vec3(0.0, 0.0, -1.0);
          float edgeS = dot(normalize(nB.xy + vec2(1e-4, 0.0)), Ls.xy / latL);
          float margin = (1.0 - smoothstep(0.0, 0.06, bare)) * (1.0 - behind);
          float rimB = (1.0 - smoothstep(-0.01, 0.07, bare)) * (1.0 - behind);
          // (the soft shell's tufts are lining too, the sun through them)
          rimB = max(rimB * rimB, thin * (1.0 - behind)) * mix(0.70, 1.0, fwd);
          rimB *= mix(0.55, 1.0, smoothstep(-0.45, 0.60, toSun)) * mix(0.70, 1.0, ambVis);
          rimB *= mix(1.0, smoothstep(-0.15, 0.70, edgeS), side);
          dark += cloudSun * fwd * fwd * 0.25 * (1.0 - through * 0.7);
          vec3 bcol = mix(dark, rimC * (1.7 + 0.8 * fwd), rimB);
          float facing = max(edgeS, 0.0);
          // (Every turret has a flank turned to the sun, where the 2D tower
          // has the one, its outermost: so a turret's takes the sun only as
          // far as the light gets to it past the turrets standing between
          // it and the sun, which the taps read. Taken off its own turn
          // alone, the inner turrets' flanks lit up as broad, smooth gold
          // fields the color of the sky round the sun, and read as the sky
          // showing through the tower in arches. And its florets still turn
          // it, as they turn the shade round it)
          float flank = side * max(smoothstep(0.45, 0.85, smoothstep(-0.32, 0.48, dot(nB, Ls))) * smoothstep(0.10, 0.55, Tsun),
                                   margin * smoothstep(0.05, 0.45, facing));
          vec3 litF = (shade * 0.35 + sunL * (0.80 + 0.40 * facing) + moon * 0.3) * gain
                    * mix(0.62, 1.0, smoothstep(-0.30, 0.70, dot(nrm, Ls))) * (1.0 - 0.6 * rec);
          bcol = mix(bcol, litF, flank * (1.0 - rimB));
          tcol = mix(tcol, bcol, backT);
        }
#endif
        tcol = mix(tcol, leaden, gloom * 0.85);
        tcol += flash * vec3(0.75, 0.80, 1.0) * 0.55;

        // ── Aerial perspective ── (as the 2D tower's)
        vec3 airCol = skyWeather(airSky, dayF, gloom);
#ifdef FEAT_BACKLIT
        airCol = mix(airCol, mix(ambient, cloudSun, mix(0.55, 0.30, side)) * gain, backT);
#endif
        float far = mix(1.6, 1.0, smoothstep(0.20, 0.60, max(topL, skTop - baseY)));
        float airD = mix(pow(cbS, 0.6), 1.0, smoothstep(baseY, ceilN, ty));
        float air = 1.0 - exp(-(0.35 + 0.40 * u_haze) * 0.12 * far * airD / max(rd.y, 0.02));
#ifdef FEAT_BACKLIT
        air = mix(air, min(air * mix(1.0, 0.55, side), 0.55), backT);
#endif
        tcol = mix(tcol, airCol, air);

        // the thin of a soft margin lets the sky through; a crisp one, a
        // sunlit head's, stands solid to its outline. And the last low
        // remnant of a storm that is running out thins away (see cbLive)
        // (only at the outline itself: a thin edge well inside it has more of
        // the tower behind it, and through it the sky showed as cracks)
        // (and never where the march met a turret behind the edge it passed)
        m *= mix(1.0, alphaV, (0.3 + 0.7 * sv) * (1.0 - smoothstep(0.0, 0.03, bare)) * (1.0 - behind) * step(cF, 0.0));
        m *= smoothstep(0.03, 0.35, stand);
        cbMask = clamp(m, 0.0, 1.0);
        OVERM(tcol, cbMask, MV_AZ(0.15));
        cbCol = tcol;
        cbBack = backT;
      }
    }
    // The crossfade's second draw (cbXfadeSkip): where neither tower's gate
    // above lets it stand — the same gate, read off the same skyline — and no
    // plate was laid on, everything from here on is the 2D variant's own
    // picture, which the first draw has already put there
#ifdef CLOUD_SPLIT
    else if (u_xfade > 0.0 && u_cloudMode < 0.5 && anvSeen <= 0.0) { FRAG_OUT = vec4(0.0); return; }
#else
    else if (u_xfade > 0.0 && anvSeen <= 0.0) { FRAG_OUT = vec4(0.0); return; }
#endif
#else
    // Where neither row stands above the base, and under the base itself,
    // there is nothing to draw — the envelope tops out at the base, and the
    // anvil's flare is gated on the head — so the whole lobe stack, the
    // costliest thing in the shader, is skipped there. Under the base is
    // most of a framed shot, and that more than pays for the turrets
    if (!over && (headY > baseY || skTop > baseY + 0.004) && ty > baseY - 0.03) {
      // only let the lobes act where a tower stands. Otherwise a single
      // sphere clears the threshold even in open sky away from any tower, and
      // a white bubble floats there on its own. Read off the turrets'
      // skyline, not the thrust here: a turret reaching over a stretch where
      // the thrust is low would otherwise stand bald
      float near = smoothstep(0.02, 0.24, headY);
      // the skirt's own field: its top less the height, a little steeper
      // than the tower's, with the same lobes laid on it. Kept solid in its
      // lower half, so every turret stands on the base
      float skH = max(skTop - baseY, 1e-3);
      // (a turret too low to tower over its own base is no congestus, only a
      // flat grey smear along the horizon: none at all, then. Judged by the
      // height it stood to before the storm began to sink: sinking, it goes
      // down with the towers and thins away with them, rather than being
      // dropped on its own as it passes that height)
      float skP = smoothstep(0.025, 0.06, skStood);
      // Every lobe below is laid on scaled by near or by skP, so where no
      // turret stands near and no skirt stands either they add nothing: the
      // field is the bare envelope, too far under the edge to draw (m is 0
      // there, and nothing is shaded), and once clear of the base the base's
      // fray cannot cut it. Yet against the sun that field is still read, for
      // the glow round the rim (aura) — over the whole lower sky on the
      // sun's side. So there the lobes are not read at all
      bool lobes = near > 0.0 || skP > 0.0 || ty < baseY + 0.04;
      // the mass itself. A domain-warped 2D field does double duty as both
      // silhouette bumpiness and internal grain.
      // warping is meant to break up the overall shape. Applying the same
      // amount at every scale stretches even fine lumps in the same direction,
      // reading as a diagonal smear.
      // weaken the distortion the finer the scale, to keep it round
      vec2 warp = vec2(0.0);
      // The middle lobes are read first where they push the flanks out
      // (flank, below), before anything else is known; elsewhere only once
      // the ray is known to come near the cloud
      vec3 pMid = vec3(0.0);
      vec4 kMid = vec4(0.0, 0.0, 1.0, 0.0);
      vec2 dW = vec2(0.0);
      // How much of the sky a pixel spans, in the lobes' cylinder: the
      // pixel's angle (pxA) times the cylinder's own scale there, which is
      // conformal — |cyl| over cos(elevation) a radian, either way. The
      // folds between the lobes are drawn a pixel or so wide off it, and the
      // florets laid on below are as fine as it allows
      float pxA = PX_ANGLE(rd);
      float fpc = pxA * length(cyl) / sqrt(max(1.0 - rd.y * rd.y, 1e-4));
      const float FOLD = 1.6;
      // (only where the push can tell: not where no turret stands near, and
      // not where the skyline already stands so far over the cap that the
      // cap takes it whatever the push does)
      bool flank = near > 0.0 && headY < capV + 0.10;
      if (flank) {
        warp = vec2(fbm4(cyl * 1.5 + u_evo * 0.30),
                    fbm4(cyl * 1.5 + 31.0 - u_evo * 0.25));
        dW = lobeWobble(cyl + 0.42 * warp);
        pMid.x = lobePack((cyl + 0.42 * warp + dW) * 1.55 + 13.0, 0.78, fpc * 1.55 * FOLD, dirc, kMid);
      }
      float bMid = pMid.x;
      // ── Lobes on the flanks ──
      // A turret's flank is steep, and the lobes laid on below as a lift and
      // a dent in height barely move a steep flank sideways: the flanks came
      // out smooth walls. So the row is read once more with the azimuth
      // pushed one way or the other by the middle lobes — a lobe swells the
      // flank by its own round shape wherever the push is toward the turret
      // — and the taller of the two kept: a bulge, never a bite, so nothing
      // on the flank comes loose. Over a level head the push barely changes
      // the height, so it lifts no scraps off it
      if (flank) {
        float headB = turretRow(azT + (bMid - 0.60) * 0.06 / (cosEl * cbS), ${TOWER_TURRETS.toFixed(1)}, 1.0, cosEl, cbS);
        headY = max(headY, mix(headY, min(headB, mix(baseY, headB, stand)), near));
      }
      // Nor does a turret run on far past the tropopause. Under an anvil
      // the ceiling below flattens it into the plate; a tower with no
      // anvil keeps its head round (see the tropopause, below), and there
      // the leading turret, its neighbors slumped, stood up past the
      // ceiling alone as a finger. So the skyline is eased into a dome
      // over the tropopause instead: a little over it at the tower's core,
      // where its thrust is strongest, sinking to it toward the flanks —
      // rounded over, never cut flat (capV, above)
      float hv = clamp(0.5 + 0.5 * (capV - headY) / 0.10, 0.0, 1.0);
      headY = mix(capV, headY, hv) - 0.05 * hv * (1.0 - hv);
      // The envelope: positive under the turrets' skyline, zero on it — the
      // old "thrust − height", with the turrets standing in for the thrust
      float envT = headY + 0.6 * headY * headY - hgt;
      // The tower's life (see decay, above), read only on and near the
      // tower itself: nothing outside it has a use for it
      if (mass > 0.40 && envT > -0.15) {
        float gain0 = 1.05 + 1.35 * cbAmt;
        float massP = cbProfile(azw, 0.0).y;
        float riseN = pow(max(mass - 0.42, 0.0) * 4.6, 1.5) * gain0;
        float riseP = pow(max(massP - 0.42, 0.0) * 4.6, 1.5) * gain0;
        float here = smoothstep(0.40, 0.46, mass) * smoothstep(-0.15, -0.10, envT);
        // Measured against the tower's own size, and dying only once it
        // has lost a good part of itself: read as a bare difference, a big
        // tower moved past the threshold at the least change, so every one
        // was either climbing or sinking — half the storm dying at any
        // moment, and a tower soft and slumped from the moment it passed
        // its peak. A grown tower holds its height a while; it is the
        // shrinking remnant of one, late in its life, that wastes away
        float rel = (riseN - riseP) / max(max(riseN, riseP), 0.8);
        decay = smoothstep(0.30, 0.65, -rel) * here;
        growth = smoothstep(0.08, 0.35, rel) * here;
      }
      // (a dying tower's lobes slump: shallower, all of them)
      near *= 1.0 - 0.45 * decay;

      // ── The anvil's column ──
      // The anvil itself is a plate of its own (anvilPlate, laid below), but
      // it has to stand on something: a turret that reaches the tropopause
      // under a plate carries its column on up to it, where the ceiling
      // below flattens it into the plate's root. Only where a turret got
      // near — a column raised over the notch between two turrets, above
      // the lower one's head, stands in open sky. (It used to lift the air
      // in a window under the cap instead, and wherever that left the air
      // just short of cloud the lobes broke it into a spray of crumbs.)
      float flareA = 0.0;
      if (feed > 0.001) {
        flareA = feed * smoothstep(anvilTop - 0.20, anvilTop - 0.08, headY);
        float headF = mix(headY, max(headY, anvilTop), flareA);
        envT = max(envT, headF + 0.6 * headF * headF - hgt);
      }
      // ── The tropopause ──
      // Nothing climbs past it, so the envelope is capped there: a ceiling
      // meeting the turrets in a rounded shoulder. Capped before the lobes
      // are laid on, so they ruffle it as they do a head — cut after them,
      // it left their tips standing clear of it as a spray of crumbs over the
      // anvil. It falls away twice as steeply as a head does: the anvil's top
      // is a broad flat, and the thin crust a head's slope leaves under its
      // edge, laid that wide, the lobes' dents still broke into crumbs.
      //
      // ── Overshooting top ──
      // Over the strongest updraft of a mature tower the air coasts on past
      // the tropopause before it sinks back: a small dome stands over the
      // flat of the anvil. Only over the very core of the thrust, where the
      // mass stands highest — every turret of a grown tower reaches past the
      // tropopause, and lifting the ceiling under all of them only raised
      // the whole anvil — and only where a turret actually got there
      float shoot = 0.06 * smoothstep(0.60, 0.70, mass) * smoothstep(0.0, 0.15, headY - anvilTop)
                  * smoothstep(0.3, 0.7, cbAmt);
      //
      // But only where the anvil is spreading. A tower that has no anvil
      // to give its top to keeps the rounded head its turrets give it,
      // and may stand a little proud of the tropopause the way a strong
      // updraft carries one: capped all the same, a grown tower with no
      // anvil read as a mesa, its crown cut flat against an empty sky
      float ceilT = (anvilTop + shoot - ty) * 3.8;
      float hc = clamp(0.5 + 0.5 * (ceilT - envT) / 0.12, 0.0, 1.0);
      float capW = smoothstep(0.0, 0.5, feed);
      envT = mix(envT, mix(ceilT, envT, hc) - 0.12 * hc * (1.0 - hc), capW);
      hc = mix(1.0, hc, capW);
      float fieldS = (skTop - ty) * 2.5 - 0.03 - (1.0 - skP) * 0.4;
      // ── Clear of the tower ──
      // Where the envelope, capped, has fallen below the edge by more than
      // any lobe can lift it (they swell only within a band of it) and the
      // skirt's has too, the ray meets no cloud: the lobes need not be read
      // at all. Most of a tower's column above its crown is that, and the
      // lobes are the dearest thing in the shader. (Against the sun, again,
      // out to where the glow round the rim can still show)
      float fieldU = max(envT, fieldS);
      if (fieldU > -0.08 || ty < baseY + 0.60 * skH || auraW * smoothstep(-0.90, -0.11, fieldU) > 0.001) {
        // the silhouette is cut from a sum of spheres (round lobes). But spheres
        // have zero high-frequency content, so alone the silhouette becomes an
        // endlessly smooth blob and detail disappears.
        // layer high-frequency noise at small amplitude to fray the edge while keeping the lobes round.
        // the two just handle different sizes — neither can be dropped.
        // lobes need at least 3 scales. With only 2, zooming in reveals no new
        // structure, just a stretched-out smear.
        // cauliflower looking "still cauliflower no matter how close you get" is
        // because the same shape repeats in a nested way.
        // kept separate per scale since shading shifts each one differently.
        // Each is read as a pack as well as a sum (lobePack): the sum for the
        // silhouette, the pack for the face's light. (There was a coarser
        // scale still, of lobes wider than a turret, read only for shading;
        // its smooth swells and the soft pools of shadow read off them were
        // most of the airbrushed putty the tower had become, and it is gone —
        // the turrets carry that size, and the tower's own turn its light)
        // (unread where they cannot act, above: the values left there make no
        // fray at the base)
        if (lobes && !flank) {
          warp = vec2(fbm4(cyl * 1.5 + u_evo * 0.30),
                      fbm4(cyl * 1.5 + 31.0 - u_evo * 0.25));
          dW = lobeWobble(cyl + 0.42 * warp);
          pMid.x = lobePack((cyl + 0.42 * warp + dW) * 1.55 + 13.0, 0.78, fpc * 1.55 * FOLD, dirc, kMid);
          bMid = pMid.x;
        }
        vec2 wf = cyl + 0.14 * warp;   // fine scale
        vec3 pFine = vec3(0.0), pMicro = vec3(0.0);
        vec4 kFine = vec4(0.0, 0.0, 1.0, 0.0), kMicro = vec4(0.0, 0.0, 1.0, 0.0);
        float fine = 0.47, wisp = 0.5;
        if (lobes) {
          pFine.x  = lobePack(wf * 3.60 + 41.0, 0.74, fpc * 3.60 * FOLD, dirc, kFine);
          // a fourth octave: real cauliflower is bumps-on-bumps down past what the
          // eye can separate — stopping at three reads as sculpted foam. Each
          // octave roughly halves the size and the weight
          pMicro.x = lobePack(wf * 7.60 + 97.0, 0.72, fpc * 7.60 * FOLD, dirc, kMicro);
          fine = fbm(wf * 5.5);

          // a very fine fray at the edge. Riding this inside the blurred alpha
          // band gives a "blurry, yet detailed" edge. Cheap: just two vnoise calls
          wisp = vnoise(wf * 13.0) * 0.62 + vnoise(wf * 27.0 + 7.0) * 0.38;
        }
        float bFine = pFine.x, bMicro = pMicro.x;
        // The lobes ride on the turrets as bumps on bumps, each scale laid on
        // the surface the scale above it left (lobeLayer): a floret can only
        // sit on a lobe, and a lobe only on the turret. Each is centered on its
        // own mean, so the surface swells and dents about the turret rather
        // than inflating past it. The coarse octave is left out: a coarse lobe
        // is wider than a turret, and laid on one it only swells the whole cap
        // evenly — the turrets carry that scale now
        // (no swellings on the anvil's flat: over a top that broad every gap
        // between them let one stand clear as a crumb — there they only dent)
        float field = lobeLayer(envT, (bMid - 0.60) * near, 0.07, 0.05, hc);
        float fineN = (bFine - 0.54) * 0.82 + (fine - 0.50) * 0.72;
        // (and the same surface with the florets laid on at three quarters
        // and no grain: where the edge goes soft, see the mixed edge below)
        float fieldM = lobeLayer(field, fineN * 0.75 * near, 0.05, 0.035, hc * 0.5);
        field = lobeLayer(field, fineN * near, 0.05, 0.035, hc * 0.5);
        field = lobeLayer(field, ((bMicro - 0.51) * 0.48 + (wisp - 0.50) * 0.22) * near, 0.03, 0.02, 0.5);
        // ── No floating fragments ──
        // However tight the band, a lobe the noise raises over a dip in it can
        // still stand clear of the surface: a small grey puff with sky under
        // it. So the middle lobes are read once more a lobe's height lower, and
        // where there would be open sky there, nothing raised here may stand
        // more than a sliver above it. A swelling on the mass has the mass
        // under it and passes; only a piece with sky beneath goes
        float yB = ty - 0.03;
        float yBr = rd.y - 0.03 / cbS;
        vec2 cylB = dirc * (2.6 * cbS * sqrt((1.0 + yBr) / max(1.0 - yBr, 0.045)));
        float envB = envT + hgt - (yB + 0.6 * yB * yB);
        // (and only where it can cut: the lobes there dent no deeper than
        // 0.05, so a field already under envB − 0.01 is left as it is, and so
        // is one the floor below lifts past it)
        if (field > envB - 0.01 && field > (envT - 0.12) * 2.0) {
          float bMidB = lobesS((cylB + 0.42 * warp + dW) * 1.55 + 13.0, 0.78);
          float fieldB = lobeLayer(envB, (bMidB - 0.60) * near, 0.07, 0.05, hc);
          field = min(field, fieldB + 0.04);
        }
        // a little way inside, the mass must stay solid however the dents add
        // up: sky showing through the middle reads as moth-eaten holes (the
        // real thing is kilometres thick; only its rim is translucent). A floor
        // under the field rather than a lift: lifting it pushes the silhouette
        // out to a contour of the bare envelope, and the flanks go bald
        field = max(field, (envT - 0.12) * 2.0);
        fieldS = lobeLayer(fieldS, (bMid - 0.60) * skP, 0.08, 0.04, 1.0);
        float fieldSM = lobeLayer(fieldS, fineN * 0.75 * skP, 0.05, 0.035, 0.5);
        fieldS = lobeLayer(fieldS, fineN * skP, 0.05, 0.035, 0.5);
        fieldS = lobeLayer(fieldS, ((bMicro - 0.51) * 0.48 + (wisp - 0.50) * 0.22) * skP, 0.03, 0.02, 0.5);
        float skBase = smoothstep(0.60, 0.15, (ty - baseY) / skH) * 0.50 * skP;
        fieldS += skBase;
        // the two are one cloud: whichever reaches further
        float skW = smoothstep(-0.10, 0.10, fieldS - field);
        field = max(field, fieldS);
        // and nothing below the base. A nearly straight line, frayed only a
        // little by the finest grain — a base is ragged at close range, but
        // from where this is seen it is ruled across the tower
        float baseFray = (wisp - 0.50) * 0.010 + (fine - 0.47) * 0.016;
        field = min(field, (ty + baseFray - baseY) * 25.0);
        // the edge should fade thin, not cut sharp — a sharp cut reads as a
        // pasted-on cutout. But too wide a band wraps the whole mass in fog and
        // the cloud never reads as a solid object: photos show a sunlit head
        // whose boundary is crisp with only a thin frayed fringe. Keep the band
        // narrow, and let wisp/fine (already folded into field) supply the fraying.
        //
        // The envelope only climbs about 1.5 a radian, so where the lobes lie
        // smooth over it the old ramp spread a fifth of a radian wide: whole
        // caps went glassy, the sky showing through them. So the ramp is read
        // off a steepened field, and it is all but done at the silhouette —
        // the fade is outside it; inside, the cloud is opaque at once
        // (crisper yet on a young tower; a dying one's edge goes soft, the
        // sky showing through its wasting margins)
        //
        // How wide the fade is, though, is better said on the screen than in
        // the field. Across the silhouette the field climbs some 25 a radian
        // where the lobes lie on it (a few where the bare envelope makes the
        // edge, well over a hundred along a floret's rim), and more as a
        // storm stands further off and its lobes come smaller on screen; at
        // the resolution a background is drawn at, that band was under a
        // pixel along most of a tower's lobes — a cut-out — and a cut that
        // falls between two pixels flips one of them on and off as the tower
        // drifts and grows: the head's edge crawled. So the fade is a width
        // in pixels, turned into the field's measure by how much field a
        // pixel of the edge typically crosses here (slope; the base's ruled
        // line, a climb of 25, is steep wherever it is).
        //
        // And how wide, in the sky: a sunlit head is crisp, a couple of
        // pixels at 1080p; down the flanks and toward the foot the cloud is
        // older and more mixed with the air round it, its edge more diffuse;
        // a storm further off is behind more air, and softer still. Never
        // under two or three pixels at the typical slope (the steepest rims
        // get about one even so), nor narrower than the band always was.
        //
        // The fade starts where it always did, just outside the silhouette,
        // and widens inward — the cloud is opaque a few pixels in, not at
        // once. Its outer edge stays where it stood, so no lobe that stood
        // clear of it before (under the cut that keeps fragments from
        // floating free) shows now as a faint ghost over the sky beside it.
        // And it widens only so far, the steep and the gentle alike, or
        // where the field happens to climb slowly a cap goes glassy again
        float upE = smoothstep(0.20, 0.90, (ty - baseY) / max(headY - baseY, 0.02));
        float soft = mix(mix(2.0, 1.15, upE), 1.25, skW) * (1.0 - 0.2 * growth) + 1.2 * decay;
        float slope = pxA * cbS * max(25.0 * pow(cbS, -0.4) * (0.35 + 0.65 * mix(near, skP, skW)),
                                      25.0 * (1.0 - smoothstep(0.0, 0.04, ty - baseY)));
        float widePx = max(0.0016 * min(soft, 2.6) * pow(cbS, 0.4) / pxA, 2.5);
        float lo = -0.0275 + 0.0075 * growth - 0.03 * decay;
        float bandC = clamp(slope * widePx, 0.0425 - 0.01125 * growth + 0.03 * decay, 0.10 + 0.03 * decay);
        float m = smoothstep(lo, lo + bandC, field);
        // ── A mixed edge ──
        // Cut that way the whole outline was one line: crisp, a pixel or two
        // of ramp all round, every lobe a cut-out. A real thunderhead's edge
        // is mixed. A young head boiling up in the sun is crisp, but along
        // the rest of the outline the cloud is thinning into the air round
        // it — evaporating at its margins, older and more mixed down the
        // flanks and toward the foot, glaciating into a fibrous fringe up
        // under the tropopause, and dying all round once the tower decays —
        // and there the edge is a margin, not a line: thin cloud, the sky
        // showing through it, frayed. So how soft the edge is (sv, 0 crisp
        // to 1 soft) is read along the outline: soft low on the tower,
        // crisp toward its crown, softer on the skirt, under the ceiling and
        // on a dying tower, crisper on a growing one — and broken up by a
        // slow noise a lobe or two across, so neighbouring stretches of one
        // outline differ: one lobe crisp, the next feathered.
        //
        // The soft edge is cut from a field of its own (fieldSoft): the
        // surface with the florets laid on at three quarters and without the
        // grain. It climbs from the silhouette more slowly than the lobed
        // field, whose fine octaves make it steepest just where the edge
        // falls — read off that, any fade stayed a pixel wide however wide
        // it was asked to be. Read off the gentler one, the fade spreads a
        // few pixels in, and what of the grain and the florets' tips stood
        // beyond it comes out as thin cloud. It is a width on the screen
        // (and, close up, a width in the sky, so a near tower's soft margin
        // does not shrink to a pixel line), and it only ever thins what the
        // crisp cut drew — the silhouette stays where it stood, so no lobe
        // the cut kept from floating free returns as a ghost.
        //
        // Nor may it spread far: where both fields climb slowly a wide fade
        // turned whole florets glassy, the sky through them. So it is also
        // complete by the time the lobed field has climbed three crisp
        // fades in (teC).
        //
        // Inside the margin a fibrous noise eats into the fade — gaps between
        // strands, deepest at the outer edge, none where the cloud turns
        // solid — stretched a little along the horizon, as evaporating and
        // icing fringes are. Only ever into it, so it frays the margin and
        // lifts nothing off it; and only at a scale the screen can hold (a
        // strand under a few pixels flickers as the tower drifts), its finer
        // octave giving way first.
        //
        // All of this is the edge's alone, and only read near it: deeper in
        // the fade is done whatever sv says, and nothing here is needed
        float fieldSoft = min(max(max(fieldM, (envT - 0.12) * 2.0), fieldSM + skBase), (ty + baseFray - baseY) * 25.0);
        float bandW = cbS * max(pxA * 48.0, 0.06);
        float teC = (field - lo) / (bandC * 3.0);
        float te = max((fieldSoft - lo) / (bandW * 1.6), teC);
        float sv = 0.0, fr = 0.5;
        if (field > lo && te < 1.5) {
          float edgeN = vnoiseHQ(wf * 2.0 + vec2(3.7, 1.3)) * 0.6 + vnoiseHQ(wf * 4.4 + vec2(11.0, 5.0)) * 0.4;
          // (how far up the whole tower, not up this turret: at a turret's
          // own edge its head is always just here)
          float upT = smoothstep(0.35, 0.90, (ty - baseY) / max(topV - baseY, 0.02));
          sv = clamp(0.30 + 0.35 * (1.0 - upT) + 0.20 * skW + 0.45 * decay - 0.25 * growth + 0.30 * (1.0 - hc)
                     + (smoothstep(0.30, 0.70, edgeN) - 0.5) * 1.2, 0.0, 1.0);
          te = max((fieldSoft - lo) / (bandW * (0.4 + 1.2 * sv)), teC);
          // the strands: the cylinder's radius stretched about the horizon's,
          // so they run along it half again as long as they stand tall
          float rC = length(cyl);
          vec2 fib = dirc * (2.6 * cbS + (rC - 2.6 * cbS) * 1.6) * 22.0 + warp * 0.6;
          float frPx = 1.0 / (22.0 * 2.6 * cbS * pxA);
          fr = vnoiseHQ(fib + 5.0) * 0.6
             + (vnoiseHQ(fib * 2.3 + 29.0) - 0.5) * 0.4 * smoothstep(2.0, 5.0, frPx / 2.3) + 0.2;
          float teF = te - 1.6 * smoothstep(2.5, 6.0, frPx) * smoothstep(0.35, 0.80, fr) * (1.0 - clamp(te, 0.0, 1.0));
          m = min(m, mix(1.0, smoothstep(0.0, 1.0, teF), sv));
        }
        // the last low remnant of a storm that is running out thins away
        // rather than standing solid to its final sliver (see cbLive)
        m *= smoothstep(0.03, 0.35, stand);
        // how deep inside the cloud this is, for the shading's rim terms (the
        // lining, the margin, how far the crease shadows reach). The field
        // itself only climbs slowly inward from the silhouette, and inside it
        // still carries the kinks where two turrets meet; read raw, the rim
        // terms spread across whole faces and drew those kinks as vertical
        // seams down the tower. Steepened, and lifted well below the head,
        // where the mass is solid however the lobes lie
        float depthIn = field * 2.0
                      + 1.15 * smoothstep(1.0, 0.60, ty / max(headY, 1e-3)) * smoothstep(-0.05, 0.10, field);

        // just outside a backlit rim the air is not empty: the tower's last
        // wisps, too thin to see, scatter the sun forward into a soft glow that
        // hugs the silhouette. Laid under the tower, so the mass covers its inside
#ifdef FEAT_BACKLIT
        float aura = smoothstep(-0.90, -0.11, field) * (1.0 - m) * auraW;
        if (aura > 0.001) {
          OVERM(rimC * 1.2, aura * 0.45, MV_AZ(0.15));
        }
#endif

        if (m > 0.001) {
          // ── The sun in the tower's own frame ──
          // A face of the tower seen from here has three directions that
          // matter: along the azimuth (sideways on screen), up, and out toward
          // the eye. The sun's share of each decides the lighting: lt and lu
          // are how hard it rakes across the face — that is what models the
          // lobes — and lz is whether it falls on the face we see (> 0, the sun
          // behind the eye) or on the far side (< 0, against the sun). A high
          // sun is nearly all lu: it lights the top of every bulge and leaves
          // the flanks and undersides grey. A low sun off to one side is all
          // lt: it lights the sunward flank of every lobe and of the whole tower
          vec2 hz = normalize(rd.xz + vec2(1e-5, 0.0));
          float lt = dot(sunDir.xz, vec2(hz.y, -hz.x));
          float lu = sunDir.y;
          float lz = -dot(sunDir.xz, hz);
          float lat = length(vec2(lt, lu));
          // in cylindrical coordinates dirc is "up" and its perpendicular runs
          // along the azimuth, so this is the sun's direction across the face
          vec2 tangent = vec2(dirc.y, -dirc.x);
          // ── The face, floret by floret ──
          // The lobes are read as a pack (lobePack): at each point the one
          // in front lends the face its normal, and where it gives way to the
          // next the face turns over across a fold a pixel or so wide. Each
          // scale tilts the face of the one above it, bumps on bumps (their
          // sideways parts summed, so a floret leans out of the side of its
          // lobe), each a little less than the one above.
          //
          // Below the finest lobes the florets go on (budPack), octave after
          // octave, for as long as a floret is a few pixels across: the
          // detail stays about as dense on the screen however large the
          // tower stands, and a near tower gets more florets, not bigger and
          // smoother ones. Each octave is faded in from three pixels a cell to
          // six, so it arrives without a step as the tower draws nearer or the
          // view narrows — and the number read changes only with the camera,
          // never from one frame to the next. None of them moves the outline;
          // the grain the silhouette is frayed with stands in for them there.
          vec2 lean = kMid.xy * 1.00 + kFine.xy * 0.68 + kMicro.xy * 0.50;
          // how much of the point is a recess: a gap in a scale's pack, where
          // the cloud deeper in shows through — the coarse gaps only a little,
          // being broad: darkened as hard they were grey blots on the face
          float rec = kMid.z * 0.18 + kFine.z * 0.32 + kMicro.z * 0.28;
          for (int k = 0; k < 3; k++) {
            float fq = 16.3 * pow(2.1, float(k));
            float cellPx = 1.0 / (fpc * fq);
            if (cellPx < 3.0) break;
            float wB = smoothstep(3.0, 6.0, cellPx);
            vec3 bud = budPack(wf * fq + vec2(float(k) * 37.1 + 5.3, 11.3), fpc * fq * FOLD, dirc);
            lean += bud.xy * ((0.27 - 0.05 * float(k)) * wB);
            rec += bud.z * (0.06 * wB);
          }
          rec = clamp(rec, 0.0, 1.0);
          // into the tower's frame: along the azimuth, and up
          vec2 nL = vec2(dot(lean, tangent), dot(lean, dirc));
          // and the middle lobes' alone, for what reads the face a lobe's rim
          // turns to the sun (the lining's side, the margin's powder): the
          // florets' tilt flickers there as a scatter of lit specks
          vec2 nLB = vec2(dot(kMid.xy, tangent), dot(kMid.xy, dirc)) * 0.6;

          // ── The tower's own roundness ──
          // The envelope rise − hgt − 1 is the tower with its lobes shaved off:
          // positive inside, zero on the silhouette. Read either side of here
          // along the azimuth, and once a little higher, it says where in the
          // column this point stands — near the sunward flank, the far flank,
          // the crown, or square in the middle. Turned into a normal, that is a
          // column seen side-on: the face looks at the eye in the middle and
          // turns sideways toward the flanks and upward at the crown. That
          // gives the mountain as a whole a sun side and a shade side, which no
          // amount of per-lobe shading can: lobes alone average out to an even
          // speckle over a face wider than themselves.
          //
          // The thrust is a function of azimuth alone, so anything read off it
          // paints vertical bands. The two samples sit well apart (a fifth of a
          // radian each way), so the fine octaves of the thrust average out and
          // only a tower's real flanks turn the face
          float dA = 0.22;
          float gainR = 1.05 + 1.35 * cbAmt;
          float dAs = dA / cbS;
          float massW = cbMass(azw - dAs);
          float massS = cbMass(azw + dAs);
          // (clamped at the silhouette: past it the ratios below would read
          // empty sky as a flank)
          //
          // All of it reasons in the bare reach, before cbShape bent it into
          // the crown, so the height is taken back there first
          float yN = cbUnshape(ty, ceilN);
          float hgtN = yN + 0.6 * yN * yN;
          float yU = yN + 0.10;
          float envX = pow(max(mass - 0.42, 0.0) * 4.6, 1.5) * gainR - hgtN - 1.0;
          float envE = max(envX, 0.0);
          float envW = max(pow(max(massW - 0.42, 0.0) * 4.6, 1.5) * gainR - hgtN - 1.0, 0.0);
          float envS = max(pow(max(massS - 0.42, 0.0) * 4.6, 1.5) * gainR - hgtN - 1.0, 0.0);
          float envU = max(envE + hgtN - (yU + yU * yU * 0.6), 0.0);
          vec2 outN = vec2((envW - envS) / (envW + envS + 0.15),
                           (envE - envU) / (envE + envU + 0.12));
          outN *= min(1.0, 0.95 / max(length(outN), 1e-3));
          // a turret the noise pushed well out beyond the envelope is a lump
          // of its own, not a piece of the column's flank: the neighbors'
          // envelopes say nothing about which way it faces, so it looks at the
          // eye and its own domes model it
          outN *= smoothstep(-0.50, -0.05, envX);
          vec3 nT = vec3(outN, sqrt(max(1.0 - dot(outN, outN), 0.0)));

          // the florets ride on that face, each tilting it (nL). The tower's
          // own turn is kept, but at less than the florets' weight: it gives
          // the mountain a sun side and a shade side, and taken stronger it
          // was most of what the eye saw — a smooth gradient across a smooth
          // mass, the airbrush
          vec3 n = normalize(vec3(nT.xy * 0.8 + nL, nT.z));
          vec3 nB = normalize(vec3(nT.xy * 1.3 + nLB, nT.z));
          vec3 sunT = vec3(lt, lu, lz);
          float ndl = dot(n, sunT);

          // less light reaches lower down the tower. Reference a slowly-varying
          // height, not the turrets' skyline — that changes abruptly at a
          // turret's flank and paints vertical light/dark seams down the mass.
          // Measured up from the base against how tall the cloud here is: the
          // thrust's height (or the skirt's, for a congestus), not the
          // tropopause's — a small tower or a skirt turret all within the
          // tropopause's reach of shade came out a dark grey lump on the
          // horizon, where its sunlit head should stay as white as the tower's.
          // Only over the foot of it, though: run over the lower 60% of the
          // cloud, as it was, the whole body sank into one long airbrushed
          // gradient from a grey middle to a dark foot. A sunlit tower is
          // white most of the way down; it is the last few hundred metres
          // over the base, in the shadow of the rest, that go grey
          float cloudH = max(max(topL, skTop) - baseY, 0.04);
          float depth = 1.0 - smoothstep(baseY, baseY + min(cloudH * 0.30, max((anvilTop - baseY) * 0.35, 0.10)), ty);
          depth = mix(depth, 1.0 - smoothstep(baseY, baseY + (skTop + 0.02 - baseY) * 0.6, ty), skW);

          // The palette is the plane layers' own light (cloudLight), so the
          // tower is lit by exactly what lights the cotton beside it: the same
          // cool ambient under the same warm sun by day, the same pink
          // afterglow, the same silver at night, the same diffuse grey under an
          // overcast. It used to carry a palette of its own, and the two never
          // agreed on the color of the light: a cream tower in a mauve sky at
          // magic hour, a blue-grey one among white cotton at noon.
          //
          // The luminance is the tower's, not the cotton's. A plane layer's lit
          // face runs well past 1.0 by day and the tone shoulder flattens it to
          // white — that is where its cotton look comes from — but a mass this
          // size needs its florets modelled, so the tower takes the cotton's
          // color at its own authored level (gain, 1 at night, where nothing
          // is overexposed). That level used to be a sunlit head near 0.92
          // with the shade at about 0.55 — and with the face lit mostly at
          // half strength by a soft wrap, the whole tower sat in a dull mid
          // grey under a summer noon. A sunlit head is the brightest thing in
          // the sky bar the sun: it is taken well over the sky now, to the
          // edge of the tone shoulder, and the shade is the luminous
          // blue-grey of a cloud lit through, a good two thirds of it.
          vec3 ambient, glow, sunL, shade, moon, leaden;
          float diffuse;
          cloudLight(dayF, nightM, sunsetF, cloudSun, 0.3, ambient, glow, sunL, shade, moon, leaden, diffuse);
          float gain = mix(1.0, 0.90, dayF);
          vec3 face = ambient + glow + sunL * 0.42;
          // (the sunlit head well over the face the shade is mixed from)
          vec3 hi = (face + sunL * 0.24 + moon * 0.7) * gain;
          // the shade: half way to the cotton's thickest shadow, with a
          // little of the sun carried round inside the cloud — and, as
          // there, an overcast's diffuse light fills it in part way
          vec3 lo = (mix(face, shade, 0.50 * (1.0 - diffuse * 0.45)) + sunL * 0.10 + moon * 0.3) * gain;
          // a crease's color: the same sky light, with less of the sky to see
          vec3 deep = (shade * 0.80 + moon * 0.2) * gain;
          // How much of the sun this face gets. A cloud is lit through its
          // outer hundred metres rather than off a skin, so the light wraps
          // past the geometric terminator — but only so far: every floret
          // keeps a lit cap and a shaded underside, and the fold between it
          // and the next is drawn by that change, at full contrast. The
          // breadth of the wrap is what sets how hard the small scale reads;
          // the large scale, the tower's turn, is folded into the normal at
          // a weight that leaves a face square to a high or side sun white
          // over most of its florets. Overcast light comes from everywhere
          // and flattens it all
          float sunVis = smoothstep(-0.55, 1.05, ndl);
          // and what the lobes and florets above it let through (lobeShadow):
          // read for the two scales that throw a shadow wider than a few
          // pixels, and only where a sun can throw one at all
          // (in the frame of the tower's own face, nT, which the lobes stand
          // out of: on a crown turned up to a high sun the sun stands high
          // over the florets and they throw little; laid out on the plane
          // of the screen instead, a sun high behind the tower raked every
          // crown flat and the whole head went into shadow)
          float lzL = dot(nT, sunT);
          vec2 lxy = sunT.xy - nT.xy * lzL;
          vec3 Lp = vec3(lxy.x * tangent + lxy.y * dirc, lzL);
          float latL = length(lxy);
          float shadow = 0.0;
          if (sunVis > 0.0 && latL > 0.05) {
            shadow = max(lobeShadow((cyl + 0.42 * warp + dW) * 1.55 + 13.0, 0.78, kMid.w, Lp) * 0.60,
                         lobeShadow(wf * 3.60 + 41.0, 0.74, kFine.w, Lp) * 0.80);
            shadow *= smoothstep(0.05, 0.35, latL) * (1.0 - 0.5 * decay) * (1.0 - 0.7 * side)
                    // (a sun behind the face lights only what pokes up into
                    // it, and the normal has already said which that is: the
                    // shadows on top of that left even the tops grey)
                    * mix(0.35, 1.0, smoothstep(-0.20, 0.40, lzL));
          }
          sunVis *= 1.0 - 0.85 * shadow;
          sunVis = mix(sunVis, 0.62, diffuse * 0.55);
          // a recess sees less of the sky, and the sun reaches into it no
          // better: a fold or a gap goes toward the crease's color, a cool
          // blue-grey, never black — light scattered in from the florets
          // round it fills it
          float ao = 1.0 - rec;
          // A sun high behind the tower — the hero's noon, looking toward it —
          // lights the crowns from above and leaves every face turned this
          // way in the shade; but the light that went in at the crowns comes
          // out through the faces, kilometres of cloud diffusing it, and the
          // shaded side of a summer tower is a luminous blue-white, not a
          // dull grey. Not in the florets' own shadows (they are shade on a
          // lit face, the contrast that models them), and not with the sun
          // behind the eye, where no light comes through from behind
          lo += sunL * gain * 0.40 * smoothstep(0.30, 0.90, sunDir.y) * smoothstep(0.15, -0.45, lz) * (1.0 - shadow);
          vec3 tcol = mix(mix(deep, lo, ao), hi, sunVis * mix(1.0, ao, 0.5));
          // the sky's own light comes from above, so whatever the sun does the
          // top of each floret sees more of it than the underside: it is what
          // still models a tower with the sun square behind the eye. In the
          // shade that is all there is to model the florets, so there it goes
          // deeper: a face turned down sees the ground and the tower's own
          // shadow, one turned up the whole blue sky.
          // (No highlight on the crowns turned square to the sun: a cloud has
          // no sheen, and a step of light on each lobe's crown was what made
          // the lobes read as glossy balls)
          tcol *= mix(0.90 + 0.34 * n.y, 0.96 + 0.10 * n.y, sunVis);
          // and a little grain, by multiplication so it holds at the same
          // ratio on the bright faces as on the dark
          tcol *= 1.0 + (wisp - 0.5) * 0.08;
          // sink continuously toward the cloud base (never in discrete steps).
          // The base is in the tower's own shadow: no sun reaches it, and no
          // afterglow either — that comes from the sun's side of the sky — so
          // it is lit by the sky's own light alone, halfway into the shade. A
          // replace, not a tint: multiplying the sunlit face down by a cool
          // factor cancels pink against blue and lands on a mud grey, which is
          // exactly what the base turned into at magic hour. The sky-lit color
          // stays clean — blue-grey by day, lavender under the afterglow. Most
          // of the way, not all: the base still catches some light off the
          // ground and the clouds around it
          vec3 base = (mix(ambient, shade, 0.5) + moon * 0.3) * gain;
          tcol = mix(tcol, base, depth * depth * 0.8);
          // and right over the base the underside itself, flat and turned
          // away from the sky: the darkest band of the whole cloud
          float under = 1.0 - smoothstep(baseY, baseY + min(0.028, cloudH * 0.25), ty + baseFray * 0.5);
          tcol = mix(tcol, deep * 0.95, under * 0.70);
          // ── the margin ──
          // the outermost skin is thin, and thin cloud scatters less of the
          // light back: on an edge facing the sun it reads as a slightly darker
          // line just inside the bright face (the "powder" look). On an edge
          // with the sun behind it the same thinness lets the light through
          // instead — the silver lining — so that only happens against the sun
          float margin = 1.0 - smoothstep(0.0, 0.45, depthIn);
          float facing = max(dot(nB.xy, vec2(lt, lu)) / max(lat, 1e-3), 0.0);
          float direct = max(dayF, sunsetF * 0.6) * (1.0 - diffuse);
          tcol *= 1.0 - margin * facing * sunVis * (1.0 - max(-lz, 0.0)) * 0.18 * direct;
          tcol += cloudSun * margin * margin * facing * max(-lz, 0.0) * 0.30 * direct;
          // Against the sun none of that lighting is what the eye gets. The face
          // turned this way is in the tower's own shadow, and what comes through
          // it has crossed kilometres of cloud and lost most of itself on the
          // way: the mass goes dark, in the shade's color — a blue-grey by day, a
          // violet-grey once the afterglow tints the sky light. Only the rim,
          // where the silhouette thins and the light has little cloud left to
          // cross, blazes in the sun's own color, hottest right by the disc. A
          // tower over a low sun used to come out the same lavender-white as one
          // across the sky from it, and read as a translucent veil for being too
          // light to stand in front of anything.
          if (backT > 0.0) {
            // how much cloud the light crossed: the most deep inside the
            // silhouette, low down, and least where a fold or a gap thins it
            float through = smoothstep(0.05, 0.80, depthIn)
                          * clamp(0.62 - rec * 0.30 + depth * 0.35, 0.0, 1.0);
            vec3 dark = (shade * mix(0.95, mix(0.55, 0.66, side), through) + moon * 0.3) * gain;
            // the florets still show: the side of each turned toward the sun
            // across the face catches what comes round and through its thin
            // margin, the side turned away and the folds between them stay
            // darker still. (Left out, a tower against the sun was a smooth
            // dark cut-out with a glowing outline — the putty again, only
            // darker)
            float toSun = dot(n.xy, vec2(lt, lu)) / max(lat, 1e-3);
            dark *= mix(0.84, 1.16, smoothstep(-0.45, 0.60, toSun)) * (1.0 + (wisp - 0.5) * 0.10) * mix(0.72, 1.0, ao);
            float fwd = exp(-sunAng * 5.0);
            // the rim is read off the field, not the alpha: the alpha's ramp is
            // a pixel or two wide, and a lining only that wide never shows. Not
            // the depth the rest reads, either — the lining belongs all the way
            // down the flanks, where that is lifted solid — and half of it the
            // bare envelope, so the lobes' swellings don't print as dark spots
            // across a glowing margin
            float rimW = 1.0 - smoothstep(0.0, 0.22, mix(envT, field, 0.5));
            rimW *= rimW * mix(0.70, 1.0, fwd);
            // (and broken up by the florets as the body is: brightest along
            // the side of each turned to the sun, dimmed in the folds — read
            // as one even glow, the lining over a broad head was an
            // airbrushed band)
            rimW *= mix(0.55, 1.0, smoothstep(-0.45, 0.60, toSun)) * mix(0.70, 1.0, ao);
            // With the sun round to the side the lining keeps to the edge that
            // faces it: the far edge has the whole tower between it and the
            // sun, and a lining all round read as a cut-out lit from behind
            float edgeS = dot(normalize(nB.xy + vec2(1e-4, 0.0)), vec2(lt, lu) / max(lat, 1e-3));
            rimW *= mix(1.0, smoothstep(-0.15, 0.70, edgeS), side);
            // and right over the disc even the thick of it lets a little through
            dark += cloudSun * fwd * fwd * 0.25 * (1.0 - through * 0.7);
            vec3 bcol = mix(dark, rimC * (1.7 + 0.8 * fwd), rimW);
            // and the flank turned toward the sun takes it straight: gold-orange
            // over the shade, as hard against the body as a raking sun makes
            // it. How far round the face is turned is read as the front-lit
            // shading reads it, so the lit flank runs on into the front-lit
            // tower without a seam as the sun comes round
            // (and along each lobe's sunward margin, a crescent, the way a
            // ball lit from behind and to the side is)
            // (judged off the tower's turn and its middle lobes alone, nB,
            // not the florets: it is the flank that turns to the sun, and
            // read off every floret's tilt one on the shaded face that
            // happened to lean sunward lit up alone, a gold blot on the dark
            // wall)
            float flank = side * max(smoothstep(0.45, 0.85, smoothstep(-0.32, 0.48, dot(nB, sunT))),
                                     margin * smoothstep(0.05, 0.45, facing));
            vec3 litF = (shade * 0.35 + sunL * (0.80 + 0.40 * facing) + moon * 0.3) * gain;
            bcol = mix(bcol, litF, flank * (1.0 - rimW));
            tcol = mix(tcol, bcol, backT);
          }
          // in severe weather the cumulonimbus itself sits inside the storm.
          // leaving it bright here makes a pure-white cloud float in a leaden
          // sky. Pull it toward the same leaden grey as the other layers.
          tcol = mix(tcol, leaden, gloom * 0.85);
          tcol += flash * vec3(0.75, 0.80, 1.0) * 0.55;

          // ── Aerial perspective ──
          // A tower stands tens of kilometres off, behind that much air, and
          // the air scatters the sky's light into the line of sight: the base
          // loses contrast and takes on the horizon's color, while the head,
          // seen through thinner air, stays crisp. That is what lets a real
          // cumulonimbus sit *in* its sky rather than in front of it. But the
          // air only veils the tower — it does not make it see-through: the
          // thing is kilometres thick and shows nothing of the sky behind it,
          // so this is a blend toward the air's color, not a cut in the alpha.
          // The air's color is the sky's own in this direction, without the
          // clouds and lights laid on it; toward a low sun, the glow of its
          // forward-scattered light. The path through the low air grows as
          // 1/sin(elevation), and with the distance — a tower that stands
          // small is a far one; haze thickens it only a little, since the haze
          // wash at the end already paints the air's own color over everything
          vec3 airCol = skyWeather(airSky, dayF, gloom);
#ifdef FEAT_BACKLIT
          airCol = mix(airCol, mix(ambient, cloudSun, mix(0.55, 0.30, side)) * gain, backT);
#endif
          float far = mix(1.6, 1.0, smoothstep(0.20, 0.60, max(topL, skTop - baseY)));
          // (and a storm further off is behind more air — but mostly at its
          // foot. The haze is a layer near the ground: the line of sight to
          // a tower's head climbs out of it, crossing about as much of it
          // however far off the tower stands, while the sight line to its
          // base runs through it all the way. So a storm a hundred
          // kilometres off still stands white over a foot sunk in the haze)
          float airD = mix(pow(cbS, 0.6), 1.0, smoothstep(baseY, ceilN, ty));
          float air = 1.0 - exp(-(0.35 + 0.40 * u_haze) * 0.12 * far * airD / max(rd.y, 0.02));
          // Against the sun the air's color is the glow round the disc, far
          // brighter than the tower, and a far storm's foot, deep in the haze,
          // went all the way to it: the silhouette sank into a bright band.
          // Haze in front of a dark mass lends it some of the sky's light; it
          // does not turn it into the sky. Nor is all of that air lit: a tower
          // between the eye and the sun throws its shadow forward through the
          // air in front of it, toward the eye, and air in shadow scatters only
          // the sky's light. Round to the side the sky beyond is the bright
          // sunset's and the body the shade's, and washed as far as straight
          // against the sun it went back to the pale lavender
#ifdef FEAT_BACKLIT
          air = mix(air, min(air * mix(1.0, 0.55, side), 0.55), backT);
#endif
          // and the margin is thin cloud, behind as much air as the rest
          // but with less of itself to show through it: the air's color
          // takes more of it — a paler, hazier rim where the edge is soft,
          // paler still between its strands; against the sun, the glow of
          // the light it lets through. Further off, more so: what is left
          // of a far storm's margins is mostly the air in front of them.
          // (A rim only: spread further in it veiled whole florets, which
          // read as glass)
          float thinM = (1.0 - smoothstep(0.0, 1.5, te)) * (0.30 + 0.70 * sv) * (0.7 + 0.6 * smoothstep(0.35, 0.80, fr));
          air += (1.0 - air) * thinM * 0.15 * (1.0 + smoothstep(1.0, 3.5, cbS));
          tcol = mix(tcol, airCol, air);
          cbMask = clamp(m, 0.0, 1.0);
          OVERM(tcol, cbMask, MV_AZ(0.15));
          cbCol = tcol;
          cbBack = backT;
        }
      }
    }
#endif
    // and the anvil's near side, over the tower's head
    if (anvA > 0.001) {
      OVERM(anvCol, anvA * anvNear, MV_AZ(0.15));
      cbCol = cbMask > 0.0 ? mix(cbCol, anvCol, anvA * anvNear) : anvCol;
      cbBack = max(cbBack, backI);
      cbMask = max(cbMask, anvA * anvNear);
    }

    // ── Veil cloud (velum) ──
    // A thin, flat cap draped like white cloth over the tower's head.
    //
    // Building this from an elevation band like "|rd.y - constant| < width"
    // makes it structurally a line no matter how frayed the edge gets — it
    // can never have thickness or skin. Use the same sphere field as the
    // tower, but heavily flattened vertically per cylindrical coordinate.
    // Round lobes stretch horizontally and overlap into a "flat mass",
    // giving it thickness variation and skin naturally.
    // (and only where the mass stands past the spread's cut below: anywhere
    // else it spreads nothing, and the veil's height need not be read)
    if (u_cbFeat.y > 0.001 && massE > 0.50) {
      // veil forms as a horizontal sheet at a stable layer, so its height
      // stays roughly constant regardless of azimuth. Scaling it with tower
      // height turns the veil into a zigzag tracing the ridgeline.
      // **what ties it to the tower is presence, not height** — only show it
      // around a tower that actually reaches that high
      float velumY = cbShape(0.30 + 0.18 * cbAmt, ceilN) + (fbm4(dirc * (2.2 * cbS) + 29.0) - 0.47) * 0.05;
      // the reach gate must stay strict: relaxed, the veil stretches into
      // long horizontal streaks across azimuths that hold no real tower
      float reach = smoothstep(velumY * 0.85, velumY * 1.25, towerTop);
      float spread = clamp(max(massE - 0.50, 0.0) * 6.0, 0.0, 1.0) * reach;
      if (spread > 0.02) {
        float dY = ty - velumY;
        // cylindrical coordinates flattened vertically by 26×. This multiplier decides how thin the cap is
        vec2 vcyl = dirc * (2.4 * cbS) + vec2(0.0, dY * 26.0);
        float vb = blobs(vcyl * 0.9 + 61.0, 0.86);
        // the sphere field gives thickness variation; a vertical falloff keeps it from spilling outside the cap
        float vfield = (vb - 0.58) * 1.4 + (spread - 0.42) * 1.7 - abs(dY) * 21.0;
        // a thin veil, so the edge dissolves broadly into the sky
        // (a cap over a rising head: a dying tower loses it)
        // And it thins away with the spread itself, to nothing at the gate
        // above. The spread only lowers the field, and the blobs it lowers
        // overlap — up to twice the height of one where two meet — so a
        // big one still came through at the smallest spread the gate let
        // past, as solid as any: over a tower whose head stops short of
        // the veil's height (reach a few hundredths), a sliver of cap a few
        // degrees wide, cut off down its sides by the gate's own azimuths
        // and along its top and bottom by the cap's falloff — a grey-white
        // box hung in open sky beside the tower, or over the cumulus in
        // front of it. Faded in over the first third of the spread, the
        // azimuths where a head barely reaches the layer leave at most a
        // faint wisp, and a full cap's ends taper rather than stop. (A
        // straight ramp, last in the product: a smoothstep, or the ramp
        // anywhere earlier, compiled the storm's frames 2–5% slower)
        float v = smoothstep(-0.16, 0.40, vfield) * u_cbFeat.y * (1.0 - decay) * stand
                * clamp((spread - 0.02) * 3.6, 0.0, 1.0);
        if (v > 0.001) {
          // lean the same slightly-blue white as the tower's daytime hi —
          // a neutral-warm white here reads as cream against the other layers
          vec3 vcol = mix(vec3(0.11, 0.12, 0.15), vec3(0.935, 0.950, 0.970), dayF);
          vcol = mix(vcol, vcol * vec3(1.10, 0.88, 0.72), sunsetF * 0.8);
          vcol = mix(vcol, vec3(0.21, 0.22, 0.25) * (0.25 + 0.75 * dayF), gloom * 0.85);
          // the underside sinks into shadow, the top face catches the sun
          vcol *= mix(0.80, 1.05, smoothstep(-0.030, 0.024, dY));
          // skin. Multiplicative so it adds texture without changing overall brightness
          float vFray = vnoise(vcyl * 4.2 + 3.0) * 0.6 + vnoise(vcyl * 9.5 + 11.0) * 0.4 - 0.5;
          vcol *= 1.0 + vFray * 0.22;
          // against the sun the cap does what the tower's rim does: where it
          // hangs in open sky, thin, it glows with the light coming through
          // it; where it lies across the tower, in the tower's shadow, it is
          // as dark as the mass behind it. (As far round as the plate's,
          // backI: lit as if the sun were behind the eye, a cap laid over a
          // tower gone dark round to the side of a low sun was a pale band
          // drawn across it)
          if (backI > 0.0) {
            vec3 ambient, glow, sunL, shade, moon, leaden;
            float diffuse;
            cloudLight(dayF, nightM, sunsetF, cloudSun, 0.3, ambient, glow, sunL, shade, moon, leaden, diffuse);
            vec3 vdark = shade * 0.75 * mix(1.0, 0.82, dayF);
            vec3 vback = mix(rimC * mix(1.25, 0.80, side), vdark, max(cbMask, smoothstep(0.20, 0.70, v)));
            vcol = mix(vcol, vback * (1.0 + vFray * 0.22), backI);
          }
#ifdef FEAT_CBVOL
          // Across the volumetric tower the cap is a sheet the turrets have
          // risen through, wrapped round them: what of it lies in front of
          // a turret lies against its face, a few hundred metres of cloud
          // on kilometres, lit as the face is — by the sun from above when
          // the face is, in its shade when it is not. So there it takes the
          // tower's own light, and shows as the cap only where it stands
          // out past the flanks, a collar in open sky. Its colour above is
          // authored for the 2D tower, a flat white or, against the sun,
          // that tower's shade: laid on the march's turrets — lit from
          // above under a high sun however far round it stands, and taking
          // a low sun's rose — it was a grey band (green at dusk) across
          // white or pink turrets half way up, drawn out in streaks by its
          // skin, and its top edge cut each one flat. (A little of its own
          // is kept, the collar's smoothness over the florets)
          vcol = mix(vcol, cbCol, cbMask * 0.85);
#endif
          OVERM(vcol, v * 0.70 * horizonFade, MV_AZ(0.15));
        }
      }
    }
  }
#endif
`;
