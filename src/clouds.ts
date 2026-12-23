// clouds.ts — the ten cloud genera
//
// The World Meteorological Organization's ten cloud genera, handled by name.
// The sky shows several genera at once, so instead of picking one "main"
// genus, we layer an amount 0..1 per genus.
//
//   clouds: { cirrus: 0.5, cumulus: 0.3 }   // cotton clouds floating under cirrus
//
// The renderer reduces the ten genera to "4 forms × 3 altitudes":
//   filament   … cirrus
//   stratiform … cirrostratus / altostratus / nimbostratus / stratus (differ only in altitude and thickness)
//   granular   … cirrocumulus / altocumulus / stratocumulus (differ only in grain size and altitude)
//   convective … cumulus / cumulonimbus

export type CloudGenus =
  | 'cirrus' | 'cirrostratus' | 'cirrocumulus'
  | 'altostratus' | 'altocumulus' | 'nimbostratus'
  | 'stratus' | 'stratocumulus' | 'cumulus' | 'cumulonimbus';

export type CloudLevel = 'high' | 'mid' | 'low';
export type CloudForm = 'filament' | 'stratiform' | 'granular' | 'convective';

export interface CloudGenusInfo {
  /** display name */
  label: string;
  /** common nickname */
  alias?: string;
  /** abbreviation */
  abbr: string;
  level: CloudLevel;
  form: CloudForm;
  /** at amount 1, how much of the whole sky it occludes. Cumulonimbus stays a small patch even when pitch black */
  opacity: number;
}

export const CLOUD_GENERA: Record<CloudGenus, CloudGenusInfo> = {
  cirrus:        { label: 'Cirrus',        alias: "Mare's tail",  abbr: 'Ci', level: 'high', form: 'filament',   opacity: 0.15 },
  cirrostratus:  { label: 'Cirrostratus',  alias: 'Veil cloud',   abbr: 'Cs', level: 'high', form: 'stratiform', opacity: 0.45 },
  cirrocumulus:  { label: 'Cirrocumulus',  alias: 'Mackerel sky', abbr: 'Cc', level: 'high', form: 'granular',   opacity: 0.25 },
  altostratus:   { label: 'Altostratus',   alias: 'Grey veil',    abbr: 'As', level: 'mid',  form: 'stratiform', opacity: 0.90 },
  altocumulus:   { label: 'Altocumulus',   alias: 'Sheep cloud',  abbr: 'Ac', level: 'mid',  form: 'granular',   opacity: 0.45 },
  nimbostratus:  { label: 'Nimbostratus',  alias: 'Rain cloud',   abbr: 'Ns', level: 'mid',  form: 'stratiform', opacity: 1.00 },
  stratus:       { label: 'Stratus',       alias: 'Fog cloud',    abbr: 'St', level: 'low',  form: 'stratiform', opacity: 0.95 },
  stratocumulus: { label: 'Stratocumulus', alias: 'Roll cloud',   abbr: 'Sc', level: 'low',  form: 'granular',   opacity: 0.75 },
  cumulus:       { label: 'Cumulus',       alias: 'Cotton cloud', abbr: 'Cu', level: 'low',  form: 'convective', opacity: 0.40 },
  cumulonimbus:  { label: 'Cumulonimbus',  alias: 'Thunderhead',  abbr: 'Cb', level: 'low',  form: 'convective', opacity: 0.28 },
};

export const CLOUD_GENERA_IDS = Object.keys(CLOUD_GENERA) as CloudGenus[];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** smoothstep */
function ramp(x: number, a: number, b: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** amount 0..1 of each cloud genus */
export type CloudMix = Record<CloudGenus, number>;

/**
 * Companion forms attached to cumulonimbus. Not new genera — they're
 * sub-classifications of the ten. Auto-derived from `cumulonimbus`'s
 * development when omitted.
 */
export interface CloudFeatures {
  /**
   * 0..1 lenticular banks: long dark lens-shaped clouds low over the horizon,
   * smooth and flat, standing against the bright sky under a higher layer.
   * Not one of the cumulonimbus's forms, but a species set on the sky as they
   * are; 0 unless asked for.
   */
  lenticular: number;
  /** 0..1 anvil cloud (incus): the ice-crystal head spreading at the tropopause */
  anvil: number;
  /** 0..1 veil cloud (velum): a thin sheet draped like cloth over the tower's flank */
  velum: number;
  /**
   * 0..1 how far off the storm stands. 0: close — its base looming high
   * over the horizon and its tower filling the sky, the anvil spreading
   * overhead. 1: far on the horizon — small, its base near the horizon,
   * washed toward the horizon's color by the air in between.
   * Not a companion form, but it is the storm's: the same towers, seen
   * from nearer or further. {@link DEFAULT_CB_DISTANCE} when omitted.
   */
  distance: number;
  /**
   * 0..1 how soft the volumetric tower's surface is (RendererOptions
   * `cumulonimbus` 'volumetric', and 'auto' away from a near storm; the 2D
   * tower ignores it). 0: the cauliflower — crisp lobes and florets, each
   * rim a clean outline, folds shaded hard. 1: toward cotton candy — the
   * surface a fuzzy shell the sky shows a little through at the outline,
   * frayed in fine tufts, the light wrapping round the lobes and filling
   * the folds. Not a companion form either, and not derived from the
   * development. {@link DEFAULT_CB_SOFTNESS} when omitted.
   */
  softness: number;
}

/** A middle-distance storm, a few tens of kilometres off */
export const DEFAULT_CB_DISTANCE = 0.65;
/** A little of the way from cauliflower toward cotton candy */
export const DEFAULT_CB_SOFTNESS = 0.6;

export const NO_FEATURES: CloudFeatures = { anvil: 0, velum: 0, lenticular: 0, distance: DEFAULT_CB_DISTANCE, softness: DEFAULT_CB_SOFTNESS };

/**
 * Derive the companion forms from how developed the cumulonimbus is.
 * Velum accompanies a growing towering cumulus through a young cumulonimbus,
 * and fades once it matures and the anvil spreads.
 */
export function defaultCloudFeatures(cumulonimbus: number): CloudFeatures {
  const cb = clamp01(cumulonimbus);
  return {
    anvil: ramp(cb, 0.68, 1.0),
    velum: ramp(cb, 0.22, 0.50) * (1 - ramp(cb, 0.68, 0.95)),
    // (nothing to do with the tower: wave clouds are the air's, and asked for)
    lenticular: 0,
    // how developed a storm is says nothing of where it stands
    distance: DEFAULT_CB_DISTANCE,
    softness: DEFAULT_CB_SOFTNESS,
  };
}

/** A cloud genus specification: an array of names, or an amount-keyed dict */
export type CloudsInput = CloudGenus | CloudGenus[] | Partial<CloudMix> | null | undefined;

export const NO_CLOUDS: CloudMix = {
  cirrus: 0, cirrostratus: 0, cirrocumulus: 0,
  altostratus: 0, altocumulus: 0, nimbostratus: 0,
  stratus: 0, stratocumulus: 0, cumulus: 0, cumulonimbus: 0,
};

/** Resolve a cloud genus specification into an amount dict */
export function resolveClouds(input: CloudsInput): CloudMix {
  if (input == null) return { ...NO_CLOUDS };
  if (typeof input === 'string') return { ...NO_CLOUDS, [input]: 1 };
  if (Array.isArray(input)) {
    const mix = { ...NO_CLOUDS };
    for (const g of input) mix[g] = 1;
    return mix;
  }
  const mix = { ...NO_CLOUDS };
  for (const g of CLOUD_GENERA_IDS) mix[g] = clamp01(input[g] ?? 0);
  return mix;
}

/**
 * How much of the high clouds a deck has to leave in view for the default mix
 * to keep them. The ramp that hides them is smooth, so it ends in a long tail:
 * at the `overcast` weather's cover of 0.82 it left cirrus at 0.011,
 * cirrostratus at 0.007 and cirrocumulus at 0.006. Each is a layer drawn in
 * full, and the veil brings the halos' code into the program with it, for a
 * picture no pixel of which they moved by more than two levels of 255 (at
 * seven hours of the day, from six views).
 */
const ALOFT_GONE = 0.02;

/**
 * The least cumulus the default mix asks for. The layer fades in from 0.02
 * (the shader's own gate) and its lumps' opacity starts flat: under 0.025 it
 * is a thousandth, which moved a pixel in a thousand by one level. An overcast
 * was left with 0.0208 of it — the heaviest layer, a quarter of the frame.
 */
const CUMULUS_SHOWS = 0.025;

/**
 * The least stratus the default mix asks for beside a heavier deck. It comes
 * with the haze, and an ordinary overcast's trace of haze asked for 0.022 of
 * it: a layer drawn in full for an opacity of a sixtieth, which moved no pixel
 * by more than two levels of 255 (at nine hours, from twenty views) and took
 * some 9% of the frame.
 */
const STRATUS_SHOWS = 0.03;

/**
 * Build a plausible cloud-genus mix from cloud cover, precipitation,
 * convection and haze when no genera were specified.
 *
 * A weather API returns cloud cover, not cloud genera, so the pass-through
 * path lands here. It follows an ordinary sky's makeup: cumulus and cirrus
 * when clouds are sparse, stratocumulus and altostratus as they thicken,
 * nimbostratus once it's raining.
 */
export function defaultCloudMix(
  cover: number,
  precipitation: number,
  convection: number,
  haze: number,
): CloudMix {
  const c = clamp01(cover);
  const wet = clamp01(precipitation);
  const dry = 1 - wet;
  // as cover increases, high clouds get hidden behind the lower deck — and
  // are gone a little before the ramp's end: its last fiftieth left a hundredth
  // of each behind an overcast's deck, where together they moved no pixel by
  // more than two levels and took a fifth of the frame (see ALOFT_GONE)
  const aloft = 1 - ramp(c, 0.45, 0.85);
  const visibleAloft = aloft < ALOFT_GONE ? 0 : aloft;
  // as cover increases, billowing cumulus gets smoothed into a single sheet
  const stillLumpy = 1 - ramp(c, 0.50, 0.85);
  // Cumulus covers about its amount less a fifth of the sky (0.6 → 40%,
  // 1 → 80%), so it follows the cover rather than reaching its ceiling
  // by 0.35 — where a sky reported a third cloudy came out nine tenths
  const nimbostratus = wet * ramp(c, 0.50, 0.85);
  const altostratus = ramp(c, 0.55, 0.90) * 0.85 * dry;
  // (kept where it is the heaviest deck there is: the light leaking in under
  // the cloud base goes by that one)
  const stratus = ramp(c, 0.50, 0.90) * haze * 0.90;
  const cumulus = ramp(c, 0.02, 0.10) * Math.min(1, 0.22 + c * 0.95) * stillLumpy * dry;

  return {
    cirrus:        ramp(c, 0.02, 0.45) * 0.70 * visibleAloft,
    cirrostratus:  ramp(c, 0.10, 0.45) * 0.45 * visibleAloft,
    cirrocumulus:  ramp(c, 0.14, 0.40) * 0.35 * visibleAloft * dry,
    altostratus,
    altocumulus:   ramp(c, 0.22, 0.55) * 0.70 * (1 - ramp(c, 0.70, 0.95)) * dry,
    nimbostratus,
    stratus:       stratus < STRATUS_SHOWS && stratus < Math.max(altostratus, nimbostratus) ? 0 : stratus,
    stratocumulus: ramp(c, 0.30, 0.75) * 0.85 * (1 - wet * 0.7),
    cumulus:       cumulus < CUMULUS_SHOWS ? 0 : cumulus,
    // Cap convection by cloud cover. Cumulonimbus is itself a cloud, so a
    // towering cumulonimbus in a sky reported as zero cloud cover is a
    // contradiction.
    cumulonimbus:  clamp01(convection) * ramp(c, 0.02, 0.25),
  };
}

/** From a cloud-genus mix, get the total occlusion of sun/stars */
export function aggregateCover(mix: CloudMix): number {
  let clear = 1;
  for (const g of CLOUD_GENERA_IDS) clear *= 1 - mix[g] * CLOUD_GENERA[g].opacity;
  return clamp01(1 - clear);
}
