"use client";

import React, { useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

const NO_RAYCAST: THREE.Object3D["raycast"] = () => {};

/**
 * Deterministic PRNG so the deep-space starfield stays identical across renders.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface OrbitalRingSpec {
  radius: number;
  eccentricity: number;
  inclinationDeg: number;
  nodeDeg: number;
  argPeriapsisDeg: number;
  color: string;
  coreOpacity: number;
  haloOpacity: number;
  tubeRadius: number;
  phaseSpeed: number;
}

const ORBITAL_RING_SPECS: OrbitalRingSpec[] = [
  {
    radius: 7.55,
    eccentricity: 0.014,
    inclinationDeg: 64,
    nodeDeg: 28,
    argPeriapsisDeg: 18,
    color: "#bae6fd",
    coreOpacity: 0.14,
    haloOpacity: 0.085,
    tubeRadius: 0.028,
    phaseSpeed: 0.13,
  },
  {
    radius: 8.15,
    eccentricity: 0.022,
    inclinationDeg: 44,
    nodeDeg: -125,
    argPeriapsisDeg: 35,
    color: "#7dd3fc",
    coreOpacity: 0.16,
    haloOpacity: 0.095,
    tubeRadius: 0.03,
    phaseSpeed: 0.1,
  },
  {
    radius: 9.25,
    eccentricity: 0.018,
    inclinationDeg: 22,
    nodeDeg: 14,
    argPeriapsisDeg: -22,
    color: "#93c5fd",
    coreOpacity: 0.22,
    haloOpacity: 0.12,
    tubeRadius: 0.035,
    phaseSpeed: -0.09,
  },
  {
    radius: 10.35,
    eccentricity: 0.028,
    inclinationDeg: 32,
    nodeDeg: 142,
    argPeriapsisDeg: 55,
    color: "#a5b4fc",
    coreOpacity: 0.18,
    haloOpacity: 0.1,
    tubeRadius: 0.036,
    phaseSpeed: 0.08,
  },
  {
    radius: 11.4,
    eccentricity: 0.024,
    inclinationDeg: 15,
    nodeDeg: -52,
    argPeriapsisDeg: 12,
    color: "#67e8f9",
    coreOpacity: 0.15,
    haloOpacity: 0.085,
    tubeRadius: 0.038,
    phaseSpeed: -0.07,
  },
  {
    radius: 12.45,
    eccentricity: 0.032,
    inclinationDeg: 24,
    nodeDeg: 64,
    argPeriapsisDeg: -40,
    color: "#93c5fd",
    coreOpacity: 0.13,
    haloOpacity: 0.075,
    tubeRadius: 0.04,
    phaseSpeed: 0.06,
  },
  {
    radius: 13.55,
    eccentricity: 0.02,
    inclinationDeg: 11,
    nodeDeg: -16,
    argPeriapsisDeg: 75,
    color: "#cbd5e1",
    coreOpacity: 0.11,
    haloOpacity: 0.06,
    tubeRadius: 0.042,
    phaseSpeed: -0.05,
  },
];

function computeOrbitalOrientation(
  inclinationDeg: number,
  nodeDeg: number,
  argPeriapsisDeg: number
): THREE.Quaternion {
  const qNode = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    THREE.MathUtils.degToRad(nodeDeg)
  );
  const qInc = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    THREE.MathUtils.degToRad(inclinationDeg)
  );
  const qArg = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    THREE.MathUtils.degToRad(argPeriapsisDeg)
  );
  return qNode.multiply(qInc).multiply(qArg);
}

/**
 * Build merged vertex buffers for all inclined orbital rings:
 * 1) Crisp centerline segments for sub-pixel sharpness at any distance.
 * 2) Thin feathered glow tubes visible smoothly from every angle including edge-on.
 */
function buildInclinedOrbitBuffers(specs: OrbitalRingSpec[]) {
  const lineSegmentsPerRing = 256;
  const lineVertexCount = specs.length * lineSegmentsPerRing * 2;
  const linePos = new Float32Array(lineVertexCount * 3);
  const lineColor = new Float32Array(lineVertexCount * 3);
  const lineAlpha = new Float32Array(lineVertexCount);
  const linePhase = new Float32Array(lineVertexCount);
  const lineSpeed = new Float32Array(lineVertexCount);

  const tubeTubularSegs = 192;
  const tubeRadialSegs = 6;
  const vertsPerRing = (tubeTubularSegs + 1) * (tubeRadialSegs + 1);
  const indicesPerRing = tubeTubularSegs * tubeRadialSegs * 6;

  const tubePos = new Float32Array(specs.length * vertsPerRing * 3);
  const tubeNorm = new Float32Array(specs.length * vertsPerRing * 3);
  const tubeColor = new Float32Array(specs.length * vertsPerRing * 3);
  const tubeAlpha = new Float32Array(specs.length * vertsPerRing);
  const tubePhase = new Float32Array(specs.length * vertsPerRing);
  const tubeSpeed = new Float32Array(specs.length * vertsPerRing);
  const tubeIndices = new Uint32Array(specs.length * indicesPerRing);

  const col = new THREE.Color();
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const normalVec = new THREE.Vector3();
  const vertPos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  let lineCursor = 0;
  let tubeVertCursor = 0;
  let tubeIndexCursor = 0;

  for (const spec of specs) {
    col.set(spec.color);
    const quat = computeOrbitalOrientation(
      spec.inclinationDeg,
      spec.nodeDeg,
      spec.argPeriapsisDeg
    );

    const a = spec.radius;
    const b = spec.radius * Math.sqrt(1 - spec.eccentricity * spec.eccentricity);
    const focalOffset = spec.radius * spec.eccentricity;

    const evalPoint = (theta: number, out: THREE.Vector3) => {
      out
        .set(
          Math.cos(theta) * a - focalOffset,
          0,
          Math.sin(theta) * b
        )
        .applyQuaternion(quat);
    };

    // 1. Line segments
    for (let i = 0; i < lineSegmentsPerRing; i++) {
      const th0 = (i / lineSegmentsPerRing) * Math.PI * 2;
      const th1 = ((i + 1) / lineSegmentsPerRing) * Math.PI * 2;
      evalPoint(th0, p0);
      evalPoint(th1, p1);

      linePos[lineCursor * 3] = p0.x;
      linePos[lineCursor * 3 + 1] = p0.y;
      linePos[lineCursor * 3 + 2] = p0.z;
      lineColor[lineCursor * 3] = col.r;
      lineColor[lineCursor * 3 + 1] = col.g;
      lineColor[lineCursor * 3 + 2] = col.b;
      lineAlpha[lineCursor] = spec.coreOpacity;
      linePhase[lineCursor] = th0;
      lineSpeed[lineCursor] = spec.phaseSpeed;
      lineCursor += 1;

      linePos[lineCursor * 3] = p1.x;
      linePos[lineCursor * 3 + 1] = p1.y;
      linePos[lineCursor * 3 + 2] = p1.z;
      lineColor[lineCursor * 3] = col.r;
      lineColor[lineCursor * 3 + 1] = col.g;
      lineColor[lineCursor * 3 + 2] = col.b;
      lineAlpha[lineCursor] = spec.coreOpacity;
      linePhase[lineCursor] = th1;
      lineSpeed[lineCursor] = spec.phaseSpeed;
      lineCursor += 1;
    }

    // 2. Feathered glow tube
    const ringStartVert = tubeVertCursor;
    const planeNormal = up.clone().applyQuaternion(quat).normalize();

    for (let i = 0; i <= tubeTubularSegs; i++) {
      const th = (i / tubeTubularSegs) * Math.PI * 2;
      evalPoint(th, p0);
      evalPoint(th + 0.005, p1);
      tangent.subVectors(p1, p0).normalize();
      radial.crossVectors(tangent, planeNormal).normalize();
      binormal.crossVectors(radial, tangent).normalize();

      for (let j = 0; j <= tubeRadialSegs; j++) {
        const phi = (j / tubeRadialSegs) * Math.PI * 2;
        const cosPhi = Math.cos(phi);
        const sinPhi = Math.sin(phi);

        normalVec
          .set(0, 0, 0)
          .addScaledVector(radial, cosPhi)
          .addScaledVector(binormal, sinPhi)
          .normalize();
        vertPos.copy(p0).addScaledVector(normalVec, spec.tubeRadius);

        tubePos[tubeVertCursor * 3] = vertPos.x;
        tubePos[tubeVertCursor * 3 + 1] = vertPos.y;
        tubePos[tubeVertCursor * 3 + 2] = vertPos.z;
        tubeNorm[tubeVertCursor * 3] = normalVec.x;
        tubeNorm[tubeVertCursor * 3 + 1] = normalVec.y;
        tubeNorm[tubeVertCursor * 3 + 2] = normalVec.z;
        tubeColor[tubeVertCursor * 3] = col.r;
        tubeColor[tubeVertCursor * 3 + 1] = col.g;
        tubeColor[tubeVertCursor * 3 + 2] = col.b;
        tubeAlpha[tubeVertCursor] = spec.haloOpacity;
        tubePhase[tubeVertCursor] = th;
        tubeSpeed[tubeVertCursor] = spec.phaseSpeed;
        tubeVertCursor += 1;
      }
    }

    for (let i = 0; i < tubeTubularSegs; i++) {
      for (let j = 0; j < tubeRadialSegs; j++) {
        const aIdx = ringStartVert + i * (tubeRadialSegs + 1) + j;
        const bIdx = ringStartVert + (i + 1) * (tubeRadialSegs + 1) + j;
        const cIdx = ringStartVert + (i + 1) * (tubeRadialSegs + 1) + (j + 1);
        const dIdx = ringStartVert + i * (tubeRadialSegs + 1) + (j + 1);

        tubeIndices[tubeIndexCursor++] = aIdx;
        tubeIndices[tubeIndexCursor++] = bIdx;
        tubeIndices[tubeIndexCursor++] = dIdx;
        tubeIndices[tubeIndexCursor++] = bIdx;
        tubeIndices[tubeIndexCursor++] = cIdx;
        tubeIndices[tubeIndexCursor++] = dIdx;
      }
    }
  }

  return {
    linePos,
    lineColor,
    lineAlpha,
    linePhase,
    lineSpeed,
    tubePos,
    tubeNorm,
    tubeColor,
    tubeAlpha,
    tubePhase,
    tubeSpeed,
    tubeIndices,
  };
}

/* ══════════════════════════════════════════════════════════════════
   1. DEEP BLACK & DARK-BLUE COSMOS DOME WITH SUBTLE DISTANT DETAILS
══════════════════════════════════════════════════════════════════ */
function DeepSpaceCosmos() {
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    if (matRef.current) {
      matRef.current.uniforms.uTime.value = clock.getElapsedTime();
    }
  });

  return (
    <mesh renderOrder={-20} raycast={NO_RAYCAST}>
      <sphereGeometry args={[340, 48, 32]} />
      <shaderMaterial
        ref={matRef}
        side={THREE.BackSide}
        transparent
        depthWrite={false}
        uniforms={uniforms}
        vertexShader={/* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `}
        fragmentShader={/* glsl */ `
          uniform float uTime;
          varying vec3 vDir;

          float hash3(vec3 p) {
            p = fract(p * vec3(443.8975, 397.2973, 491.1871));
            p += dot(p, p.yxz + 19.19);
            return fract((p.x + p.y) * p.z);
          }

          float noise3(vec3 p) {
            vec3 i = floor(p);
            vec3 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);

            float n000 = hash3(i + vec3(0.0, 0.0, 0.0));
            float n100 = hash3(i + vec3(1.0, 0.0, 0.0));
            float n010 = hash3(i + vec3(0.0, 1.0, 0.0));
            float n110 = hash3(i + vec3(1.0, 1.0, 0.0));
            float n001 = hash3(i + vec3(0.0, 0.0, 1.0));
            float n101 = hash3(i + vec3(1.0, 0.0, 1.0));
            float n011 = hash3(i + vec3(0.0, 1.0, 1.0));
            float n111 = hash3(i + vec3(1.0, 1.0, 1.0));

            float nx00 = mix(n000, n100, f.x);
            float nx10 = mix(n010, n110, f.x);
            float nx01 = mix(n001, n101, f.x);
            float nx11 = mix(n011, n111, f.x);

            float nxy0 = mix(nx00, nx10, f.y);
            float nxy1 = mix(nx01, nx11, f.y);

            return mix(nxy0, nxy1, f.z);
          }

          float fbm(vec3 p) {
            float v = 0.0;
            float amp = 0.5;
            for (int i = 0; i < 4; i++) {
              v += amp * noise3(p);
              p = p * 2.05 + vec3(13.1, -7.4, 5.2);
              amp *= 0.5;
            }
            return v;
          }

          void main() {
            vec3 dir = normalize(vDir);

            // Subtle inclined galactic dust plane + faint distant nebula pockets
            float band = exp(-pow(dot(dir, normalize(vec3(0.42, 0.64, -0.64))) * 2.35, 2.0));
            float nLarge = fbm(dir * 2.5 + vec3(1.4, -0.8, 2.1 + uTime * 0.002));
            float nFine = fbm(dir * 6.2 - vec3(2.3, 1.1, -1.7));

            float nebulaMask = smoothstep(0.44, 0.86, nLarge * 0.68 + nFine * 0.32);
            float dustBand = band * smoothstep(0.36, 0.78, nLarge * 0.6 + nFine * 0.4);

            vec3 deepBlack = vec3(0.002, 0.005, 0.015);
            vec3 darkNavy = vec3(0.018, 0.048, 0.125);
            vec3 cosmicSlate = vec3(0.055, 0.110, 0.255);
            vec3 distantHaze = vec3(0.105, 0.190, 0.375);

            vec3 col = deepBlack;
            col = mix(col, darkNavy, clamp(nebulaMask * 0.55 + band * 0.18, 0.0, 1.0));
            col += cosmicSlate * dustBand * 0.45;
            col += distantHaze * smoothstep(0.62, 0.94, nLarge * nFine * 1.45) * 0.24;

            // Seamless outer border handled by canvas mask; keep deep interior space rich
            float alpha = clamp(0.42 + nebulaMask * 0.26 + dustBand * 0.20, 0.0, 0.78);
            gl_FragColor = vec4(col, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `}
      />
    </mesh>
  );
}

/* ══════════════════════════════════════════════════════════════════
   2. MULTI-BRIGHTNESS DEEP 3D STARFIELD
══════════════════════════════════════════════════════════════════ */
function DeepSpaceStarfield({ count = 5400 }: { count?: number }) {
  const { gl } = useThree();
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(gl.getPixelRatio(), 2) },
    }),
    [gl]
  );

  const { positions, colors, sizes, brightnesses, phases } = useMemo(() => {
    const rand = mulberry32(42197);
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const bright = new Float32Array(count);
    const phase = new Float32Array(count);

    const tmpColor = new THREE.Color();
    const galacticNormal = new THREE.Vector3(0.42, 0.64, -0.64).normalize();
    const dir = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      // Gently bias ~35% of stars toward the faint galactic dust band for realism
      let theta = rand() * Math.PI * 2;
      let cosPhi = rand() * 2 - 1;
      if (i % 3 === 0) {
        cosPhi = THREE.MathUtils.clamp((rand() - 0.5) * 0.65, -1, 1);
      }
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      dir.set(sinPhi * Math.cos(theta), cosPhi, sinPhi * Math.sin(theta));

      if (i % 3 === 0) {
        const q = new THREE.Quaternion().setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          galacticNormal
        );
        dir.applyQuaternion(q);
      }

      // Three parallax depth bands well outside OrbitControls maxDistance (45)
      const tier = rand();
      const radius =
        tier < 0.52
          ? 185 + rand() * 115
          : tier < 0.86
            ? 105 + rand() * 80
            : 58 + rand() * 47;

      pos[i * 3] = dir.x * radius;
      pos[i * 3 + 1] = dir.y * radius;
      pos[i * 3 + 2] = dir.z * radius;

      // Astronomical brightness power-law: many faint pinpoints, few landmark stars
      const bRand = rand();
      const bVal =
        bRand < 0.72
          ? 0.14 + rand() * 0.28
          : bRand < 0.94
            ? 0.42 + rand() * 0.34
            : 0.78 + rand() * 0.22;
      bright[i] = bVal;

      size[i] =
        bRand < 0.72
          ? 1.15 + rand() * 1.15
          : bRand < 0.94
            ? 2.1 + rand() * 1.4
            : 3.4 + rand() * 2.1;

      // Realistic stellar spectral temperatures (cool white, ice-blue, subtle warm)
      const tint = rand();
      if (tint < 0.48) {
        tmpColor.set("#f8fafc");
      } else if (tint < 0.76) {
        tmpColor.set("#cfe7ff");
      } else if (tint < 0.91) {
        tmpColor.set("#93c5fd");
      } else if (tint < 0.97) {
        tmpColor.set("#e0f2fe");
      } else {
        tmpColor.set("#fde68a");
      }

      col[i * 3] = tmpColor.r;
      col[i * 3 + 1] = tmpColor.g;
      col[i * 3 + 2] = tmpColor.b;
      phase[i] = rand() * Math.PI * 2;
    }

    return {
      positions: pos,
      colors: col,
      sizes: size,
      brightnesses: bright,
      phases: phase,
    };
  }, [count]);

  useFrame(({ clock }) => {
    if (matRef.current) {
      matRef.current.uniforms.uTime.value = clock.getElapsedTime();
    }
  });

  return (
    <points frustumCulled={false} renderOrder={-10} raycast={NO_RAYCAST}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aColor" args={[colors, 3]} />
        <bufferAttribute attach="attributes-aSize" args={[sizes, 1]} />
        <bufferAttribute attach="attributes-aBrightness" args={[brightnesses, 1]} />
        <bufferAttribute attach="attributes-aPhase" args={[phases, 1]} />
      </bufferGeometry>
      <shaderMaterial
        ref={matRef}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        uniforms={uniforms}
        vertexShader={/* glsl */ `
          uniform float uTime;
          uniform float uPixelRatio;
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aBrightness;
          attribute float aPhase;

          varying vec3 vColor;
          varying float vAlpha;
          varying float vIsBright;

          void main() {
            vColor = aColor;
            float twinkle = 0.88 + 0.12 * sin(uTime * (0.45 + fract(aPhase) * 0.65) + aPhase);
            vAlpha = aBrightness * twinkle;
            vIsBright = smoothstep(0.76, 0.96, aBrightness);

            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            float distScale = 140.0 / max(-mvPosition.z, 20.0);
            gl_PointSize = clamp(aSize * uPixelRatio * distScale, 1.05, 11.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `}
        fragmentShader={/* glsl */ `
          varying vec3 vColor;
          varying float vAlpha;
          varying float vIsBright;

          void main() {
            vec2 uv = gl_PointCoord - 0.5;
            float d = length(uv);
            if (d > 0.5) discard;

            float core = exp(-d * d * 28.0);
            float halo = exp(-d * d * 6.5) * 0.24;
            float crossSpike =
              vIsBright *
              0.16 *
              (exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 7.5) +
               exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 7.5));

            float intensity = clamp(core + halo + crossSpike, 0.0, 1.0) * vAlpha;
            gl_FragColor = vec4(vColor, intensity);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `}
      />
    </points>
  );
}

/* ══════════════════════════════════════════════════════════════════
   3. REFERENCE-INSPIRED MULTI-RING ASTRONOMICAL BAND
══════════════════════════════════════════════════════════════════ */
function FineAstronomicalRingBand({
  focusScaleRef,
}: {
  focusScaleRef: React.MutableRefObject<number>;
}) {
  const innerR = 7.65;
  const outerR = 8.6;
  const matRef = useRef<THREE.ShaderMaterial>(null);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uInnerR: { value: innerR },
      uOuterR: { value: outerR },
      uFocusFade: { value: 1.0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    if (matRef.current) {
      matRef.current.uniforms.uTime.value = clock.getElapsedTime();
      matRef.current.uniforms.uFocusFade.value = focusScaleRef.current;
    }
  });

  return (
    <group rotation={[0.04, -0.14, 0.76]}>
      <group rotation={[-1.34, 0, 0]}>
        <mesh renderOrder={1} raycast={NO_RAYCAST}>
          <ringGeometry args={[innerR, outerR, 256, 1]} />
          <shaderMaterial
            ref={matRef}
            side={THREE.DoubleSide}
            transparent
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            uniforms={uniforms}
            vertexShader={/* glsl */ `
              varying vec3 vLocalPos;
              varying vec3 vWorldPos;
              void main() {
                vLocalPos = position;
                vec4 worldPos = modelMatrix * vec4(position, 1.0);
                vWorldPos = worldPos.xyz;
                gl_Position = projectionMatrix * viewMatrix * worldPos;
              }
            `}
            fragmentShader={/* glsl */ `
              uniform float uTime;
              uniform float uInnerR;
              uniform float uOuterR;
              uniform float uFocusFade;

              varying vec3 vLocalPos;
              varying vec3 vWorldPos;

              float filament(float rNorm, float center, float width, float fw) {
                float w = max(width, fw * 1.2);
                float d = (rNorm - center) / w;
                return exp(-d * d) * (width / w);
              }

              void main() {
                float r = length(vLocalPos.xy);
                float rNorm = clamp((r - uInnerR) / (uOuterR - uInnerR), 0.0, 1.0);
                float fw = fwidth(rNorm);

                // Smooth outer & inner veil boundary fade
                float edgeMask = smoothstep(0.0, 0.08, rNorm) * (1.0 - smoothstep(0.91, 1.0, rNorm));

                // Delicate nested concentric ring filaments inspired by the reference image
                float lines = 0.0;
                lines += filament(rNorm, 0.08, 0.016, fw) * 0.55;
                lines += filament(rNorm, 0.18, 0.013, fw) * 0.72;
                lines += filament(rNorm, 0.30, 0.017, fw) * 0.42;
                lines += filament(rNorm, 0.44, 0.012, fw) * 0.85;
                lines += filament(rNorm, 0.56, 0.015, fw) * 0.58;
                lines += filament(rNorm, 0.72, 0.013, fw) * 0.88;
                lines += filament(rNorm, 0.88, 0.014, fw) * 0.94;

                // Subtle translucent ring veil between filaments
                float veil =
                  0.038 *
                  (smoothstep(0.06, 0.36, rNorm) * (1.0 - smoothstep(0.45, 0.94, rNorm)) * 0.85 +
                   smoothstep(0.55, 0.84, rNorm) * (1.0 - smoothstep(0.88, 0.99, rNorm)) * 0.75);

                // Directional sun/camera perspective shading so front & lit arcs gleam naturally
                vec3 sunDir = normalize(vec3(18.0, 10.0, 16.0));
                vec3 radialDir = normalize(vWorldPos);
                float litSide = 0.50 + 0.50 * dot(radialDir, sunDir);

                float camDist = length(cameraPosition - vWorldPos);
                float nearCamFade = smoothstep(0.8, 2.8, camDist);
                float nearBoost = 0.62 + 0.38 * smoothstep(-8.0, 8.0, dot(vWorldPos, normalize(cameraPosition)));
                float angle = atan(vLocalPos.y, vLocalPos.x);
                float shimmer = 0.90 + 0.10 * sin(angle * 2.0 - uTime * 0.16);

                vec3 innerIce = vec3(0.48, 0.78, 0.99);
                vec3 outerBlue = vec3(0.30, 0.52, 0.93);
                vec3 ringColor = mix(innerIce, outerBlue, rNorm);

                float alpha = (lines * 0.25 + veil) * edgeMask * litSide * nearBoost * shimmer * nearCamFade * uFocusFade;
                if (alpha < 0.002) discard;

                gl_FragColor = vec4(ringColor, alpha);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
              }
            `}
          />
        </mesh>
      </group>
    </group>
  );
}

/* ══════════════════════════════════════════════════════════════════
   4. VARIED-INCLINATION 3D ORBITAL RINGS (CRISP CORE + SOFT HALO)
══════════════════════════════════════════════════════════════════ */
function InclinedOrbitalRings({
  focusScaleRef,
}: {
  focusScaleRef: React.MutableRefObject<number>;
}) {
  const buffers = useMemo(() => buildInclinedOrbitBuffers(ORBITAL_RING_SPECS), []);
  const lineMatRef = useRef<THREE.ShaderMaterial>(null);
  const tubeMatRef = useRef<THREE.ShaderMaterial>(null);

  const lineUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uFocusFade: { value: 1.0 },
    }),
    []
  );

  const tubeUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uFocusFade: { value: 1.0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (lineMatRef.current) {
      lineMatRef.current.uniforms.uTime.value = t;
      lineMatRef.current.uniforms.uFocusFade.value = focusScaleRef.current;
    }
    if (tubeMatRef.current) {
      tubeMatRef.current.uniforms.uTime.value = t;
      tubeMatRef.current.uniforms.uFocusFade.value = focusScaleRef.current;
    }
  });

  return (
    <group>
      {/* Crisp 1px Luminous Orbital Path Cores */}
      <lineSegments renderOrder={1} raycast={NO_RAYCAST}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[buffers.linePos, 3]} />
          <bufferAttribute attach="attributes-aColor" args={[buffers.lineColor, 3]} />
          <bufferAttribute attach="attributes-aAlpha" args={[buffers.lineAlpha, 1]} />
          <bufferAttribute attach="attributes-aPhase" args={[buffers.linePhase, 1]} />
          <bufferAttribute attach="attributes-aSpeed" args={[buffers.lineSpeed, 1]} />
        </bufferGeometry>
        <shaderMaterial
          ref={lineMatRef}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          uniforms={lineUniforms}
          vertexShader={/* glsl */ `
            attribute vec3 aColor;
            attribute float aAlpha;
            attribute float aPhase;
            attribute float aSpeed;

            varying vec3 vColor;
            varying float vAlpha;
            varying float vPhase;
            varying float vSpeed;
            varying vec3 vWorldPos;

            void main() {
              vColor = aColor;
              vAlpha = aAlpha;
              vPhase = aPhase;
              vSpeed = aSpeed;
              vec4 worldPos = modelMatrix * vec4(position, 1.0);
              vWorldPos = worldPos.xyz;
              gl_Position = projectionMatrix * viewMatrix * worldPos;
            }
          `}
          fragmentShader={/* glsl */ `
            uniform float uTime;
            uniform float uFocusFade;

            varying vec3 vColor;
            varying float vAlpha;
            varying float vPhase;
            varying float vSpeed;
            varying vec3 vWorldPos;

            void main() {
              // Perspective depth cue: front side clearer, far side smoothly receding
              vec3 camToCenter = normalize(cameraPosition);
              float nearCamFade = smoothstep(0.8, 2.8, length(cameraPosition - vWorldPos));
              float depthCue = 0.42 + 0.58 * smoothstep(-13.0, 11.0, dot(vWorldPos, camToCenter));
              float travelPulse = 0.78 + 0.22 * sin(vPhase * 2.0 - uTime * vSpeed * 3.0);

              float alpha = vAlpha * depthCue * travelPulse * nearCamFade * uFocusFade;
              gl_FragColor = vec4(vColor, alpha);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `}
        />
      </lineSegments>

      {/* Soft Edge-Feathered Orbital Glow Halos */}
      <mesh renderOrder={1} raycast={NO_RAYCAST}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[buffers.tubePos, 3]} />
          <bufferAttribute attach="attributes-normal" args={[buffers.tubeNorm, 3]} />
          <bufferAttribute attach="attributes-aColor" args={[buffers.tubeColor, 3]} />
          <bufferAttribute attach="attributes-aAlpha" args={[buffers.tubeAlpha, 1]} />
          <bufferAttribute attach="attributes-aPhase" args={[buffers.tubePhase, 1]} />
          <bufferAttribute attach="attributes-aSpeed" args={[buffers.tubeSpeed, 1]} />
          <bufferAttribute attach="index" args={[buffers.tubeIndices, 1]} />
        </bufferGeometry>
        <shaderMaterial
          ref={tubeMatRef}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
          uniforms={tubeUniforms}
          vertexShader={/* glsl */ `
            attribute vec3 aColor;
            attribute float aAlpha;
            attribute float aPhase;
            attribute float aSpeed;

            varying vec3 vColor;
            varying float vAlpha;
            varying float vPhase;
            varying float vSpeed;
            varying vec3 vWorldPos;
            varying vec3 vNormalView;
            varying vec3 vViewPos;

            void main() {
              vColor = aColor;
              vAlpha = aAlpha;
              vPhase = aPhase;
              vSpeed = aSpeed;

              vec4 worldPos = modelMatrix * vec4(position, 1.0);
              vWorldPos = worldPos.xyz;

              vec4 mvPos = viewMatrix * worldPos;
              vViewPos = -mvPos.xyz;
              vNormalView = normalize(normalMatrix * normal);

              gl_Position = projectionMatrix * mvPos;
            }
          `}
          fragmentShader={/* glsl */ `
            uniform float uTime;
            uniform float uFocusFade;

            varying vec3 vColor;
            varying float vAlpha;
            varying float vPhase;
            varying float vSpeed;
            varying vec3 vWorldPos;
            varying vec3 vNormalView;
            varying vec3 vViewPos;

            void main() {
              float rim = abs(dot(normalize(vNormalView), normalize(vViewPos)));
              float glow = pow(rim, 3.6);

              vec3 camToCenter = normalize(cameraPosition);
              float nearCamFade = smoothstep(0.8, 2.8, length(cameraPosition - vWorldPos));
              float depthCue = 0.38 + 0.62 * smoothstep(-13.0, 11.0, dot(vWorldPos, camToCenter));
              float travelPulse = 0.78 + 0.22 * sin(vPhase * 2.0 - uTime * vSpeed * 3.0);

              float alpha = vAlpha * glow * depthCue * travelPulse * nearCamFade * uFocusFade;
              if (alpha < 0.002) discard;

              gl_FragColor = vec4(vColor, alpha);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `}
        />
      </mesh>
    </group>
  );
}

/* ══════════════════════════════════════════════════════════════════
   PUBLIC SPACE ENVIRONMENT COMPOSITOR
══════════════════════════════════════════════════════════════════ */
export default function SpaceEnvironment({
  isInspecting = false,
}: {
  isInspecting?: boolean;
}) {
  const focusScaleRef = useRef(1.0);

  useFrame((_, delta) => {
    const target = isInspecting ? 0.18 : 1.0;
    const alpha = 1 - Math.exp(-5.0 * Math.min(delta, 0.05));
    focusScaleRef.current += (target - focusScaleRef.current) * alpha;
  });

  return (
    <>
      <DeepSpaceStarfield count={5800} />
    </>
  );
}
