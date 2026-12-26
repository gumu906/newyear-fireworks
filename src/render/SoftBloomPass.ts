import {
  AdditiveBlending,
  Color,
  HalfFloatType,
  MeshBasicMaterial,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
} from 'three';
import type { Texture, WebGLRenderer } from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { LuminosityHighPassShader } from 'three/addons/shaders/LuminosityHighPassShader.js';

const TIGHT_RADIUS = 4;
const TIGHT_SIGMA = 1.5;
const WIDE_RADIUS = 10;
const WIDE_SIGMA = 3.2;
const TIGHT_WEIGHT = 0.55;
const WIDE_WEIGHT = 1.1;

const BLUR_X = new Vector2(1, 0);
const BLUR_Y = new Vector2(0, 1);

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Soft, hardware-friendly bloom.
 *
 * Both Gaussian levels stay at the same half-render-resolution work buffer.
 * The wide halo is NOT pushed down to a quarter-resolution target: small
 * sparks cover too few texels there, so upscaling turns their halo into a
 * square tile. Both levels also need a real Gaussian sigma: the common
 * "exp(-0.5 · i² / R²)" coefficient is almost a flat box kernel for R = 8–10,
 * and a separable box convolution of a point is a square, not a halo.
 */
export class SoftBloomPass extends Pass {
  strength: number;
  threshold: number;
  readonly resolution = new Vector2(1, 1);
  readonly nMips = 2;
  readonly renderTargetBright: WebGLRenderTarget;
  readonly renderTargetsHorizontal: WebGLRenderTarget[];
  readonly renderTargetsVertical: WebGLRenderTarget[];

  private readonly clearColor = new Color(0, 0, 0);
  private readonly oldClearColor = new Color();
  private oldClearAlpha = 1;
  private readonly highPassMaterial: ShaderMaterial;
  private readonly tightBlurMaterial: ShaderMaterial;
  private readonly wideBlurMaterial: ShaderMaterial;
  private readonly additiveMaterial: ShaderMaterial;
  private readonly basic: MeshBasicMaterial;
  private readonly fsQuad: FullScreenQuad;

  constructor(resolution: Vector2, strength: number, threshold: number) {
    super();
    this.strength = strength;
    this.threshold = threshold;
    this.enabled = true;
    this.needsSwap = false;
    this.clear = false;

    const resx = Math.max(2, Math.round(resolution.x / 2));
    const resy = Math.max(2, Math.round(resolution.y / 2));

    this.renderTargetBright = this.makeTarget('newyear.bloom.bright', resx, resy);
    this.renderTargetsHorizontal = [
      this.makeTarget('newyear.bloom.h0', resx, resy),
      this.makeTarget('newyear.bloom.h1', resx, resy),
    ];
    this.renderTargetsVertical = [
      this.makeTarget('newyear.bloom.v0', resx, resy),
      this.makeTarget('newyear.bloom.v1', resx, resy),
    ];

    this.highPassMaterial = new ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        luminosityThreshold: { value: threshold },
        smoothWidth: { value: 0.01 },
        defaultColor: { value: new Color(0, 0, 0) },
        defaultOpacity: { value: 0 },
      },
      vertexShader: LuminosityHighPassShader.vertexShader,
      fragmentShader: LuminosityHighPassShader.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });

    this.tightBlurMaterial = this.makeBlurMaterial(TIGHT_RADIUS, TIGHT_SIGMA);
    this.wideBlurMaterial = this.makeBlurMaterial(WIDE_RADIUS, WIDE_SIGMA);

    this.additiveMaterial = new ShaderMaterial({
      uniforms: {
        tightTexture: { value: null },
        wideTexture: { value: null },
        tightWeight: { value: TIGHT_WEIGHT },
        wideWeight: { value: WIDE_WEIGHT },
        bloomStrength: { value: strength },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tightTexture;
        uniform sampler2D wideTexture;
        uniform float tightWeight;
        uniform float wideWeight;
        uniform float bloomStrength;
        void main() {
          vec3 tight = texture2D(tightTexture, vUv).rgb;
          vec3 wide = texture2D(wideTexture, vUv).rgb;
          gl_FragColor = vec4((tight * tightWeight + wide * wideWeight) * bloomStrength, 1.0);
        }
      `,
      blending: AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    this.basic = new MeshBasicMaterial();
    this.fsQuad = new FullScreenQuad(this.additiveMaterial);

    this.setSize(resolution.x, resolution.y);
  }

  private makeTarget(name: string, width: number, height: number): WebGLRenderTarget {
    const target = new WebGLRenderTarget(width, height, {
      type: HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    target.texture.name = name;
    return target;
  }

  private makeBlurMaterial(kernelRadius: number, sigma: number): ShaderMaterial {
    const coefficients: number[] = [];
    for (let i = 0; i < kernelRadius; i++) {
      coefficients.push(Math.exp((-0.5 * i * i) / (sigma * sigma)));
    }
    return new ShaderMaterial({
      defines: { KERNEL_RADIUS: kernelRadius },
      uniforms: {
        colorTexture: { value: null },
        invSize: { value: new Vector2(1, 1) },
        direction: { value: new Vector2(1, 0) },
        gaussianCoefficients: { value: coefficients },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        #include <common>
        varying vec2 vUv;
        uniform sampler2D colorTexture;
        uniform vec2 invSize;
        uniform vec2 direction;
        uniform float gaussianCoefficients[KERNEL_RADIUS];
        void main() {
          float weightSum = gaussianCoefficients[0];
          vec3 diffuseSum = texture2D(colorTexture, vUv).rgb * weightSum;
          for (int i = 1; i < KERNEL_RADIUS; i++) {
            float x = float(i);
            float w = gaussianCoefficients[i];
            vec2 uvOffset = direction * invSize * x;
            vec3 sample1 = texture2D(colorTexture, vUv + uvOffset).rgb;
            vec3 sample2 = texture2D(colorTexture, vUv - uvOffset).rgb;
            diffuseSum += (sample1 + sample2) * w;
            weightSum += 2.0 * w;
          }
          gl_FragColor = vec4(diffuseSum / weightSum, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
  }

  private blur(
    renderer: WebGLRenderer,
    material: ShaderMaterial,
    source: Texture,
    destination: WebGLRenderTarget,
    direction: Vector2,
  ): void {
    material.uniforms.colorTexture.value = source;
    material.uniforms.direction.value.copy(direction);
    this.fsQuad.material = material;
    renderer.setRenderTarget(destination);
    renderer.clear();
    this.fsQuad.render(renderer);
  }

  setSize(width: number, height: number): void {
    const resx = Math.max(2, Math.round(width / 2));
    const resy = Math.max(2, Math.round(height / 2));
    this.resolution.set(resx, resy);

    this.renderTargetBright.setSize(resx, resy);
    for (let i = 0; i < this.nMips; i++) {
      this.renderTargetsHorizontal[i].setSize(resx, resy);
      this.renderTargetsVertical[i].setSize(resx, resy);
    }

    const inv = new Vector2(1 / resx, 1 / resy);
    this.tightBlurMaterial.uniforms.invSize.value.copy(inv);
    this.wideBlurMaterial.uniforms.invSize.value.copy(inv);
  }

  render(
    renderer: WebGLRenderer,
    _writeBuffer: WebGLRenderTarget,
    readBuffer: WebGLRenderTarget,
  ): void {
    renderer.getClearColor(this.oldClearColor);
    this.oldClearAlpha = renderer.getClearAlpha();
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);

    // Full-screen fallback: retain the source frame underneath the additive glow.
    if (this.renderToScreen) {
      this.fsQuad.material = this.basic;
      this.basic.map = readBuffer.texture;
      renderer.setRenderTarget(null);
      renderer.clear();
      this.fsQuad.render(renderer);
      this.basic.map = null;
    }

    // 1. Extract bright parts from the HDR scene into a filterable float buffer.
    this.highPassMaterial.uniforms.tDiffuse.value = readBuffer.texture;
    this.highPassMaterial.uniforms.luminosityThreshold.value = this.threshold;
    this.fsQuad.material = this.highPassMaterial;
    renderer.setRenderTarget(this.renderTargetBright);
    renderer.clear();
    this.fsQuad.render(renderer);

    // 2. Tight round halo: 9-tap separable Gaussian at work resolution.
    this.blur(
      renderer,
      this.tightBlurMaterial,
      this.renderTargetBright.texture,
      this.renderTargetsHorizontal[0],
      BLUR_X,
    );
    this.blur(
      renderer,
      this.tightBlurMaterial,
      this.renderTargetsHorizontal[0].texture,
      this.renderTargetsVertical[0],
      BLUR_Y,
    );

    // 3. Wide halo: a second, broader Gaussian at the SAME work resolution,
    // using a real sigma (not a near-flat box kernel) so the halo stays round.
    this.blur(
      renderer,
      this.wideBlurMaterial,
      this.renderTargetBright.texture,
      this.renderTargetsHorizontal[1],
      BLUR_X,
    );
    this.blur(
      renderer,
      this.wideBlurMaterial,
      this.renderTargetsHorizontal[1].texture,
      this.renderTargetsVertical[1],
      BLUR_Y,
    );

    // 4. Add both levels straight onto the HDR scene in one pass (bilinear
    // sampling of the smooth work-resolution halos).
    this.additiveMaterial.uniforms.tightTexture.value = this.renderTargetsVertical[0].texture;
    this.additiveMaterial.uniforms.wideTexture.value = this.renderTargetsVertical[1].texture;
    this.additiveMaterial.uniforms.bloomStrength.value = this.strength;
    this.fsQuad.material = this.additiveMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    this.fsQuad.render(renderer);

    renderer.setClearColor(this.oldClearColor, this.oldClearAlpha);
    renderer.autoClear = oldAutoClear;
    this.basic.map = null;
  }

  dispose(): void {
    this.renderTargetBright.dispose();
    for (const target of this.renderTargetsHorizontal) target.dispose();
    for (const target of this.renderTargetsVertical) target.dispose();
    this.highPassMaterial.dispose();
    this.tightBlurMaterial.dispose();
    this.wideBlurMaterial.dispose();
    this.additiveMaterial.dispose();
    this.basic.dispose();
    this.fsQuad.dispose();
  }
}
