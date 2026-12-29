/**
 * Project cluster appearance config.
 * Edit hex colours and brightness/size/bloom numbers here to tune the clusters
 * without touching shaders or simulation code. Background stars, layout,
 * text, interactions and the Big Bang burst are controlled elsewhere.
 */

export interface ClusterHaloConfig {
  /** Hex colour (sRGB), converted to linear space automatically. */
  color: string;
  /** Halo sprite base size (matches existing makeHalo size units). */
  size: number;
  /** Halo opacity/intensity multiplier. Lower = softer glow. */
  intensity: number;
}

export interface ClusterPalette {
  /** Core, middle and edge hex colours (sRGB). */
  core: string;
  middle: string;
  edge: string;
  /**
   * Home distance (world units from cluster centre) that maps to t = 1 (outer edge).
   * Larger = gradient stretches further out; smaller = colours reach the edge sooner.
   */
  radiusScale: number;
  /** Normalised radius t (0..1) below which particles keep the pure core colour. */
  coreStop: number;
  /** Normalised radius t (0..1) at which the middle colour is fully reached. */
  middleStop: number;
  /** Soft glow billboards at the cluster centre/outer shell (NOT the drag light). */
  haloCore: ClusterHaloConfig;
  haloShell: ClusterHaloConfig;
}

export const clusterVisuals = {
  /** UnrealBloomPass + final OutputPass settings. */
  bloom: {
    /** Desktop bloom strength. */
    strength: 0.15,
    /** Phone / low-power device bloom strength. */
    lowPowerStrength: 0.11,
    /** Bloom spread radius. */
    radius: 0.55,
    /** Minimum linear luminance that blooms (higher = fewer pixels bloom). */
    threshold: 0.8,
    /** ACES filmic exposure applied by OutputPass (renderer.toneMappingExposure). */
    exposure: 1.0,
  },

  /** Particle size, opacity and natural colour variation. */
  particles: {
    /** Overall alpha multiplier for project cluster particles (background unaffected). */
    clusterOpacity: 0.72,
    /** Alpha factor at exact cluster centre; rises to 1 outward (0.3 = 30% of normal). */
    coreOpacityMin: 0.3,
    /** Normalised home radius t (0..1) over which core alpha recovers to full. */
    coreOpacityFalloff: 0.42,
    /** Point size factor at exact cluster centre (0.5 = half size). */
    coreSizeMin: 0.5,
    /** Normalised home radius t (0..1) over which core size recovers to full. */
    coreSizeFalloff: 0.38,
    /** Max per-particle hue shift in turns (0.018 ≈ ±6.5 degrees of hue). */
    hueJitter: 0.018,
    /** Max per-particle saturation offset (0.08 = ±8 percentage points). */
    satJitter: 0.08,
    /** Per-particle brightness spread (0.3 = ±30% around its base brightness). */
    brightnessJitter: 0.3,
    /** Background star alpha multiplier (1.0 = unchanged from original). */
    ambientOpacity: 1.0,
  },

  /**
   * Reveal-light glow when a cluster is clicked or its light is dragged.
   * Orbit physics, light positions and animation timings are untouched; these
   * values only stop additive halos + lit particles from clipping to solid white.
   */
  light: {
    /** Large soft outer glow sprite around the light. */
    outerHalo: { color: '#ffe4b8', size: 78, intensity: 0.18 } satisfies ClusterHaloConfig,
    /** Small bright inner glow sprite around the light. */
    innerHalo: { color: '#ffefd2', size: 22, intensity: 0.12 } satisfies ClusterHaloConfig,
    /** Warm light tint mixed into lit particles (sRGB hex, converted to linear). */
    tintColor: '#ffe0ae',
    /** Weight of the warm light tint added at full light power (was 0.45). */
    tintAmount: 0.12,
    /** Extra weight of each particle's own palette colour when lit (was 0.85). */
    colorBoost: 0.25,
    /** Extra particle alpha at full light power: 0.15 = +15% (was 0.8). */
    alphaBoost: 0.15,
  },

  /** Palettes keyed by project id (from src/content/projects/*.md filenames). */
  palettes: {
    moodify: {
      core: '#e8b95c', // warm gold
      middle: '#bc5f91', // muted magenta
      edge: '#4f3173', // deep violet
      radiusScale: 3.3,
      coreStop: 0.22,
      middleStop: 0.54,
      haloCore: { color: '#e8b95c', size: 5.8, intensity: 0.12 },
      haloShell: { color: '#4f3173', size: 9.5, intensity: 0.03 },
    },
    'student-management-system': {
      core: '#efe4cb', // pale cream
      middle: '#4a8f90', // muted teal
      edge: '#284573', // deep blue
      radiusScale: 4.2,
      coreStop: 0.18,
      middleStop: 0.5,
      haloCore: { color: '#efe4cb', size: 5.8, intensity: 0.12 },
      haloShell: { color: '#284573', size: 9.5, intensity: 0.03 },
    },
    'solar-system-animation-using-blender': {
      core: '#e6ab6b', // soft amber
      middle: '#cc7264', // muted coral
      edge: '#703040', // dusty crimson
      radiusScale: 5.0,
      coreStop: 0.14,
      middleStop: 0.45,
      haloCore: { color: '#e6ab6b', size: 5.8, intensity: 0.12 },
      haloShell: { color: '#703040', size: 9.5, intensity: 0.03 },
    },
    /** Used only if a new project id is added without its own palette entry. */
    fallback: {
      core: '#e3c48d',
      middle: '#9aa8c7',
      edge: '#3d4666',
      radiusScale: 4.0,
      coreStop: 0.12,
      middleStop: 0.45,
      haloCore: { color: '#e3c48d', size: 5.8, intensity: 0.12 },
      haloShell: { color: '#3d4666', size: 9.5, intensity: 0.03 },
    },
  } satisfies Record<string, ClusterPalette>,
};
