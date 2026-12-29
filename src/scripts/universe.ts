import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { navigate } from 'astro:transitions/client';
import gsap from 'gsap';
import { clusterVisuals, type ClusterPalette } from '../data/clusterVisuals';

type BodyType = 'nebula' | 'ringed-planet' | 'star-system';

interface ProjectBodyData {
  id: string;
  title: string;
  bodyType: BodyType;
}

interface Body {
  id: string;
  title: string;
  position: THREE.Vector3;
  hitRadius: number;
  group: THREE.Group;
  core: THREE.Group;
  shell: THREE.Group;
  dragOffset: THREE.Vector3;
  dragVelocity: THREE.Vector3;
  shellOffset: THREE.Vector3;
  shellVelocity: THREE.Vector3;
  partOffset: THREE.Vector3;
  baseScale: number;
}

const MAX_BODIES = 8;

// --- GPU particle simulation (GPGPU / FBO) ---
// Two float textures hold position and velocity. Static home/param textures hold
// each particle's rest position, orbital speed, size, layer and drag lag.
// The fragment shaders below are prefixed with `uniform sampler2D texturePosition;`
// and `uniform sampler2D textureVelocity;` by GPUComputationRenderer.
const GPU_VELOCITY_FRAGMENT = /* glsl */ `
  uniform sampler2D textureHome;
  uniform sampler2D textureParams;
  uniform float uTime;
  uniform float uDelta;
  uniform float uMotion;
  uniform float uGroupCount;
  uniform float uWarp;
  uniform vec3 uCamDir;
  uniform vec3 uCenterCore[${MAX_BODIES}];
  uniform vec3 uCenterShell[${MAX_BODIES}];
  uniform vec3 uDragVel[${MAX_BODIES}];
  uniform vec3 uLightPos[${MAX_BODIES}];
  uniform float uBurst[${MAX_BODIES}];
  uniform float uBurstKick[${MAX_BODIES}];
  uniform float uReshape[${MAX_BODIES}];

  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    float idx = floor(gl_FragCoord.y) * resolution.x + floor(gl_FragCoord.x);
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);
    vec4 home = texture2D(textureHome, uv);
    vec4 param = texture2D(textureParams, uv);

    float group = mod(idx, uGroupCount);
    float seed = param.y;
    float lag = param.w;
    vec3 target;
    float stiffness;
    float damping;

    if (group < 0.5) {
      // Deep-space background: gentle drift, plus a subtle in-particle rush on flights.
      float t = uTime * uMotion;
      vec3 drift = vec3(
        sin(t * 0.11 + seed * 31.4),
        cos(t * 0.08 + seed * 19.7) * 0.6,
        sin(t * 0.07 + seed * 47.2)
      ) * 0.35;
      target = home.xyz + drift + uCamDir * (uWarp * (0.35 + seed * 1.4));
      stiffness = 1.8;
      damping = 2.6;
      float dtStep = min(uDelta, 0.033);
      vec3 accel = (target - pos.xyz) * stiffness - vel.xyz * damping;
      vel.xyz += accel * dtStep;
    } else {
      int gi = int(group - 0.5);
      vec3 centerCore = vec3(0.0);
      vec3 centerShell = vec3(0.0);
      vec3 dragVel = vec3(0.0);
      for (int i = 0; i < ${MAX_BODIES}; i++) {
        if (i == gi) {
          centerCore = uCenterCore[i];
          centerShell = uCenterShell[i];
          dragVel = uDragVel[i];
        }
      }
      float angle = uTime * home.w * uMotion;
      float c = cos(angle);
      float s = sin(angle);
      vec3 h = vec3(
        home.x * c - home.z * s,
        home.y + sin(uTime * 0.5 * uMotion + seed * 6.2831) * 0.035,
        home.x * s + home.z * c
      );

      float burst = 0.0;
      float reshape = 0.0;
      vec3 lightPos = centerCore;
      float kick = 0.0;
      for (int i = 0; i < ${MAX_BODIES}; i++) {
        if (i == gi) {
          burst = uBurst[i];
          reshape = uReshape[i];
          lightPos = uLightPos[i];
          kick = uBurstKick[i];
        }
      }

      // Phase 4: scroll reshapes the focused cluster into a wider, lifted swirl.
      if (reshape > 0.001) {
        float twist = reshape * (0.9 + seed * 0.7) + uTime * 0.22 * reshape * uMotion;
        float ct = cos(twist);
        float st = sin(twist);
        vec3 spun = vec3(h.x * ct - h.z * st, h.y, h.x * st + h.z * ct);
        spun.xz *= 1.0 + reshape * (0.22 + seed * 0.48);
        spun.y += reshape * sin(seed * 12.566 + uTime * 0.7 * uMotion) * (0.45 + length(h.xz) * 0.14);
        h = mix(h, spun, reshape);
      }

      vec3 center = mix(centerCore, centerShell, lag);
      target = center + h - dragVel * (lag * 0.4);
      stiffness = mix(26.0, 8.0, lag) * mix(1.0, 0.55, reshape);
      damping = mix(9.0, 4.5, lag);

      float dtStep = min(uDelta, 0.033);
      vec3 clusterAccel = (target - pos.xyz) * stiffness - vel.xyz * damping;
      if (burst > 0.001) {
        // Gravity-like orbit around the light, with swirl, slight lag and settle.
        vec3 rel = pos.xyz - lightPos;
        float r = max(length(rel), 0.28);
        vec3 radial = rel / r;
        float orbitR = max(0.7, length(home.xyz) * 1.32 + (seed - 0.5) * 1.1);
        float gravity = 4.2 / max(r * r, 0.7);
        float radialSpring = (orbitR - r) * 2.6;
        vec3 axis = normalize(vec3(0.22, 1.0, 0.15));
        vec3 tangent = normalize(cross(axis, radial) + vec3(0.0001, 0.0, 0.0002));
        float orbitSpeed = (0.85 + (1.0 - seed) * 1.0) / sqrt(max(orbitR, 0.5));
        vec3 orbitVel = tangent * orbitSpeed * 1.9 + radial * (radialSpring - gravity);
        vec3 orbitAccel = (orbitVel - vel.xyz) * 2.6;
        vec3 kickDir = normalize(radial + vec3(0.001, 0.002, 0.003));
        vel.xyz += mix(clusterAccel, orbitAccel, burst) * dtStep;
        vel.xyz += kickDir * kick * (0.55 + seed * 1.1) * dtStep;
      } else {
        vel.xyz += clusterAccel * dtStep;
      }
    }
    gl_FragColor = vec4(vel.xyz, vel.w);
  }
`;

const GPU_POSITION_FRAGMENT = /* glsl */ `
  uniform float uDelta;
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);
    vec4 vel = texture2D(textureVelocity, uv);
    pos.xyz += vel.xyz * min(uDelta, 0.033);
    gl_FragColor = pos;
  }
`;

const GPU_RENDER_VERTEX = /* glsl */ `
  attribute vec2 aUv;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aSeed;
  attribute float aLayer;
  attribute float aGroup;
  attribute float aRadiusT;
  uniform sampler2D texturePosition;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uMotion;
  uniform float uReveal;
  uniform float uSizeScale;
  uniform float uClusterOpacity;
  uniform float uCoreOpacityMin;
  uniform float uCoreOpacityFalloff;
  uniform float uCoreSizeMin;
  uniform float uCoreSizeFalloff;
  uniform vec3 uLightTint;
  uniform float uLightTintAmount;
  uniform float uLightColorBoost;
  uniform float uLightAlphaBoost;
  uniform vec3 uLightPos[${MAX_BODIES}];
  uniform float uLightPower[${MAX_BODIES}];
  varying vec3 vColor;
  varying float vAlpha;
  varying float vLayer;
  void main() {
    vec3 pos = texture2D(texturePosition, aUv).xyz;
    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float depth = max(-mvPosition.z, 0.5);

    // Cluster-only core falloff: smaller, dimmer points near the core so individual
    // stars stay distinct. Background group (aGroup == 0) keeps sizeFactor/alpha 1.
    float sizeFactor = 1.0;
    float alphaFactor = 1.0;
    if (aGroup > 0.5) {
      float t = clamp(aRadiusT, 0.0, 1.0);
      sizeFactor = mix(uCoreSizeMin, 1.0, smoothstep(0.0, max(uCoreSizeFalloff, 0.001), t));
      alphaFactor = mix(uCoreOpacityMin, 1.0, smoothstep(0.0, max(uCoreOpacityFalloff, 0.001), t)) * uClusterOpacity;
    }
    gl_PointSize = clamp(
      aSize * sizeFactor * uSizeScale * uPixelRatio * (95.0 / depth),
      0.85,
      max(mix(24.0, 6.0, aLayer) * sizeFactor * uPixelRatio, 0.85)
    );

    float nearFade = smoothstep(0.7, 3.0, depth);
    float farFade = 1.0 - smoothstep(48.0, 92.0, depth);
    float twinkle = 0.8 + 0.2 * sin(uTime * (0.6 + aSeed * 1.4) * uMotion + aSeed * 6.2831);
    float layerAlpha = mix(0.36, 1.0, aLayer);
    // The revealed light source illuminates nearby particles.
    vec3 litColor = aColor;
    float litBoost = 1.0;
    if (aGroup > 0.5) {
      int gi = int(aGroup - 0.5);
      for (int i = 0; i < ${MAX_BODIES}; i++) {
        if (i == gi) {
          float dist = distance(pos, uLightPos[i]);
          float lit = uLightPower[i] * exp(-dist * dist * 0.085);
          litColor += uLightTint * lit * uLightTintAmount + aColor * lit * uLightColorBoost;
          litBoost += lit * uLightAlphaBoost;
        }
      }
    }
    vAlpha = uReveal * nearFade * farFade * twinkle * layerAlpha * alphaFactor * litBoost;
    vColor = litColor;
    vLayer = aLayer;
  }
`;

// Soft round sprite drawn entirely in the shader: no square or blurry textures.
const PARTICLE_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vLayer;
  void main() {
    float d2 = dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5) * 4.0;
    if (d2 > 1.0) discard;
    float soft = exp(-d2 * 4.8) * (1.0 - smoothstep(0.6, 1.0, d2));
    float star = exp(-d2 * 12.0) + exp(-d2 * 3.2) * 0.16;
    float glow = mix(soft, star, vLayer);
    if (glow < 0.004) discard;
    gl_FragColor = vec4(vColor, glow * vAlpha);
  }
`;

const HALO_VERTEX = /* glsl */ `
  uniform float uPixelRatio;
  uniform float uSize;
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp(uSize * uPixelRatio * (22.0 / max(-mvPosition.z, 1.0)), 8.0, 160.0 * uPixelRatio);
  }
`;

const HALO_FRAGMENT = /* glsl */ `
  uniform float uReveal;
  uniform float uIntensity;
  uniform vec3 uColor;
  void main() {
    float d2 = dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5) * 4.0;
    if (d2 > 1.0) discard;
    float core = exp(-d2 * 8.0);
    float outer = pow(1.0 - smoothstep(0.0, 1.0, d2), 2.8);
    float glow = core * 0.5 + outer * 0.5;
    if (glow < 0.004) discard;
    vec3 color = mix(uColor, vec3(1.0, 0.98, 0.94), core * 0.6);
    gl_FragColor = vec4(color, glow * uIntensity * uReveal);
  }
`;

const BURST_VERTEX = /* glsl */ `
  attribute vec3 aDirection;
  attribute float aSpeed;
  attribute float aSize;
  attribute float aSeed;
  uniform float uProgress;
  uniform float uCool;
  uniform float uCharge;
  uniform float uMode; // 0 = charge/implode, 1 = first-person blast
  uniform float uPixelRatio;
  uniform float uReveal;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vLayer;
  void main() {
    vec3 dir = normalize(aDirection);
    vec3 p;
    float sizeBoost = 1.0;
    float alpha = 1.0;

    if (uMode < 0.5) {
      float inward = mix(14.0, 0.45, smoothstep(0.0, 1.0, uCharge));
      float swirl = (1.0 - uCharge) * 0.35 + uCharge * (2.4 + aSpeed * 1.8);
      float c = cos(swirl);
      float s = sin(swirl);
      vec3 spun = vec3(dir.x * c - dir.z * s, dir.y * 0.75, dir.x * s + dir.z * c);
      p = spun * inward * mix(0.45, 1.0, aSpeed);
      p.y += sin(aSeed * 8.0 + uCharge * 10.0) * 0.18 * (1.0 - uCharge);
      sizeBoost = mix(0.35, 1.35, uCharge);
      alpha = mix(0.0, 0.85, smoothstep(0.02, 0.25, uCharge));
    } else {
      // First-person blast: particles rush from origin toward and past the camera.
      float t = uProgress;
      float travel = pow(t, 0.72) * (10.0 + aSpeed * 44.0);
      float z = mix(-26.0, 10.5, clamp(travel / 42.0, 0.0, 1.0));
      float spread = mix(0.35, 10.5, smoothstep(-18.0, 8.0, z));
      spread *= mix(0.55, 1.0, aSpeed);
      vec2 side = normalize(dir.xy + vec2(0.0001, 0.0002));
      float swirl = t * (0.5 + (1.0 - aSpeed) * 0.8);
      float c = cos(swirl);
      float s = sin(swirl);
      side = vec2(side.x * c - side.y * s, side.x * s + side.y * c);
      p = vec3(side * spread, z);
      p.y *= 0.72;
      float near = smoothstep(2.0, 8.5, z);
      sizeBoost = mix(0.9, 2.4, smoothstep(-20.0, 6.0, z));
      alpha = (1.0 - smoothstep(0.78, 1.0, t)) * mix(0.7, 0.12, near);
      alpha *= smoothstep(0.0, 0.06, t);
    }

    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float perspective = 150.0 / max(-mvPosition.z, 0.35);
    gl_PointSize = clamp(aSize * uPixelRatio * perspective * sizeBoost, 0.8, 22.0 * uPixelRatio);

    vec3 hot = mix(vec3(1.0, 0.98, 0.94), vec3(0.84, 0.90, 1.0), fract(aSeed * 7.3));
    vec3 cool = mix(vec3(0.89, 0.77, 0.55), vec3(0.66, 0.75, 0.90), fract(aSeed * 3.7));
    cool = mix(cool, vec3(0.85, 0.66, 0.63), smoothstep(0.72, 0.9, fract(aSeed * 11.1)));
    cool = mix(cool, vec3(0.42, 0.345, 0.30), smoothstep(0.9, 1.0, fract(aSeed * 11.1)));
    float cooled = clamp(uCool * 0.75 + aSpeed * aSpeed * 0.3 * uProgress, 0.0, 1.0);
    vColor = mix(hot, cool, cooled);
    vAlpha = alpha * uReveal;
    vLayer = 0.9;
  }
`;

const CORE_VERTEX = /* glsl */ `
  uniform float uFlash;
  uniform float uPixelRatio;
  varying float vFlash;
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp((2.0 + uFlash * 240.0) * uPixelRatio * (21.0 / max(-mvPosition.z, 1.0)), 2.0, 360.0 * uPixelRatio);
    vFlash = uFlash;
  }
`;

const CORE_FRAGMENT = /* glsl */ `
  varying float vFlash;
  void main() {
    float d2 = dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5) * 4.0;
    if (d2 > 1.0) discard;
    float core = exp(-d2 * 18.0);
    float halo = exp(-d2 * 3.0);
    float glow = core + halo * 0.45;
    if (glow < 0.004) discard;
    vec3 color = mix(vec3(1.0, 0.89, 0.72), vec3(1.0, 0.99, 0.96), core);
    gl_FragColor = vec4(color, glow * vFlash);
  }
`;

function makeHalo(pixelRatio: number, size: number, intensity: number, color: THREE.Color): THREE.Points {
  return new THREE.Points(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    new THREE.ShaderMaterial({
      vertexShader: HALO_VERTEX,
      fragmentShader: HALO_FRAGMENT,
      uniforms: {
        uPixelRatio: { value: pixelRatio },
        uSize: { value: size },
        uIntensity: { value: intensity },
        uColor: { value: color },
        uReveal: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
}

interface ParticleSlot {
  x: number;
  y: number;
  z: number;
  omega: number;
  sizeScale: number;
  brightness: number;
  layer: number; // 0 = soft round puff, 1 = crisp tiny star
  lag: number; // 0 = tight core, 1 = laggy outer shell
}

function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

// Temperature range: warm amber -> neutral white -> cool blue, with rare rose accents.
function temperatureColor(temp: number): THREE.Color {
  const warm = new THREE.Color('#f2cf9e');
  const neutral = new THREE.Color('#f2f0eb');
  const cool = new THREE.Color('#a9c6ee');
  const rose = new THREE.Color('#dfb0a7');
  const base = temp < 0.5
    ? warm.clone().lerp(neutral, temp * 2)
    : neutral.clone().lerp(cool, (temp - 0.5) * 2);
  if (temp > 0.88) base.lerp(rose, 0.4);
  return base;
}

function bodySlot(type: BodyType, index: number): ParticleSlot {
  const base: ParticleSlot = { x: 0, y: 0, z: 0, omega: 0.12, sizeScale: 1, brightness: 0.7, layer: 1, lag: 0.3 };
  const rnd = (a: number, b: number) => a + Math.random() * (b - a);
  const large = Math.random() < 0.035;
  const medium = !large && Math.random() < 0.16;
  base.sizeScale = large ? rnd(2.0, 3.4) : medium ? rnd(1.05, 1.75) : rnd(0.35, 0.9);
  base.layer = large ? 0.05 : medium ? (Math.random() < 0.5 ? 0.3 : 0.85) : 1.0;
  base.brightness = large ? rnd(0.12, 0.3) : medium ? rnd(0.3, 0.65) : rnd(0.45, 1.0);

  if (type === 'nebula') {
    const arm = index % 3;
    const radius = 0.08 + Math.pow(Math.random(), 1.05) * 3.2;
    const angle = radius * 1.75 + (arm * Math.PI * 2) / 3 + (Math.random() + Math.random() - 1) * (0.25 + radius * 0.2);
    base.x = Math.cos(angle) * radius;
    base.z = Math.sin(angle) * radius;
    base.y = (Math.random() + Math.random() - 1) * (0.55 - radius * 0.1);
    const coreStar = radius < 0.75;
    base.lag = coreStar ? rnd(0.02, 0.22) : rnd(0.25, 0.95);
    base.omega = (0.14 + Math.random() * 0.06) / (0.55 + radius * 0.3);
    if (coreStar) base.brightness = Math.min(1, base.brightness * 1.25);
  } else if (type === 'ringed-planet') {
    const r = Math.random();
    const tilt = 0.45;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    if (r < 0.28) {
      const radius = Math.pow(Math.random(), 1.9) * 1.25;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      base.x = radius * Math.sin(phi) * Math.cos(theta);
      base.y = radius * Math.cos(phi) * 0.82;
      base.z = radius * Math.sin(phi) * Math.sin(theta);
      base.lag = rnd(0.02, 0.2);
      base.omega = rnd(0.16, 0.26);
    } else if (r < 0.72) {
      const radius = 2.0 + Math.random() * 1.55;
      const angle = Math.random() * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = (Math.random() - 0.5) * 0.1;
      base.x = x;
      base.y = y * ct - z * st;
      base.z = y * st + z * ct;
      base.lag = rnd(0.3, 0.65);
      base.omega = 0.26 / Math.sqrt(radius);
    } else if (r < 0.9) {
      const radius = 3.7 + Math.random() * 1.0;
      const angle = Math.random() * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = (Math.random() - 0.5) * 0.22;
      base.x = x;
      base.y = y * ct - z * st;
      base.z = y * st + z * ct;
      base.lag = rnd(0.7, 1.0);
      base.omega = 0.12;
      base.brightness *= 0.7;
    } else {
      const radius = Math.pow(Math.random(), 1.2) * 2.0;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      base.x = radius * Math.sin(phi) * Math.cos(theta) * 1.8;
      base.y = radius * Math.cos(phi) * 0.5;
      base.z = radius * Math.sin(phi) * Math.sin(theta) * 1.8;
      base.lag = rnd(0.75, 1.0);
      base.omega = 0.07;
      base.brightness *= 0.55;
    }
  } else {
    const p = Math.random();
    if (p < 0.42) {
      const radius = Math.pow(Math.random(), 2.0) * 1.35;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      base.x = radius * Math.sin(phi) * Math.cos(theta);
      base.y = radius * Math.cos(phi) * 0.8;
      base.z = radius * Math.sin(phi) * Math.sin(theta);
      base.lag = rnd(0.02, 0.22);
      base.omega = rnd(0.18, 0.28);
      base.brightness = Math.min(1, base.brightness * 1.2);
    } else if (p < 0.82) {
      const satellites = [
        { radius: 1.8, angle: 0.3, spread: 0.34 },
        { radius: 2.35, angle: 1.45, spread: 0.42 },
        { radius: 2.85, angle: 2.6, spread: 0.36 },
        { radius: 3.45, angle: 3.75, spread: 0.46 },
        { radius: 4.1, angle: 4.85, spread: 0.4 },
      ];
      const sat = pick(satellites);
      const dx = (Math.random() + Math.random() + Math.random() - 1.5) * sat.spread;
      const dy = (Math.random() + Math.random() - 1) * sat.spread * 0.55;
      const dz = (Math.random() + Math.random() + Math.random() - 1.5) * sat.spread;
      const x = Math.cos(sat.angle) * sat.radius + dx;
      const z = Math.sin(sat.angle) * sat.radius + dz;
      base.x = x;
      base.y = dy - z * 0.2;
      base.z = z * 0.98;
      base.lag = rnd(0.45, 0.9);
      base.omega = (0.16 / Math.sqrt(sat.radius)) * (0.55 + sat.radius * 0.2);
    } else {
      const radius = 2.2 + Math.pow(Math.random(), 0.8) * 3.2;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      base.x = radius * Math.sin(phi) * Math.cos(theta);
      base.y = radius * Math.cos(phi) * 0.7;
      base.z = radius * Math.sin(phi) * Math.sin(theta);
      base.lag = rnd(0.75, 1.0);
      base.omega = 0.06;
      base.brightness *= 0.6;
    }
  }
  return base;
}

function ambientSlot(): ParticleSlot {
  const slot: ParticleSlot = { x: 0, y: 0, z: 0, omega: 0, sizeScale: 1, brightness: 0.7, layer: 1, lag: 0 };
  const rnd = (a: number, b: number) => a + Math.random() * (b - a);
  const large = Math.random() < 0.02;
  const medium = !large && Math.random() < 0.14;
  slot.sizeScale = large ? rnd(1.8, 3.0) : medium ? rnd(1.0, 1.6) : rnd(0.35, 0.85);
  slot.layer = large ? 0.0 : medium ? 0.45 : 1.0;
  slot.brightness = large ? rnd(0.1, 0.24) : medium ? rnd(0.28, 0.6) : rnd(0.4, 0.95);

  const band = Math.random();
  if (band < 0.55) {
    // Wide deep starfield.
    const r = 38 + Math.random() * 57;
    const theta = Math.random() * Math.PI * 2;
    const u = Math.random() * 2 - 1;
    const s = Math.sqrt(1 - u * u);
    slot.x = r * s * Math.cos(theta);
    slot.y = r * u * 0.65;
    slot.z = r * s * Math.sin(theta);
  } else if (band < 0.73) {
    // Tilted dust band.
    const radius = 34 + Math.random() * 48;
    const angle = Math.random() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const thickness = (Math.random() + Math.random() + Math.random() - 1.5) * 3.4;
    slot.x = x;
    slot.y = thickness * Math.cos(0.42) - z * Math.sin(0.42) * 0.35;
    slot.z = z * Math.cos(0.42);
    slot.layer *= 0.5;
    slot.brightness *= 0.7;
  } else if (band < 0.88) {
    // Soft nebula patches.
    const patches = [
      { x: -26, y: 12, z: -32 },
      { x: 28, y: -10, z: -34 },
      { x: -14, y: -16, z: -26 },
      { x: 16, y: 18, z: -38 },
      { x: 0, y: -24, z: -42 },
    ];
    const patch = pick(patches);
    const spread = 7 + Math.random() * 8;
    slot.x = patch.x + (Math.random() + Math.random() + Math.random() - 1.5) * spread;
    slot.y = patch.y + (Math.random() + Math.random() + Math.random() - 1.5) * spread * 0.6;
    slot.z = patch.z + (Math.random() + Math.random() - 1) * spread;
    slot.layer = 0.0;
    slot.sizeScale *= 1.5;
    slot.brightness *= 0.65;
  } else {
    // Distant star clumps for parallax.
    const clusterCount = 12;
    const c = Math.floor(Math.random() * clusterCount);
    const angle = (c / clusterCount) * Math.PI * 2 + 0.4;
    const radius = 20 + (c % 3) * 8;
    const cx = Math.cos(angle) * radius;
    const cy = Math.sin(angle * 1.7) * 13;
    const cz = -16 - (c % 4) * 7;
    const spread = Math.pow(Math.random(), 1.4) * 1.7;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(Math.random() * 2 - 1);
    slot.x = cx + spread * Math.sin(phi) * Math.cos(theta);
    slot.y = cy + spread * Math.cos(phi) * 0.7;
    slot.z = cz + spread * Math.sin(phi) * Math.sin(theta);
    slot.layer = 1.0;
  }
  return slot;
}

interface ParticleField {
  points: THREE.Points;
  material: THREE.ShaderMaterial;
  gpuCompute: GPUComputationRenderer | null;
  posVar: ReturnType<GPUComputationRenderer['addVariable']> | null;
  velUniforms: Record<string, THREE.IUniform> | null;
  posUniforms: Record<string, THREE.IUniform> | null;
  total: number;
  setDrawFraction: (fraction: number, sizeScale: number) => void;
}

function paletteForProject(id: string): ClusterPalette {
  const palettes: Record<string, ClusterPalette> = clusterVisuals.palettes;
  return palettes[id] ?? clusterVisuals.palettes.fallback;
}

interface RgbStop {
  r: number;
  g: number;
  b: number;
}

interface GroupPaletteStops {
  bodyType: BodyType;
  core: RgbStop;
  middle: RgbStop;
  edge: RgbStop;
  radiusScale: number;
  coreStop: number;
  middleStop: number;
}

function createParticleField(
  renderer: THREE.WebGLRenderer,
  pixelRatio: number,
  motion: number,
  projectDefs: { id: string; bodyType: BodyType }[],
  centers: THREE.Vector3[],
  textureSize: number,
): ParticleField {
  const total = textureSize * textureSize;
  const groupCount = projectDefs.length + 1;
  const pConf = clusterVisuals.particles;

  // Precompute per-project palette stops in sRGB channel values so HSL jitter is
  // perceptual and gradients blend smoothly between core -> middle -> edge.
  const srgbScratch = { r: 0, g: 0, b: 0 };
  const toSrgbStop = (hex: string): RgbStop => {
    new THREE.Color(hex).getRGB(srgbScratch, THREE.SRGBColorSpace);
    return { r: srgbScratch.r, g: srgbScratch.g, b: srgbScratch.b };
  };
  const groupPalettes: (GroupPaletteStops | null)[] = [null];
  for (let g = 1; g < groupCount; g++) {
    const def = projectDefs[g - 1]!;
    const p = paletteForProject(def.id);
    const coreStop = THREE.MathUtils.clamp(p.coreStop, 0, 1);
    groupPalettes.push({
      bodyType: def.bodyType,
      core: toSrgbStop(p.core),
      middle: toSrgbStop(p.middle),
      edge: toSrgbStop(p.edge),
      radiusScale: Math.max(p.radiusScale, 0.001),
      coreStop,
      middleStop: THREE.MathUtils.clamp(Math.max(p.middleStop, coreStop + 0.001), coreStop, 1),
    });
  }

  const home = new Float32Array(total * 4);
  const params = new Float32Array(total * 4);
  const colors = new Float32Array(total * 3);
  const pos0 = new Float32Array(total * 4);
  const vel0 = new Float32Array(total * 4);
  const uvs = new Float32Array(total * 2);
  const groups = new Float32Array(total);
  const sizes = new Float32Array(total);
  const seeds = new Float32Array(total);
  const layers = new Float32Array(total);
  const radii = new Float32Array(total);

  const c = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };

  for (let i = 0; i < total; i++) {
    const group = i % groupCount;
    const seed = Math.random();
    const temp = Math.random();
    const center = group === 0 ? null : centers[group - 1] ?? new THREE.Vector3();
    let slot: ParticleSlot;
    let radiusT = 1;

    if (group === 0) {
      // Deep-space background stays white with faint temperature tints.
      slot = ambientSlot();
      c.copy(temperatureColor(temp)).multiplyScalar(slot.brightness * pConf.ambientOpacity);
    } else {
      const gp = groupPalettes[group]!;
      slot = bodySlot(gp.bodyType, i);
      // Normalised home radius is static per particle, so colours/size stay stable
      // while stars orbit, lag on drag or swirl around the light.
      radiusT = THREE.MathUtils.clamp(Math.hypot(slot.x, slot.y, slot.z) / gp.radiusScale, 0, 1);

      let r: number;
      let g: number;
      let b: number;
      if (radiusT <= gp.coreStop) {
        r = gp.core.r;
        g = gp.core.g;
        b = gp.core.b;
      } else if (radiusT < gp.middleStop) {
        const k = THREE.MathUtils.smoothstep(radiusT, gp.coreStop, gp.middleStop);
        r = gp.core.r + (gp.middle.r - gp.core.r) * k;
        g = gp.core.g + (gp.middle.g - gp.core.g) * k;
        b = gp.core.b + (gp.middle.b - gp.core.b) * k;
      } else {
        const k = THREE.MathUtils.smoothstep(radiusT, gp.middleStop, 1);
        r = gp.middle.r + (gp.edge.r - gp.middle.r) * k;
        g = gp.middle.g + (gp.edge.g - gp.middle.g) * k;
        b = gp.middle.b + (gp.edge.b - gp.middle.b) * k;
      }

      c.setRGB(r, g, b, THREE.SRGBColorSpace);
      c.getHSL(hsl, THREE.SRGBColorSpace);
      const hueOffset = (Math.random() * 2 - 1) * pConf.hueJitter;
      const satOffset = (Math.random() * 2 - 1) * pConf.satJitter;
      c.setHSL(hsl.h + hueOffset, hsl.s + satOffset, hsl.l, THREE.SRGBColorSpace);
      const brightnessVar = Math.max(0.05, 1 + (Math.random() * 2 - 1) * pConf.brightnessJitter);
      // c is now linear working-space RGB after setHSL conversion.
      c.multiplyScalar(slot.brightness * brightnessVar);
    }

    home[i * 4] = slot.x;
    home[i * 4 + 1] = slot.y;
    home[i * 4 + 2] = slot.z;
    home[i * 4 + 3] = slot.omega;

    params[i * 4] = slot.sizeScale;
    params[i * 4 + 1] = seed;
    params[i * 4 + 2] = slot.layer;
    params[i * 4 + 3] = slot.lag;

    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;

    pos0[i * 4] = slot.x + (center?.x ?? 0);
    pos0[i * 4 + 1] = slot.y + (center?.y ?? 0);
    pos0[i * 4 + 2] = slot.z + (center?.z ?? 0);
    pos0[i * 4 + 3] = seed;
    vel0[i * 4 + 3] = 0;

    uvs[i * 2] = ((i % textureSize) + 0.5) / textureSize;
    uvs[i * 2 + 1] = (Math.floor(i / textureSize) + 0.5) / textureSize;
    groups[i] = group;
    sizes[i] = slot.sizeScale;
    seeds[i] = seed;
    layers[i] = slot.layer;
    radii[i] = radiusT;
  }

  const makeStaticTexture = (data: Float32Array): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, textureSize, textureSize, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  };
  const homeTex = makeStaticTexture(home);
  const paramTex = makeStaticTexture(params);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 3), 3));
  geometry.setAttribute('aUv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geometry.setAttribute('aLayer', new THREE.BufferAttribute(layers, 1));
  geometry.setAttribute('aGroup', new THREE.BufferAttribute(groups, 1));
  geometry.setAttribute('aRadiusT', new THREE.BufferAttribute(radii, 1));
  geometry.setDrawRange(0, total);

  const material = new THREE.ShaderMaterial({
    vertexShader: GPU_RENDER_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    uniforms: {
      texturePosition: { value: null },
      uTime: { value: 0 },
      uPixelRatio: { value: pixelRatio },
      uMotion: { value: motion },
      uReveal: { value: 1 },
      uSizeScale: { value: 1 },
      uClusterOpacity: { value: pConf.clusterOpacity },
      uCoreOpacityMin: { value: pConf.coreOpacityMin },
      uCoreOpacityFalloff: { value: pConf.coreOpacityFalloff },
      uCoreSizeMin: { value: pConf.coreSizeMin },
      uCoreSizeFalloff: { value: pConf.coreSizeFalloff },
      uLightTint: { value: new THREE.Color(clusterVisuals.light.tintColor) },
      uLightTintAmount: { value: clusterVisuals.light.tintAmount },
      uLightColorBoost: { value: clusterVisuals.light.colorBoost },
      uLightAlphaBoost: { value: clusterVisuals.light.alphaBoost },
      uLightPos: { value: Array.from({ length: MAX_BODIES }, () => new THREE.Vector3()) },
      uLightPower: { value: new Array<number>(MAX_BODIES).fill(0) },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  const centerCore = Array.from({ length: MAX_BODIES }, () => new THREE.Vector3());
  const centerShell = Array.from({ length: MAX_BODIES }, () => new THREE.Vector3());
  const dragVel = Array.from({ length: MAX_BODIES }, () => new THREE.Vector3());
  const lightPos = Array.from({ length: MAX_BODIES }, () => new THREE.Vector3());

  let gpuCompute: GPUComputationRenderer | null = null;
  let posVar: ReturnType<GPUComputationRenderer['addVariable']> | null = null;
  let velUniforms: Record<string, THREE.IUniform> | null = null;
  let posUniforms: Record<string, THREE.IUniform> | null = null;

  const canFloat = renderer.extensions.has('EXT_color_buffer_float');
  const canHalf = renderer.extensions.has('EXT_color_buffer_half_float');
  if (canFloat || canHalf) {
    gpuCompute = new GPUComputationRenderer(textureSize, textureSize, renderer);
    gpuCompute.setDataType(canFloat ? THREE.FloatType : THREE.HalfFloatType);
    const dtPosition = gpuCompute.createTexture();
    const dtVelocity = gpuCompute.createTexture();
    (dtPosition.image.data as Float32Array).set(pos0);
    (dtVelocity.image.data as Float32Array).set(vel0);

    const velVar = gpuCompute.addVariable('textureVelocity', GPU_VELOCITY_FRAGMENT, dtVelocity);
    posVar = gpuCompute.addVariable('texturePosition', GPU_POSITION_FRAGMENT, dtPosition);
    gpuCompute.setVariableDependencies(velVar, [posVar, velVar]);
    gpuCompute.setVariableDependencies(posVar, [posVar, velVar]);

    velUniforms = velVar.material.uniforms as Record<string, THREE.IUniform>;
    posUniforms = posVar.material.uniforms as Record<string, THREE.IUniform>;
    Object.assign(velUniforms, {
      textureHome: { value: homeTex },
      textureParams: { value: paramTex },
      uTime: { value: 0 },
      uDelta: { value: 0 },
      uMotion: { value: motion },
      uGroupCount: { value: groupCount },
      uWarp: { value: 0 },
      uCamDir: { value: new THREE.Vector3(0, 0, -1) },
      uCenterCore: { value: centerCore },
      uCenterShell: { value: centerShell },
      uDragVel: { value: dragVel },
      uLightPos: { value: lightPos },
      uBurst: { value: new Array<number>(MAX_BODIES).fill(0) },
      uBurstKick: { value: new Array<number>(MAX_BODIES).fill(0) },
      uReshape: { value: new Array<number>(MAX_BODIES).fill(0) },
    });
    Object.assign(posUniforms, { uDelta: { value: 0 } });

    const error = gpuCompute.init();
    if (error !== null) {
      console.warn('GPU particle simulation unavailable:', error);
      gpuCompute = null;
      posVar = null;
      velUniforms = null;
      posUniforms = null;
    }
  }

  if (gpuCompute && posVar) {
    material.uniforms.texturePosition.value = gpuCompute.getCurrentRenderTarget(posVar).texture;
  } else {
    // Static fallback if float render targets are unsupported.
    const fallback = new THREE.DataTexture(pos0, textureSize, textureSize, THREE.RGBAFormat, THREE.FloatType);
    fallback.minFilter = THREE.NearestFilter;
    fallback.magFilter = THREE.NearestFilter;
    fallback.needsUpdate = true;
    material.uniforms.texturePosition.value = fallback;
  }

  return {
    points,
    material,
    gpuCompute,
    posVar,
    velUniforms,
    posUniforms,
    total,
    setDrawFraction: (fraction: number, sizeScale: number) => {
      geometry.setDrawRange(0, Math.floor(total * fraction));
      material.uniforms.uSizeScale.value = sizeScale;
    },
  };
}

function createBurst(pixelRatio: number, lowPower: boolean) {
  const count = lowPower ? 700 : 1800;
  const positions = new Float32Array(count * 3);
  const directions = new Float32Array(count * 3);
  const speeds = new Float32Array(count);
  const sizes = new Float32Array(count);
  const seeds = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    directions[i * 3] = s * Math.cos(theta);
    directions[i * 3 + 1] = u * 0.75;
    directions[i * 3 + 2] = s * Math.sin(theta);
    speeds[i] = 0.35 + Math.pow(Math.random(), 0.6) * 0.85;
    sizes[i] = 1.2 + Math.random() * 3.4;
    seeds[i] = Math.random();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aDirection', new THREE.BufferAttribute(directions, 3));
  geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

  const material = new THREE.ShaderMaterial({
    vertexShader: BURST_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    uniforms: {
      uProgress: { value: 0 },
      uCool: { value: 0 },
      uCharge: { value: 0 },
      uMode: { value: 0 },
      uPixelRatio: { value: pixelRatio },
      uReveal: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const coreMaterial = new THREE.ShaderMaterial({
    vertexShader: CORE_VERTEX,
    fragmentShader: CORE_FRAGMENT,
    uniforms: {
      uFlash: { value: 0 },
      uPixelRatio: { value: pixelRatio },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const core = new THREE.Points(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    coreMaterial,
  );

  return { points: new THREE.Points(geometry, material), material, core, coreMaterial };
}

function positionFor(index: number, type: BodyType): THREE.Vector3 {
  const presets: Record<BodyType, [number, number, number]> = {
    nebula: [-8, 1.2, 0],
    'ringed-planet': [8, -1.4, 1],
    'star-system': [0, 4.6, -6],
  };
  if (index < 3 && presets[type]) {
    return new THREE.Vector3(...presets[type]);
  }
  const angle = ((index - 3) / Math.max(3, index)) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(angle) * 10, Math.sin(angle * 1.6) * 4, -4 - index * 1.5);
}

function hitRadiusFor(type: BodyType): number {
  switch (type) {
    case 'nebula':
      return 3.1;
    case 'ringed-planet':
      return 3.6;
    case 'star-system':
      return 4.0;
  }
}

function init(): void {
  const container = document.getElementById('universe');
  if (!container || container.querySelector('canvas')) return;

  let projects: ProjectBodyData[] = [];
  try {
    projects = JSON.parse(container.dataset.projects ?? '[]') as ProjectBodyData[];
  } catch {
    projects = [];
  }
  if (projects.length === 0) return;

  const label = document.getElementById('universe-label');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motion = reducedMotion ? 0 : 1;
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const lowPower =
    cores <= 4 || memory <= 4 || window.matchMedia('(max-width: 720px)').matches;
  const targetPixelRatio = () => Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 2);
  const pixelRatio = targetPixelRatio();

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: !lowPower, powerPreference: 'high-performance' });
  } catch {
    document.body.dataset.universeMode = 'none';
    document.addEventListener('astro:page-load', () => {
      document.body.dataset.universeMode = 'none';
    });
    return;
  }

  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x08080b, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = clusterVisuals.bloom.exposure;
  container.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 200);
  camera.position.set(0, 2, 21);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !reducedMotion;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.enableZoom = false; // custom zoom with momentum (Phase 3)
  controls.minDistance = 11;
  controls.maxDistance = 46;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI - 0.25;
  controls.rotateSpeed = 0.55;
  controls.target.set(0, 0.8, -1);
  controls.update();

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloomBaseStrength = lowPower ? clusterVisuals.bloom.lowPowerStrength : clusterVisuals.bloom.strength;
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    bloomBaseStrength,
    clusterVisuals.bloom.radius,
    clusterVisuals.bloom.threshold,
  );
  composer.addPass(bloomPass);
  // Composite bloom in linear HDR first, then apply ACES tone mapping + sRGB once.
  composer.addPass(new OutputPass());

  const renderFrame = (): void => {
    composer.render();
  };

  const animatedMaterials: THREE.ShaderMaterial[] = [];
  const revealMaterials: THREE.ShaderMaterial[] = [];
  const register = (root: THREE.Object3D): void => {
    root.traverse((obj) => {
      const material = (obj as THREE.Points | THREE.Mesh).material;
      if (material instanceof THREE.ShaderMaterial) {
        if (material.uniforms.uTime) animatedMaterials.push(material);
        if (material.uniforms.uReveal) revealMaterials.push(material);
      }
    });
  };

  // Phase 2 (v3): one GPU-simulated particle field replaces all CPU point clouds
  // and removes every line/trail effect. Target: ~200k desktop, ~50k phone.
  const textureSize = lowPower ? 224 : 448; // 50,176 / 200,704 particles
  const bodyCenters = projects.map((project, index) => positionFor(index, project.bodyType));
  const field = createParticleField(
    renderer,
    pixelRatio,
    motion,
    projects.map((project) => ({ id: project.id, bodyType: project.bodyType })),
    bodyCenters,
    textureSize,
  );
  scene.add(field.points);
  register(field.points);
  document.body.dataset.particleCount = String(field.total);

  const bodies: Body[] = projects.map((project, index) => {
    // Only soft core halos live in the group; every particle is simulated in the FBO.
    const group = new THREE.Group();
    const core = new THREE.Group();
    const shell = new THREE.Group();
    group.add(shell);
    group.add(core);
    const position = bodyCenters[index]!;
    group.position.copy(position);
    const palette = paletteForProject(project.id);
    core.add(
      makeHalo(
        pixelRatio,
        palette.haloCore.size,
        palette.haloCore.intensity,
        new THREE.Color(palette.haloCore.color),
      ),
    );
    shell.add(
      makeHalo(
        pixelRatio,
        palette.haloShell.size,
        palette.haloShell.intensity,
        new THREE.Color(palette.haloShell.color),
      ),
    );
    register(core);
    register(shell);
    scene.add(group);
    return {
      id: project.id,
      title: project.title,
      position,
      hitRadius: hitRadiusFor(project.bodyType),
      group,
      core,
      shell,
      dragOffset: new THREE.Vector3(),
      dragVelocity: new THREE.Vector3(),
      shellOffset: new THREE.Vector3(),
      shellVelocity: new THREE.Vector3(),
      partOffset: new THREE.Vector3(),
      baseScale: 1,
    };
  });

  // --- Phase 3 (v3): light core interaction ---
  // Astro's ClientRouter swaps <body> on navigation, so persistent controls are
  // looked up on demand rather than cached from the first page.
  interface LightState {
    burst: { value: number };
    power: { value: number };
    kick: { value: number };
    pos: THREE.Vector3;
    halo: THREE.Group;
  }
  const lightIndex = (body: Body): number => bodies.indexOf(body);
  const lightStates: LightState[] = bodies.map((body) => {
    const halo = new THREE.Group();
    const lightConf = clusterVisuals.light;
    halo.add(
      makeHalo(
        pixelRatio,
        lightConf.outerHalo.size,
        lightConf.outerHalo.intensity,
        new THREE.Color(lightConf.outerHalo.color),
      ),
    );
    halo.add(
      makeHalo(
        pixelRatio,
        lightConf.innerHalo.size,
        lightConf.innerHalo.intensity,
        new THREE.Color(lightConf.innerHalo.color),
      ),
    );
    halo.position.copy(body.position);
    halo.visible = false;
    register(halo);
    scene.add(halo);
    return { burst: { value: 0 }, power: { value: 0 }, kick: { value: 0 }, pos: body.position.clone(), halo };
  });
  let litBody: Body | null = null;

  const setOpenProjectVisible = (body: Body | null): void => {
    const button = document.getElementById('open-project');
    if (!button) return;
    button.hidden = !body || document.body.dataset.universeMode !== 'explore';
    if (body) button.setAttribute('aria-label', `Open ${body.title} project`);
  };

  const restoreLight = (index: number, instant = false): void => {
    const st = lightStates[index];
    if (!st) return;
    gsap.killTweensOf([st.burst, st.power, st.kick]);
    if (instant) {
      st.burst.value = 0;
      st.power.value = 0;
      st.kick.value = 0;
      st.halo.visible = false;
      return;
    }
    gsap.to(st.burst, { value: 0, duration: 0.8, ease: 'power2.inOut' });
    gsap.to(st.power, { value: 0, duration: 0.45, ease: 'power2.out', onComplete: () => {
      if (st.power.value < 0.01) st.halo.visible = false;
      if (reducedMotion) renderFrame();
    } });
    st.kick.value = 0;
  };

  function restoreAllLights(instant = false): void {
    for (let i = 0; i < lightStates.length; i++) restoreLight(i, instant);
    litBody = null;
    setOpenProjectVisible(null);
  }

  const activateLight = (body: Body): void => {
    const index = lightIndex(body);
    if (index < 0 || index >= MAX_BODIES) return;
    if (litBody && litBody !== body) restoreLight(lightIndex(litBody));
    litBody = body;
    const st = lightStates[index]!;
    st.pos.copy(body.group.position);
    st.halo.position.copy(st.pos);
    st.halo.visible = true;
    gsap.killTweensOf([st.burst, st.power, st.kick]);
    st.kick.value = 14;
    gsap.to(st.kick, { value: 0, duration: 0.35, ease: 'power2.out' });
    gsap.to(st.burst, { value: 1, duration: 0.65, ease: 'power3.out' });
    gsap.to(st.power, { value: 1, duration: 0.5, ease: 'power2.out' });
    setOpenProjectVisible(body);
    if (reducedMotion) renderFrame();
  };

  const dragAnchor = (body: Body): THREE.Vector3 => {
    const st = lightStates[lightIndex(body)];
    return st && st.power.value > 0.2 ? st.pos : body.position;
  };

  const burst = createBurst(pixelRatio, lowPower);
  burst.points.visible = false;
  burst.core.visible = false;
  scene.add(burst.points, burst.core);

  const overviewPosition = new THREE.Vector3(0, 2, 21);
  const overviewTarget = new THREE.Vector3(0, 0.8, -1);

  const focusState = (body: Body) => {
    const narrow = window.innerWidth <= 720;
    const distance = (body.hitRadius * 2.7 + 1.8) * (narrow ? 1.25 : 1);
    return {
      position: body.position.clone().add(new THREE.Vector3(0, narrow ? 2.0 : 0.9, distance)),
      target: body.position.clone(),
      minDistance: 3.8,
      maxDistance: Math.max(distance * 2.2, 18),
    };
  };

  // --- Phase 3: momentum zoom + cinematic flights ---
  let zoomVelocity = 0;
  let pinchDistance: number | null = null;
  let pinchLast = 0;
  const activePointers = new Map<number, { x: number; y: number }>();
  const baseFov = 55;
  const flightState = { fov: baseFov, warp: 0 };

  const clampZoomDistance = (distance: number): number =>
    THREE.MathUtils.clamp(distance, controls.minDistance, controls.maxDistance);

  const applyZoomDelta = (delta: number): void => {
    const offset = camera.position.clone().sub(controls.target);
    const distance = offset.length();
    if (distance <= 0.0001) return;
    const next = clampZoomDistance(distance * (1 + delta));
    offset.setLength(next);
    camera.position.copy(controls.target).add(offset);
    controls.update();
  };

  const updateZoom = (dt: number): void => {
    if (Math.abs(zoomVelocity) < 0.0005) {
      zoomVelocity = 0;
      return;
    }
    if (document.body.dataset.opening === 'gate' || document.body.dataset.opening === 'active') {
      zoomVelocity = 0;
      return;
    }
    if (draggedBody) {
      zoomVelocity = 0;
      return;
    }
    applyZoomDelta(zoomVelocity * dt);
    const damping = Math.exp(-6.5 * dt);
    zoomVelocity *= damping;
    const offset = camera.position.clone().sub(controls.target);
    const d = offset.length();
    if (d <= controls.minDistance + 0.01 || d >= controls.maxDistance - 0.01) {
      zoomVelocity *= 0.35;
    }
  };

  const updateFraming = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (document.body.dataset.universeMode === 'focus') {
      if (width <= 720) {
        camera.setViewOffset(width, height, 0, -height * 0.16, width, height);
      } else {
        camera.setViewOffset(width, height, width * 0.16, 0, width, height);
      }
    } else {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
  };

  let activeFlight: gsap.core.Timeline | null = null;

  const stopFlight = (enableControls = true): void => {
    activeFlight?.kill();
    activeFlight = null;
    flightState.fov = baseFov;
    flightState.warp = 0;
    camera.fov = baseFov;
    camera.updateProjectionMatrix();
    zoomVelocity = 0;
    if (enableControls) controls.enabled = document.body.dataset.opening !== 'gate' && document.body.dataset.opening !== 'active';
  };

  const flyTo = (position: THREE.Vector3, target: THREE.Vector3, dramatic: 'none' | 'in' | 'out'): void => {
    stopFlight(false);
    controls.enabled = false;
    zoomVelocity = 0;

    const startPos = camera.position.clone();
    const startTarget = controls.target.clone();
    const duration = dramatic === 'none' ? 1.0 : 2.1;

    const onUpdate = () => {
      controls.update();
      camera.fov = flightState.fov;
      camera.updateProjectionMatrix();
      renderFrame();
    };

    const timeline = gsap.timeline({
      defaults: { ease: 'power2.inOut' },
      onComplete: () => {
        controls.enabled = true;
        activeFlight = null;
        flightState.warp = 0;
        flightState.fov = baseFov;
        camera.fov = baseFov;
        camera.updateProjectionMatrix();
        renderFrame();
      },
    });

    if (dramatic === 'in') {
      // Brief pull back, then accelerate into cluster, then ease to stop.
      const pullBack = startPos.clone().add(startPos.clone().sub(startTarget).setLength(3.2));
      pullBack.y += 0.6;
      timeline.to(camera.position, { x: pullBack.x, y: pullBack.y, z: pullBack.z, duration: 0.35, ease: 'power2.out', onUpdate }, 0);
      timeline.to(controls.target, { x: startTarget.x, y: startTarget.y, z: startTarget.z, duration: 0.35, ease: 'power2.out', onUpdate }, 0);
      timeline.to(flightState, { fov: 48, duration: 0.35, ease: 'power2.out', onUpdate }, 0);

      timeline.to(camera.position, { x: position.x, y: position.y, z: position.z, duration: 1.35, ease: 'power4.in', onUpdate }, 0.35);
      timeline.to(controls.target, { x: target.x, y: target.y, z: target.z, duration: 1.2, ease: 'power3.inOut', onUpdate }, 0.35);
      timeline.to(flightState, { fov: 72, warp: 1, duration: 0.7, ease: 'power2.in', onUpdate }, 0.45);
      timeline.to(flightState, { fov: baseFov, warp: 0, duration: 0.7, ease: 'power3.out', onUpdate }, 1.25);
    } else if (dramatic === 'out') {
      // Reverse feel: push away from cluster, then settle into overview.
      const pushAway = startPos.clone().add(startPos.clone().sub(startTarget).setLength(2.0));
      timeline.to(flightState, { fov: 66, warp: 0.8, duration: 0.45, ease: 'power2.in', onUpdate }, 0);
      timeline.to(camera.position, { x: pushAway.x, y: pushAway.y, z: pushAway.z, duration: 0.45, ease: 'power2.in', onUpdate }, 0);
      timeline.to(camera.position, { x: position.x, y: position.y, z: position.z, duration: 1.35, ease: 'power3.out', onUpdate }, 0.45);
      timeline.to(controls.target, { x: target.x, y: target.y, z: target.z, duration: 1.2, ease: 'power3.inOut', onUpdate }, 0.35);
      timeline.to(flightState, { fov: baseFov, warp: 0, duration: 0.9, ease: 'power2.out', onUpdate }, 1.0);
    } else {
      timeline.to(camera.position, { x: position.x, y: position.y, z: position.z, duration, ease: 'power3.inOut', onUpdate }, 0);
      timeline.to(controls.target, { x: target.x, y: target.y, z: target.z, duration, ease: 'power3.inOut', onUpdate }, 0);
      timeline.to(flightState, { fov: baseFov, duration: 0.4, onUpdate }, 0);
    }

    activeFlight = timeline;
  };

  // Phase 4: scroll progress reshapes the focused cluster and drifts the camera.
  let storyTargetProgress = 0;
  let storyAppliedProgress = 0;
  let storyBody: Body | null = null;

  let onModeChange: (() => void) | null = null;
  let stateInitialized = false;
  let previousMode: 'explore' | 'focus' | 'quiet' = 'explore';
  const applyMode = (): void => {
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    const match = /^\/projects\/([^/]+)$/.exec(path);
    const body = match ? bodies.find((item) => item.id === match[1]) : undefined;
    const mode: 'explore' | 'focus' | 'quiet' = path === '/' ? 'explore' : body ? 'focus' : 'quiet';
    if (activeOpening || openingPhase !== 'idle') finishOpening(false);
    storyAppliedProgress = 0;
    if (mode !== 'explore') restoreAllLights(true);
    else setOpenProjectVisible(litBody);
    document.body.dataset.universeMode = mode;
    renderer.domElement.style.touchAction = mode === 'focus' ? 'none' : 'pan-y pinch-zoom';
    const resetButton = document.getElementById('reset-view');
    if (resetButton) resetButton.hidden = mode === 'quiet';
    if (mode !== 'explore') {
      if (label) label.hidden = true;
      renderer.domElement.style.cursor = 'grab';
    }

    storyBody = body ?? null;
    storyTargetProgress = 0;
    // Phase 5: each top-level route has its own vantage point so moving between
    // Home, Projects, About and Contact is one continuous ~1s camera flight.
    const waypoints: Record<string, { position: THREE.Vector3; target: THREE.Vector3 }> = {
      '/': { position: overviewPosition.clone(), target: overviewTarget.clone() },
      '/projects': { position: new THREE.Vector3(-7, 3.5, 18), target: new THREE.Vector3(-2, 0, -3) },
      '/about': { position: new THREE.Vector3(9, 4.5, 16), target: new THREE.Vector3(3, 0.5, -4) },
      '/timeline': { position: new THREE.Vector3(5, -2.5, 20), target: new THREE.Vector3(0, 0, -4) },
      '/contact': { position: new THREE.Vector3(-9, 1.5, 15), target: new THREE.Vector3(-3, 0, -5) },
    };
    const waypoint = waypoints[path] ?? waypoints['/']!;
    const state = body
      ? focusState(body)
      : {
          position: waypoint.position.clone(),
          target: waypoint.target.clone(),
          minDistance: 11,
          maxDistance: 46,
        };

    controls.minDistance = state.minDistance;
    controls.maxDistance = state.maxDistance;
    controls.minPolarAngle = body ? 0.08 : 0.25;
    controls.maxPolarAngle = body ? Math.PI - 0.08 : Math.PI - 0.25;
    updateFraming();
    onModeChange?.();

    if (!stateInitialized || reducedMotion) {
      stateInitialized = true;
      stopFlight(true);
      camera.position.copy(state.position);
      controls.target.copy(state.target);
      camera.fov = baseFov;
      camera.updateProjectionMatrix();
      controls.update();
      renderFrame();
      previousMode = mode;
      return;
    }

    const dramatic = mode === 'focus' && previousMode !== 'focus' ? 'in' : mode === 'explore' && previousMode === 'focus' ? 'out' : 'none';
    flyTo(state.position, state.target, dramatic);
    previousMode = mode;
  };

  const OPENING_KEY = 'kriss-universe-opened-v3';
  const skipButton = document.getElementById('skip-opening') as HTMLButtonElement | null;
  const resetButton = document.getElementById('reset-view') as HTMLButtonElement | null;
  const openingGate = document.getElementById('opening-gate') as HTMLElement | null;
  const openingPrompt = document.getElementById('opening-prompt') as HTMLElement | null;
  let hasPlayedOpening = reducedMotion;
  try {
    if (sessionStorage.getItem(OPENING_KEY) === '1') hasPlayedOpening = true;
  } catch {
    // Session storage unavailable: still guard via in-memory flag.
  }
  let activeOpening: gsap.core.Timeline | null = null;
  let openingPhase: 'idle' | 'gate' | 'exploding' = 'idle';
  let exploded = false;

  const setReveal = (value: number): void => {
    const uniforms = revealMaterials.map((material) => material.uniforms.uReveal!);
    gsap.killTweensOf(uniforms);
    for (const uniform of uniforms) uniform.value = value;
  };

  const setGateVisible = (visible: boolean): void => {
    if (openingGate) openingGate.hidden = !visible;
    if (skipButton) skipButton.hidden = !visible;
  };

  const markOpeningSeen = (): void => {
    hasPlayedOpening = true;
    try {
      sessionStorage.setItem(OPENING_KEY, '1');
    } catch {
      // Ignore storage restrictions.
    }
  };

  const cleanupOpeningListeners = (): void => {
    window.removeEventListener('pointerdown', onStartTrigger);
    window.removeEventListener('keydown', onKeyTrigger);
  };

  const finishOpening = (snapToOverview = true): void => {
    if (document.body.dataset.opening === 'done' && openingPhase === 'idle') return;
    activeOpening?.kill();
    activeOpening = null;
    cleanupOpeningListeners();
    openingPhase = 'idle';
    exploded = false;
    burst.material.uniforms.uProgress.value = 1;
    burst.material.uniforms.uCool.value = 1;
    burst.material.uniforms.uCharge.value = 0;
    burst.material.uniforms.uMode.value = 1;
    burst.coreMaterial.uniforms.uFlash.value = 0;
    burst.points.visible = false;
    burst.core.visible = false;
    setReveal(1);
    setGateVisible(false);
    if (openingGate) openingGate.style.opacity = '';
    document.body.dataset.opening = 'done';
    markOpeningSeen();
    if (snapToOverview && !activeFlight) {
      camera.position.copy(overviewPosition);
      controls.target.copy(overviewTarget);
      controls.update();
    }
    controls.enabled = true;
    renderFrame();
  };

  // Phase 1 (v3): immediate first-person Big Bang. Starts on trigger (<0.3s), settles ~3s.
  const explodeOpening = (): void => {
    if (exploded) return;
    exploded = true;
    openingPhase = 'exploding';
    cleanupOpeningListeners();
    markOpeningSeen();
    if (openingGate) openingGate.style.opacity = '0';
    if (openingPrompt) openingPrompt.textContent = '';
    document.body.dataset.opening = 'active';
    burst.points.visible = true;
    burst.core.visible = true;
    burst.material.uniforms.uMode.value = 1;
    burst.material.uniforms.uProgress.value = 0;
    burst.material.uniforms.uCool.value = 0;
    burst.coreMaterial.uniforms.uFlash.value = 0.85;

    const revealUniforms = revealMaterials.map((material) => material.uniforms.uReveal!);
    camera.position.set(0, 0, 0.01);
    controls.target.set(0, 0, -1);
    camera.lookAt(controls.target);

    const flashPeak = { value: 0.85 };
    const timeline = gsap.timeline({
      onComplete: () => {
        if (openingGate) openingGate.style.opacity = '';
        finishOpening();
      },
    });
    // One soft brightness peak only (no rapid flashing).
    timeline.to(flashPeak, {
      value: 1,
      duration: 0.22,
      ease: 'power2.out',
      onUpdate: () => { burst.coreMaterial.uniforms.uFlash.value = flashPeak.value; },
    }, 0);
    timeline.to(flashPeak, {
      value: 0,
      duration: 1.5,
      ease: 'power2.inOut',
      onUpdate: () => { burst.coreMaterial.uniforms.uFlash.value = flashPeak.value; },
    }, 0.22);
    timeline.to(burst.material.uniforms.uProgress, { value: 1, duration: 2.4, ease: 'power2.out' }, 0);
    timeline.to(burst.material.uniforms.uCool, { value: 1, duration: 2.2, ease: 'power1.out' }, 0.08);
    timeline.to(revealUniforms, { value: 1, duration: 1.15, ease: 'power1.out', stagger: 0.01 }, 0.95);
    timeline.to(camera.position, {
      x: overviewPosition.x,
      y: overviewPosition.y,
      z: overviewPosition.z,
      duration: 2.0,
      ease: 'power3.inOut',
      onUpdate: () => camera.lookAt(controls.target),
    }, 0.9);
    timeline.to(controls.target, {
      x: overviewTarget.x,
      y: overviewTarget.y,
      z: overviewTarget.z,
      duration: 1.6,
      ease: 'power2.inOut',
      onUpdate: () => camera.lookAt(controls.target),
    }, 1.2);
    timeline.call(() => {
      document.body.dataset.opening = 'done';
      setGateVisible(false);
      controls.enabled = true;
    }, [], 3.0);
    activeOpening = timeline;
  };

  function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
  }

  function onStartTrigger(event: PointerEvent): void {
    if (openingPhase !== 'gate') return;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('#skip-opening, .site-menu a, .site-menu button')) return;
    event.preventDefault();
    explodeOpening();
  }

  function onKeyTrigger(event: KeyboardEvent): void {
    if (openingPhase !== 'gate') return;
    if (event.code !== 'Enter' && event.code !== 'Space') return;
    if (isEditableTarget(event.target)) return;
    event.preventDefault();
    explodeOpening();
  }

  const startOpeningGate = (): void => {
    markOpeningSeen();
    openingPhase = 'gate';
    exploded = false;
    controls.enabled = false;
    setReveal(0);
    burst.points.visible = true;
    burst.core.visible = true;
    burst.material.uniforms.uMode.value = 1;
    burst.material.uniforms.uProgress.value = 0;
    burst.material.uniforms.uCool.value = 0;
    burst.material.uniforms.uCharge.value = 0;
    burst.coreMaterial.uniforms.uFlash.value = 0.12;
    camera.position.set(0, 0, 0.01);
    camera.lookAt(0, 0, -1);
    controls.target.set(0, 0, -1);
    controls.update();
    if (openingGate) {
      openingGate.style.opacity = '';
      openingGate.style.setProperty('--gate-scale', '1');
      openingGate.style.setProperty('--gate-point-opacity', '0.75');
      openingGate.style.setProperty('--gate-glow-opacity', '0.12');
    }
    setGateVisible(true);
    document.body.dataset.opening = 'gate';

    window.addEventListener('pointerdown', onStartTrigger, { passive: false });
    window.addEventListener('keydown', onKeyTrigger);
  };

  skipButton?.addEventListener('click', (event) => {
    event.preventDefault();
    finishOpening(true);
  });

  const resetBodies = (): void => {
    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i]!;
      const project = projects[i];
      const origin = positionFor(i, project?.bodyType ?? 'nebula');
      body.group.position.copy(origin);
      body.position.copy(origin);
      body.dragVelocity.set(0, 0, 0);
      body.shellOffset.set(0, 0, 0);
      body.shellVelocity.set(0, 0, 0);
      body.shell.position.set(0, 0, 0);
    }
  };

  const resetView = (): void => {
    stopFlight(true);
    restoreAllLights();
    resetBodies();
    controls.enabled = true;
    controls.minDistance = 11;
    controls.maxDistance = 46;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = Math.PI - 0.25;
    camera.position.copy(overviewPosition);
    controls.target.copy(overviewTarget);
    camera.fov = baseFov;
    camera.updateProjectionMatrix();
    controls.update();
    renderFrame();
  };

  resetButton?.addEventListener('click', (event) => {
    event.preventDefault();
    restoreAllLights();
    if (document.body.dataset.universeMode === 'focus') {
      const path = window.location.pathname.replace(/\/+$/, '') || '/';
      const match = /^\/projects\/([^/]+)$/.exec(path);
      const body = match ? bodies.find((item) => item.id === match[1]) : undefined;
      if (body) {
        resetBodies();
        stopFlight(true);
        const state = focusState(body);
        controls.minDistance = state.minDistance;
        controls.maxDistance = state.maxDistance;
        controls.minPolarAngle = 0.08;
        controls.maxPolarAngle = Math.PI - 0.08;
        camera.position.copy(state.position);
        controls.target.copy(state.target);
        camera.fov = baseFov;
        camera.updateProjectionMatrix();
        controls.update();
        renderFrame();
        return;
      }
    }
    resetView();
  });

  const initialPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const playOpening = initialPath === '/' && !hasPlayedOpening;
  if (playOpening) {
    setReveal(0);
  }
  applyMode();
  if (playOpening) {
    startOpeningGate();
  }
  document.addEventListener('astro:page-load', applyMode);

  // Phase 4: full-screen story scroll drives cluster reshaping and gentle camera orbit.
  window.addEventListener('project:scroll', (event) => {
    const progress = (event as CustomEvent<{ progress?: number }>).detail?.progress;
    if (typeof progress !== 'number' || document.body.dataset.universeMode !== 'focus') return;
    storyTargetProgress = THREE.MathUtils.clamp(progress, 0, 1);
    if (field.velUniforms) {
      const reshape = field.velUniforms.uReshape!.value as number[];
      const index = storyBody ? lightIndex(storyBody) : -1;
      for (let i = 0; i < reshape.length; i++) {
        reshape[i] = i === index ? storyTargetProgress : 0;
      }
    }
    if (reducedMotion) renderFrame();
  });

  // Phase 4: marker clicks move camera toward a section angle around the focused body.
  window.addEventListener('project:marker', (event) => {
    const detail = (event as CustomEvent<{ marker?: string }>).detail;
    const marker = detail?.marker;
    if (!marker || document.body.dataset.universeMode !== 'focus') return;
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    const match = /^\/projects\/([^/]+)$/.exec(path);
    const body = match ? bodies.find((item) => item.id === match[1]) : undefined;
    if (!body) return;

    const state = focusState(body);
    const dir = state.position.clone().sub(state.target);
    const baseLen = dir.length();
    const offsets: Record<string, { yaw: number; pitch: number; dist: number; ty: number }> = {
      problem: { yaw: 0.28, pitch: 0.08, dist: 1.0, ty: 0.2 },
      built: { yaw: -0.32, pitch: -0.02, dist: 1.06, ty: 0.0 },
      tech: { yaw: 0.52, pitch: -0.14, dist: 0.92, ty: -0.25 },
      learned: { yaw: -0.62, pitch: 0.16, dist: 0.98, ty: 0.35 },
    };
    const o = offsets[marker] ?? { yaw: 0, pitch: 0, dist: 1, ty: 0 };
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), o.yaw);
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
    const pitch = new THREE.Quaternion().setFromAxisAngle(right, o.pitch);
    dir.applyQuaternion(yaw).applyQuaternion(pitch).setLength(baseLen * o.dist);
    const nextPos = state.target.clone().add(dir);
    nextPos.y += o.pitch * 0.5;
    const nextTarget = body.position.clone();
    nextTarget.y += o.ty * 0.3;

    stopFlight(false);
    controls.enabled = false;
    const onUpdate = () => { controls.update(); renderFrame(); };
    const tl = gsap.timeline({ onComplete: () => { controls.enabled = true; activeFlight = null; } });
    tl.to(camera.position, { x: nextPos.x, y: nextPos.y, z: nextPos.z, duration: 0.9, ease: 'power3.inOut', onUpdate }, 0);
    tl.to(controls.target, { x: nextTarget.x, y: nextTarget.y, z: nextTarget.z, duration: 0.9, ease: 'power3.inOut', onUpdate }, 0);
    activeFlight = tl;
  });

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  const dragIntersection = new THREE.Vector3();
  const dragGrabOffset = new THREE.Vector3();
  const dragTarget = new THREE.Vector3();
  let hoveredBody: Body | null = null;
  let draggedBody: Body | null = null;
  let draggingLight = false;
  let pointerDownBody: Body | null = null;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let pointerDownAt = 0;
  let activePointerId: number | null = null;
  let didDragBody = false;

  const setPointerFromEvent = (event: PointerEvent): void => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  };

  const hitTest = (event: PointerEvent): Body | null => {
    setPointerFromEvent(event);
    raycaster.setFromCamera(pointer, camera);

    let closest: Body | null = null;
    let closestCameraDistance = Infinity;
    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i]!;
      const candidates: { point: THREE.Vector3; radius: number }[] = [{ point: body.position, radius: body.hitRadius }];
      const st = lightStates[i];
      if (st && st.power.value > 0.2) candidates.push({ point: st.pos, radius: 2.0 });
      for (const candidate of candidates) {
        const toTarget = candidate.point.clone().sub(raycaster.ray.origin);
        if (toTarget.dot(raycaster.ray.direction) <= 0) continue;
        if (raycaster.ray.distanceToPoint(candidate.point) <= candidate.radius) {
          const d = camera.position.distanceTo(candidate.point);
          if (d < closestCameraDistance) {
            closest = body;
            closestCameraDistance = d;
          }
        }
      }
    }
    return closest;
  };

  const intersectDragPlane = (event: PointerEvent, out: THREE.Vector3): boolean => {
    setPointerFromEvent(event);
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray.intersectPlane(dragPlane, out) !== null;
  };

  const canInteractWithBodies = (): boolean => {
    const mode = document.body.dataset.universeMode;
    return (mode === 'explore' || mode === 'focus') && document.body.dataset.opening !== 'active' && document.body.dataset.opening !== 'gate';
  };

  const updateLabel = (event: PointerEvent): void => {
    if (!label) return;
    if (!canInteractWithBodies() || draggedBody) {
      label.hidden = true;
      return;
    }
    const closest = hoveredBody;
    if (closest) {
      label.textContent = closest.title;
      label.hidden = false;
      label.style.transform = `translate(${Math.min(event.clientX + 16, window.innerWidth - 180)}px, ${Math.max(event.clientY - 30, 8)}px)`;
    } else {
      label.hidden = true;
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (activePointerId !== null && event.pointerId !== activePointerId) return;

    if (draggedBody) {
      if (intersectDragPlane(event, dragIntersection)) {
        dragTarget.copy(dragIntersection).add(dragGrabOffset);
        dragTarget.clamp(new THREE.Vector3(-18, -10, -18), new THREE.Vector3(18, 10, 10));
        if (draggingLight) {
          const st = lightStates[lightIndex(draggedBody)];
          if (st) {
            draggedBody.dragVelocity.copy(dragTarget).sub(st.pos);
            st.pos.copy(dragTarget);
            st.halo.position.copy(dragTarget);
          }
        } else {
          draggedBody.dragVelocity.copy(dragTarget).sub(draggedBody.group.position);
          draggedBody.group.position.copy(dragTarget);
          draggedBody.position.copy(dragTarget);
        }
      }
      renderer.domElement.style.cursor = 'grabbing';
      if (label) label.hidden = true;
      if (reducedMotion) renderFrame();
      return;
    }

    if (pointerDownBody && !didDragBody) {
      const moved = Math.hypot(event.clientX - pointerDownX, event.clientY - pointerDownY);
      if (moved > 5) {
        didDragBody = true;
        draggedBody = pointerDownBody;
        draggingLight = litBody === draggedBody;
        controls.enabled = false;
        stopFlight(false);
        hoveredBody = draggedBody;
        renderer.domElement.style.cursor = 'grabbing';
        renderer.domElement.setPointerCapture?.(event.pointerId);
        // Drag in a camera-facing plane through the cluster center or light core.
        const anchor = dragAnchor(draggedBody);
        dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).normalize(), anchor);
        if (intersectDragPlane(event, dragIntersection)) {
          dragGrabOffset.copy(draggedBody.position).sub(dragIntersection);
        } else {
          dragGrabOffset.set(0, 0, 0);
        }
        if (label) label.hidden = true;
      }
    }

    if (!draggedBody) {
      hoveredBody = canInteractWithBodies() ? hitTest(event) : null;
      renderer.domElement.style.cursor = hoveredBody ? 'pointer' : 'grab';
      updateLabel(event);
    }
  };
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerleave', () => {
    if (!draggedBody) {
      hoveredBody = null;
      if (label) label.hidden = true;
    }
  });

  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    pointerDownAt = performance.now();
    activePointerId = event.pointerId;
    didDragBody = false;
    draggedBody = null;
    pointerDownBody = canInteractWithBodies() ? hitTest(event) : null;
    if (pointerDownBody) {
      // Prevent OrbitControls from starting a view-rotation when the press is on a cluster.
      event.stopPropagation();
      if (litBody === pointerDownBody) renderer.domElement.style.touchAction = 'none';
      controls.enabled = false;
      renderer.domElement.style.cursor = 'grabbing';
      renderer.domElement.setPointerCapture?.(event.pointerId);
      const anchor = dragAnchor(pointerDownBody);
      dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).normalize(), anchor);
      if (intersectDragPlane(event, dragIntersection)) {
        dragGrabOffset.copy(anchor).sub(dragIntersection);
      } else {
        dragGrabOffset.set(0, 0, 0);
      }
    } else if (canInteractWithBodies()) {
      renderer.domElement.style.cursor = 'grabbing';
    }
  }, { capture: true });

  const endPointerInteraction = (event: PointerEvent): void => {
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    const wasExplore = document.body.dataset.universeMode === 'explore';
    const moved = Math.hypot(event.clientX - pointerDownX, event.clientY - pointerDownY);
    const wasClick = !didDragBody && moved <= 5 && performance.now() - pointerDownAt <= 700;

    if (draggedBody) {
      // Release: keep a bit of velocity for settling; shell catches up via spring.
      draggedBody.dragVelocity.multiplyScalar(0.28);
      draggedBody.shellVelocity.addScaledVector(draggedBody.dragVelocity, -0.35);
    }

    const clickedBody = wasClick ? pointerDownBody : null;
    draggedBody = null;
    draggingLight = false;
    pointerDownBody = null;
    renderer.domElement.style.touchAction = document.body.dataset.universeMode === 'focus' ? 'none' : 'pan-y pinch-zoom';
    activePointerId = null;
    didDragBody = false;
    controls.enabled = document.body.dataset.opening !== 'gate' && document.body.dataset.opening !== 'active' && !activeFlight;
    hoveredBody = canInteractWithBodies() ? hitTest(event) : null;
    renderer.domElement.style.cursor = hoveredBody ? 'pointer' : 'grab';

    if (clickedBody && wasExplore && document.body.dataset.opening !== 'active') {
      if (label) label.hidden = true;
      activateLight(clickedBody);
    } else {
      updateLabel(event);
    }
  };

  renderer.domElement.addEventListener('pointerup', endPointerInteraction);
  renderer.domElement.addEventListener('pointercancel', endPointerInteraction);

  let keyboardBodyIndex = 0;
  window.addEventListener('keydown', (event) => {
    if (document.body.dataset.opening === 'gate' || document.body.dataset.opening === 'active') return;
    if (document.body.dataset.universeMode !== 'explore') return;
    if (isEditableTarget(event.target)) return;
    const target = event.target as HTMLElement | null;
    const onControl = Boolean(target?.closest('button, a'));

    if (event.code === 'Escape' && litBody) {
      event.preventDefault();
      restoreAllLights();
      return;
    }
    if ((event.code === 'ArrowRight' || event.code === 'ArrowLeft') && !onControl) {
      event.preventDefault();
      const dir = event.code === 'ArrowRight' ? 1 : -1;
      keyboardBodyIndex = (keyboardBodyIndex + dir + bodies.length) % bodies.length;
      activateLight(bodies[keyboardBodyIndex]!);
      return;
    }
    if ((event.code === 'Enter' || event.code === 'Space') && litBody && !onControl) {
      event.preventDefault();
      void navigate(`/projects/${litBody.id}/`);
    }
  });

  // Wheel/trackpad zoom: custom momentum zoom (Phase 3).
  // On home, once fully zoomed out, continue scrolling down to the project list.
  container.addEventListener(
    'wheel',
    (event) => {
      if (draggedBody) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (document.body.dataset.opening === 'gate' || document.body.dataset.opening === 'active') return;
      const mode = document.body.dataset.universeMode;
      if (mode !== 'explore') return;

      const distance = camera.position.distanceTo(controls.target);
      const scrollingDownPastMax = mode === 'explore' && event.deltaY > 0 && distance >= controls.maxDistance - 0.08;
      if (scrollingDownPastMax) {
        // Let the page scroll; don't zoom further.
        event.stopPropagation();
        return;
      }

      // Use the wheel for zoom and stop page/canvas default behavior.
      event.preventDefault();
      event.stopPropagation();
      if (activeFlight) stopFlight(true);
      const delta = THREE.MathUtils.clamp(event.deltaY * 0.0012, -0.18, 0.18);
      zoomVelocity += delta;
      zoomVelocity = THREE.MathUtils.clamp(zoomVelocity, -1.4, 1.4);
      applyZoomDelta(delta * 0.35);
      if (reducedMotion) renderFrame();
    },
    { capture: true, passive: false },
  );

  // Pinch zoom (touch).
  renderer.domElement.addEventListener('pointerdown', (event) => {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      pinchDistance = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      pinchLast = pinchDistance;
      if (activeFlight) stopFlight(true);
      controls.enabled = false;
    }
  }, { capture: true });

  renderer.domElement.addEventListener('pointermove', (event) => {
    if (!activePointers.has(event.pointerId)) return;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activePointers.size === 2 && pinchDistance !== null) {
      const pts = Array.from(activePointers.values());
      const next = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      const deltaPx = pinchLast - next;
      pinchLast = next;
      const delta = THREE.MathUtils.clamp(deltaPx * 0.004, -0.12, 0.12);
      zoomVelocity += delta;
      zoomVelocity = THREE.MathUtils.clamp(zoomVelocity, -1.2, 1.2);
      applyZoomDelta(delta * 0.5);
      if (reducedMotion) renderFrame();
    }
  }, { capture: true });

  const endPinchPointer = (event: PointerEvent): void => {
    activePointers.delete(event.pointerId);
    if (activePointers.size < 2) {
      pinchDistance = null;
      if (!draggedBody && document.body.dataset.opening !== 'gate' && document.body.dataset.opening !== 'active' && !activeFlight) {
        controls.enabled = true;
      }
    }
  };
  renderer.domElement.addEventListener('pointerup', endPinchPointer, { capture: true });
  renderer.domElement.addEventListener('pointercancel', endPinchPointer, { capture: true });

  const onResize = (): void => {
    const nextPixelRatio = targetPixelRatio();
    camera.aspect = window.innerWidth / window.innerHeight;
    updateFraming();
    renderer.setPixelRatio(nextPixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setPixelRatio(nextPixelRatio);
    composer.setSize(window.innerWidth, window.innerHeight);
    bloomPass.setSize(window.innerWidth, window.innerHeight);
    scene.traverse((obj) => {
      const material = (obj as THREE.Points | THREE.Mesh).material;
      if (material instanceof THREE.ShaderMaterial && material.uniforms.uPixelRatio) {
        material.uniforms.uPixelRatio.value = nextPixelRatio;
      }
    });
    burst.material.uniforms.uPixelRatio.value = nextPixelRatio;
    burst.coreMaterial.uniforms.uPixelRatio.value = nextPixelRatio;
  };
  window.addEventListener('resize', onResize);

  let raf = 0;
  let last = performance.now();
  let elapsed = 0;
  const updateBodies = (dt: number): void => {
    for (const body of bodies) {
      if (draggedBody === body) {
        // While dragging, shell lags behind the core position.
        const lagTarget = body.dragVelocity.clone().multiplyScalar(-0.45);
        lagTarget.clampLength(0, 1.2);
        body.shellOffset.lerp(lagTarget, 1 - Math.exp(-10 * dt));
        body.shellVelocity.set(0, 0, 0);
      } else {
        // Release: spring shell back toward core, then settle.
        const spring = 16;
        const damping = 7;
        body.shellVelocity.addScaledVector(body.shellOffset, -spring * dt);
        body.shellVelocity.multiplyScalar(Math.exp(-damping * dt));
        body.shellOffset.addScaledVector(body.shellVelocity, dt);
        if (body.shellOffset.lengthSq() < 0.00002 && body.shellVelocity.lengthSq() < 0.00002) {
          body.shellOffset.set(0, 0, 0);
          body.shellVelocity.set(0, 0, 0);
        }

        body.dragVelocity.multiplyScalar(Math.exp(-8 * dt));
      }

      body.shell.position.copy(body.shellOffset);

      // During cinematic flight, gently part clusters away from the camera-target axis.
      if (flightState.warp > 0.001) {
        const toBody = body.position.clone().sub(camera.position);
        const viewDir = controls.target.clone().sub(camera.position).normalize();
        const along = viewDir.clone().multiplyScalar(toBody.dot(viewDir));
        const radial = toBody.sub(along);
        const radialDist = radial.length();
        if (radialDist > 0.001) {
          const push = (1 / (0.8 + radialDist * 0.25)) * 0.55 * flightState.warp;
          body.partOffset.lerp(radial.normalize().multiplyScalar(push), 1 - Math.exp(-4 * dt));
        }
      } else {
        body.partOffset.lerp(new THREE.Vector3(0, 0, 0), 1 - Math.exp(-3 * dt));
      }
      body.core.position.copy(body.partOffset);
      // shell already has lag offset; add parting on top
      body.shell.position.copy(body.shellOffset).add(body.partOffset);
    }
  };

  // Push per-body transforms to the GPU simulation, then advance the FBO textures.
  const camDir = new THREE.Vector3();
  const updateGpuParticles = (dt: number): void => {
    if (!field.velUniforms) return;
    const velU = field.velUniforms;
    const uBurst = velU.uBurst!.value as number[];
    const uKick = velU.uBurstKick!.value as number[];
    const uLightVel = velU.uLightPos!.value as THREE.Vector3[];
    const uLightRender = field.material.uniforms.uLightPos!.value as THREE.Vector3[];
    const uLightPower = field.material.uniforms.uLightPower!.value as number[];
    for (let i = 0; i < lightStates.length && i < MAX_BODIES; i++) {
      const st = lightStates[i]!;
      uBurst[i] = st.burst.value;
      uKick[i] = st.kick.value;
      uLightVel[i]!.copy(st.pos);
      uLightRender[i]!.copy(st.pos);
      uLightPower[i] = st.power.value;
      st.halo.position.copy(st.pos);
    }
    if (!field.gpuCompute || !field.posUniforms || reducedMotion) return;
    const posU = field.posUniforms;
    velU.uTime!.value = elapsed;
    velU.uDelta!.value = dt;
    posU.uDelta!.value = dt;
    velU.uWarp!.value = flightState.warp;
    camera.getWorldDirection(camDir);
    (velU.uCamDir!.value as THREE.Vector3).copy(camDir);

    const centerCore = velU.uCenterCore!.value as THREE.Vector3[];
    const centerShell = velU.uCenterShell!.value as THREE.Vector3[];
    const dragVel = velU.uDragVel!.value as THREE.Vector3[];
    for (let i = 0; i < bodies.length && i < MAX_BODIES; i++) {
      const body = bodies[i]!;
      centerCore[i]!.copy(body.group.position).add(body.core.position);
      centerShell[i]!.copy(body.group.position).add(body.shell.position);
      dragVel[i]!.copy(body.dragVelocity);
    }
    field.gpuCompute.compute();
    if (field.posVar) {
      field.material.uniforms.texturePosition!.value = field.gpuCompute.getCurrentRenderTarget(field.posVar).texture;
    }
  };

  // Adaptive particle budget: ease down when frame rate drops, recover when steady.
  const qualitySteps = [1, 0.8, 0.65, 0.5, 0.38];
  let qualityLevel = 0;
  let qualityCooldown = 2.5;
  let qualityElapsed = 0;
  let qualityFrames = 0;
  const updateAdaptiveQuality = (dt: number): void => {
    if (reducedMotion || qualityLevel >= qualitySteps.length - 1 && qualityCooldown > 0) return;
    qualityCooldown -= dt;
    qualityElapsed += dt;
    qualityFrames += 1;
    if (qualityElapsed < 1.5) return;
    const fps = qualityFrames / qualityElapsed;
    qualityElapsed = 0;
    qualityFrames = 0;
    if (qualityCooldown > 0) return;
    let changed = false;
    if (fps < 45 && qualityLevel < qualitySteps.length - 1) {
      qualityLevel += 1;
      qualityCooldown = 3.0;
      changed = true;
    } else if (fps > 56 && qualityLevel > 0) {
      qualityLevel -= 1;
      qualityCooldown = 5.0;
      changed = true;
    }
    if (changed) {
      const fraction = qualitySteps[qualityLevel]!;
      field.setDrawFraction(fraction, 1 + (1 - fraction) * 0.28);
      bloomPass.strength = bloomBaseStrength * (1 + (1 - fraction) * 0.15);
      document.body.dataset.particleCount = String(Math.floor(field.total * fraction));
    }
  };

  const animate = (now: number): void => {
    raf = requestAnimationFrame(animate);
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    elapsed += dt;
    for (const material of animatedMaterials) {
      material.uniforms.uTime.value = elapsed;
    }
    updateZoom(dt);
    updateBodies(dt);
    if (openingPhase !== 'gate' && openingPhase !== 'exploding') {
      if (
        document.body.dataset.universeMode === 'focus' &&
        !activeFlight &&
        storyBody &&
        Math.abs(storyTargetProgress - storyAppliedProgress) > 0.0005
      ) {
        const delta = storyTargetProgress - storyAppliedProgress;
        storyAppliedProgress = storyTargetProgress;
        const offset = camera.position.clone().sub(controls.target);
        const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), delta * 0.95);
        offset.applyQuaternion(yaw);
        const radius = offset.length();
        offset.setLength(THREE.MathUtils.clamp(radius * (1 - delta * 0.06), controls.minDistance, controls.maxDistance));
        camera.position.copy(controls.target).add(offset);
      }
      if (!activeFlight) controls.update();
    } else {
      // No OrbitControls while in the intro gate.
    }
    updateGpuParticles(dt);
    updateAdaptiveQuality(dt);
    renderFrame();
  };

  if (reducedMotion) {
    controls.addEventListener('change', renderFrame);
  }

  onModeChange = () => {
    const opening = document.body.dataset.opening === 'gate' || document.body.dataset.opening === 'active';
    const active =
      (!reducedMotion && !document.hidden && document.body.dataset.universeMode !== 'quiet') || opening;
    if (active && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(animate);
    } else if (!active && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      if (!document.hidden) renderFrame();
    }
  };
  onModeChange();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      activeOpening?.pause();
    } else {
      activeOpening?.resume();
    }
    onModeChange?.();
  });
}

init();
