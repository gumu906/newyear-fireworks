import {
  DoubleSide,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
} from 'three';

/** Screen-space height (uv.y) of the waterline / city base. */
export const HORIZON_UV = 0.4;

const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uFlash;
  uniform float uDim;
  uniform float uYaw;
  uniform float uAspect;
  varying vec2 vUv;
  const float H = ${HORIZON_UV.toFixed(3)};

  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(13.7, 7.1);
      a *= 0.5;
    }
    return v;
  }
  float stars(vec2 uv, float scale, float threshold, float seed) {
    vec2 g = uv * scale;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float rnd = hash21(id + seed);
    if (rnd < threshold) return 0.0;
    vec2 off = (vec2(hash21(id + seed + 3.1), hash21(id + seed + 7.7)) - 0.5) * 0.72;
    float d = length(f - off);
    float sz = mix(0.05, 0.12, hash21(id + seed + 11.3));
    float core = 1.0 - smoothstep(0.0, sz, d);
    float tw = 0.62 + 0.38 * sin(uTime * (0.8 + rnd * 2.8) + rnd * 41.0);
    return core * tw * mix(0.35, 1.0, hash21(id + seed + 2.9));
  }

  void main() {
    vec2 uv = vec2(vUv.x + uYaw * 0.22, vUv.y);
    float h = clamp((uv.y - H) / (1.0 - H), 0.0, 1.0);
    vec3 horizon = vec3(0.075, 0.068, 0.155);
    vec3 mid = vec3(0.017, 0.027, 0.078);
    vec3 zenith = vec3(0.004, 0.008, 0.030);
    vec3 col = mix(horizon, mid, smoothstep(0.0, 0.34, h));
    col = mix(col, zenith, smoothstep(0.22, 0.95, h));

    float glaze = exp(-h * 8.0);
    col += vec3(0.11, 0.052, 0.08) * glaze;

    vec2 np = vec2((uv.x - 0.5) * uAspect, uv.y - H);
    float n1 = fbm(np * 2.4 + vec2(1.7, 3.1) + vec2(uTime * 0.004, 0.0));
    float n2 = fbm(np * 4.2 + vec2(-2.1, 1.2));
    col += vec3(0.035, 0.045, 0.105) * smoothstep(0.42, 0.86, n1) * smoothstep(0.08, 0.7, h);
    col += vec3(0.06, 0.032, 0.075) * smoothstep(0.55, 0.92, n2) * smoothstep(0.03, 0.45, h);

    vec2 suv = uv * vec2(uAspect, 1.0);
    float s = stars(suv, 36.0, 0.90, 4.0) * smoothstep(0.0, 0.12, h);
    s += stars(suv * 1.8 + 17.0, 24.0, 0.935, 9.0) * smoothstep(0.04, 0.3, h) * 0.62;
    col += vec3(0.72, 0.82, 1.0) * s;

    col += uFlash * vec3(0.09, 0.075, 0.12) * (0.35 + 0.65 * h);
    col *= mix(1.0, 0.30, uDim);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const CITY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uFlash;
  uniform float uDim;
  uniform float uLights;
  uniform float uYaw;
  uniform float uAspect;
  varying vec2 vUv;
  const float H = ${HORIZON_UV.toFixed(3)};

  float hash11(float n) {
    return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
  }
  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  // One skyline row. p is in screen-height units relative to the horizon.
  vec4 cityLayer(vec2 p, float columns, float minH, float maxH, float litDensity, vec3 base, float winScale, float seed) {
    float gx = p.x * columns;
    float col = floor(gx);
    float lx = fract(gx) - 0.5;
    float bw = mix(0.62, 0.88, hash11(col * 1.7 + seed * 3.1));
    float halfB = bw * 0.5;
    float h = mix(minH, maxH, pow(hash11(col * 2.31 + seed * 7.9), 1.55));
    float insideY = smoothstep(-0.004, 0.006, p.y) * (1.0 - smoothstep(h - 0.008, h + 0.008, p.y));
    float body = (1.0 - smoothstep(halfB - 0.012, halfB, abs(lx))) * insideY;

    float topType = hash11(col + seed * 17.3);
    float spire = step(0.76, topType)
      * (1.0 - smoothstep(0.022, 0.045, abs(lx)))
      * smoothstep(h - 0.005, h + 0.015, p.y)
      * (1.0 - smoothstep(h + 0.06, h + 0.085, p.y));
    float upMask = step(0.30, topType) * (1.0 - step(0.68, topType));
    float setback = upMask
      * (1.0 - smoothstep(halfB * 0.23, halfB * 0.32, abs(lx)))
      * smoothstep(h - 0.005, h + 0.012, p.y)
      * (1.0 - smoothstep(h + 0.03, h + 0.055, p.y));

    float mask = max(body, max(spire, setback));
    vec3 colr = base * (0.82 + 0.30 * smoothstep(-halfB, halfB, lx));

    // Rooftop trim and vertical edge highlight.
    float rim = (1.0 - smoothstep(0.0, 0.012, abs(abs(lx) - halfB))) * insideY * step(0.45, hash11(col + seed * 4.4));
    float cap = body * (1.0 - smoothstep(0.0, 0.012, abs(p.y - h)));
    colr += base * 1.2 * (rim + cap);

    // Window grid in world-stable local coordinates.
    vec2 wp = vec2(gx, p.y * winScale);
    vec2 cid = floor(wp);
    vec2 cf = fract(wp) - 0.5;
    float wr = hash21(cid + seed * 19.1);
    float wx = 1.0 - smoothstep(0.18, 0.32, abs(cf.x));
    float wy = 1.0 - smoothstep(0.16, 0.32, abs(cf.y));
    float within = step(0.025, p.y) * (1.0 - step(h - 0.035, p.y));
    float band = step(0.62, hash11(floor(wp.y / 3.0) * 1.9 + cid.x * 0.37 + seed * 2.0));
    float chance = clamp(litDensity + band * 0.16, 0.0, 0.92);
    float on = step(1.0 - chance, wr) * uLights;
    float winMask = wx * wy * within * on;
    vec3 wc = mix(vec3(1.0, 0.69, 0.36), vec3(0.56, 0.79, 1.0), step(0.7, hash21(cid * 1.31 + 7.0 + seed)));
    wc *= mix(0.65, 1.25, hash21(cid * 2.1 + 3.0 + seed));
    colr = mix(colr, wc, winMask * 0.95);

    return vec4(colr, mask);
  }

  void main() {
    vec2 uv = vec2(vUv.x + uYaw * 0.20, vUv.y);
    vec2 p = vec2((uv.x - 0.5) * uAspect, uv.y - H);
    if (p.y < -0.005) discard;
    vec3 col = vec3(0.0);
    float alpha = 0.0;

    vec4 farL = cityLayer(p, 31.0, 0.035, 0.165, 0.15, vec3(0.060, 0.071, 0.118), 150.0, 3.0);
    col = mix(col, farL.rgb, farL.a);
    alpha = max(alpha, farL.a);

    vec4 midL = cityLayer(p, 19.0, 0.045, 0.225, 0.21, vec3(0.028, 0.036, 0.071), 96.0, 11.0);
    col = mix(col, midL.rgb, midL.a);
    alpha = max(alpha, midL.a);

    // Slim landmark towers with blinking aircraft beacons.
    float hx = floor(p.x * 8.0 + 2.0);
    float lxs = fract(p.x * 8.0 + 2.0) - 0.5;
    float r1 = hash11(hx + 11.0);
    float r2 = hash11(hx + 7.0);
    float hs = 0.215 + 0.115 * hash11(hx + 31.0);
    float tower = (1.0 - smoothstep(0.02, 0.05, abs(lxs))) * step(0.45, r1) * step(0.0, p.y) * step(p.y, hs);
    float tip = (1.0 - smoothstep(0.003, 0.007, abs(lxs))) * step(0.3, r2) * step(0.0, p.y) * step(p.y, hs + 0.055);
    col = mix(col, vec3(0.010, 0.016, 0.040), max(tower, tip));
    alpha = max(alpha, max(tower, tip));
    float blink = pow(0.5 + 0.5 * sin(uTime * 2.4 + hx * 1.7), 6.0);
    float bd = length(vec2(lxs * 1.3, (p.y - (hs + 0.057)) * 0.55));
    float beacon = (1.0 - smoothstep(0.0, 0.009, bd)) * step(0.3, r2) * step(0.45, r1) * (0.25 + 0.75 * blink);
    col += vec3(1.0, 0.2, 0.14) * beacon * uLights;
    alpha = max(alpha, beacon);

    vec4 frontL = cityLayer(p, 12.0, 0.03, 0.245, 0.18, vec3(0.010, 0.015, 0.034), 64.0, 23.0);
    col = mix(col, frontL.rgb, frontL.a);
    alpha = max(alpha, frontL.a);

    float horizonGlow = exp(-max(p.y, 0.0) * 15.0) * step(0.0, p.y);
    col += vec3(0.14, 0.07, 0.075) * horizonGlow * alpha * uLights;
    col += uFlash * vec3(0.10, 0.08, 0.14) * alpha * mix(0.2, 1.0, uLights);
    col *= mix(1.0, 0.42, uDim);
    gl_FragColor = vec4(col, alpha);
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uFlash;
  uniform float uDim;
  uniform float uYaw;
  uniform float uAspect;
  varying vec2 vUv;
  const float H = ${HORIZON_UV.toFixed(3)};

  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.07 + vec2(5.3, 11.1);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = vec2(vUv.x + uYaw * 0.20, vUv.y);
    if (uv.y > H + 0.008) discard;
    float wy = clamp(uv.y / H, 0.0, 1.0);
    float t = uTime;

    // Perspective: ripples crowd together toward the horizon.
    vec2 wuv = vec2(uv.x * uAspect * 1.7, wy * 13.0);
    float warp = fbm(vec2(wuv.x * 0.6 + t * 0.03, wuv.y * 0.35 - t * 0.08));
    float n1 = noise(vec2(wuv.x * 1.6 + warp * 0.7, wuv.y * 0.72 - t * 0.18));
    float n2 = noise(vec2(wuv.x * 4.2 - warp * 0.5, wuv.y * 1.85 - t * 0.33));
    float streaks = smoothstep(0.56, 0.82, n1) * 0.55
                  + smoothstep(0.66, 0.9, n1 * 0.65 + n2 * 0.35) * 0.6;
    float horizonFade = smoothstep(0.0, 0.085, wy);
    float nearKeep = 1.0 - wy * 0.35;

    vec3 deep = vec3(0.010, 0.026, 0.064);
    vec3 far = vec3(0.052, 0.060, 0.118);
    vec3 col = mix(far, deep, smoothstep(0.0, 0.55, wy));
    col += vec3(0.12, 0.075, 0.085) * exp(-wy * 16.0);

    float swell = sin(wy * 88.0 - t * 1.45 + sin(uv.x * 9.0 + wy * 4.0 + t * 0.24) * 1.5);
    col += vec3(0.018, 0.030, 0.050) * (0.5 + 0.5 * swell) * 0.55;

    float hueMix = smoothstep(0.2, 0.8, noise(vec2(uv.x * uAspect * 1.1 + t * 0.04, wy * 3.0 + 3.0)));
    vec3 glint = mix(vec3(0.48, 0.62, 0.95), vec3(1.0, 0.52, 0.36), hueMix);
    col += glint * streaks * horizonFade * nearKeep * 0.55;

    float spark = smoothstep(0.82, 0.93, n2) * smoothstep(0.35, 0.8, n1) * horizonFade;
    col += vec3(0.85, 0.9, 1.0) * spark * 0.8;

    // Cool moon-glitter path slightly right of centre.
    float path = exp(-pow((uv.x - (0.68 + 0.03 * sin(wy * 22.0 + t * 0.5))) / (0.045 + 0.15 * wy), 2.0));
    col += vec3(0.45, 0.55, 0.85) * path * (streaks * 0.8 + spark * 0.4) * horizonFade * 0.55;

    col += uFlash * vec3(0.050, 0.045, 0.075) * (0.25 + 0.75 * horizonFade);
    col *= mix(1.0, 0.40, uDim);
    float mask = 1.0 - smoothstep(H - 0.004, H + 0.005, uv.y);
    gl_FragColor = vec4(col, mask);
  }
`;

export interface BackdropUniforms {
  uTime: { value: number };
  uFlash: { value: number };
  uDim: { value: number };
  uLights: { value: number };
  uYaw: { value: number };
  uAspect: { value: number };
  uResolution: { value: Vector2 };
}

/**
 * Procedural night sky, layered skyline and rippling water, all rendered as
 * screen-space shader quads so the visual horizon stays locked at any aspect.
 */
export class Backdrop {
  private readonly sky: Mesh;
  private readonly city: Mesh;
  private readonly water: Mesh;
  private readonly skyMat: ShaderMaterial;
  private readonly cityMat: ShaderMaterial;
  private readonly waterMat: ShaderMaterial;
  private readonly uniforms: BackdropUniforms;
  private readonly geometry = new PlaneGeometry(2, 2);

  constructor(scene: Scene) {
    this.uniforms = {
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uDim: { value: 0 },
      uLights: { value: 1 },
      uYaw: { value: 0 },
      uAspect: { value: 16 / 9 },
      uResolution: { value: new Vector2(1, 1) },
    };

    this.skyMat = new ShaderMaterial({
      vertexShader: QUAD_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      uniforms: {
        uTime: this.uniforms.uTime,
        uFlash: this.uniforms.uFlash,
        uDim: this.uniforms.uDim,
        uYaw: this.uniforms.uYaw,
        uAspect: this.uniforms.uAspect,
      },
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
    });
    this.cityMat = new ShaderMaterial({
      vertexShader: QUAD_VERTEX,
      fragmentShader: CITY_FRAGMENT,
      uniforms: {
        uResolution: this.uniforms.uResolution,
        uTime: this.uniforms.uTime,
        uFlash: this.uniforms.uFlash,
        uDim: this.uniforms.uDim,
        uLights: this.uniforms.uLights,
        uYaw: this.uniforms.uYaw,
        uAspect: this.uniforms.uAspect,
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: NormalBlending,
      side: DoubleSide,
    });
    this.waterMat = new ShaderMaterial({
      vertexShader: QUAD_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      uniforms: {
        uResolution: this.uniforms.uResolution,
        uTime: this.uniforms.uTime,
        uFlash: this.uniforms.uFlash,
        uDim: this.uniforms.uDim,
        uYaw: this.uniforms.uYaw,
        uAspect: this.uniforms.uAspect,
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: NormalBlending,
      side: DoubleSide,
    });

    this.sky = new Mesh(this.geometry, this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -100;
    this.city = new Mesh(this.geometry, this.cityMat);
    this.city.frustumCulled = false;
    this.city.renderOrder = -20;
    this.water = new Mesh(this.geometry, this.waterMat);
    this.water.frustumCulled = false;
    this.water.renderOrder = -10;
    scene.add(this.sky, this.city, this.water);
  }

  setSize(width: number, height: number, dpr: number): void {
    this.uniforms.uAspect.value = width / Math.max(1, height);
    this.uniforms.uResolution.value.set(width * dpr, height * dpr);
  }

  update(time: number, flash: number, dim = 0, lights = 1, yaw = 0): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uFlash.value = flash;
    this.uniforms.uDim.value = dim;
    this.uniforms.uLights.value = lights;
    this.uniforms.uYaw.value = yaw;
  }

  /** Hide the whole procedural sky/water set, e.g. for the transparent layout editor. */
  setVisible(visible: boolean): void {
    this.sky.visible = visible;
    this.city.visible = visible;
    this.water.visible = visible;
  }

  dispose(): void {
    this.geometry.dispose();
    this.skyMat.dispose();
    this.cityMat.dispose();
    this.waterMat.dispose();
  }
}
