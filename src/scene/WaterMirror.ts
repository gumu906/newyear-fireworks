import {
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Plane,
  Scene,
  Vector3,
  Vector4,
  WebGLRenderTarget,
} from 'three';
import type { WebGLRenderer } from 'three';

/**
 * Half-resolution planar mirror for the horizontal bay surface.
 *
 * It uses a true reflected camera with an oblique near plane so geometry
 * below the water line never leaks into the reflection. Update cadence and
 * resolution are controlled by PerformanceGovernor through NightWorld.
 */
export class WaterMirror {
  readonly target: WebGLRenderTarget;
  readonly virtualCamera = new PerspectiveCamera();
  readonly textureMatrix = new Matrix4();
  private readonly reflectorPlane = new Plane();
  private readonly clipPlane = new Vector4();
  private readonly q = new Vector4();
  private readonly cameraPos = new Vector3();
  private readonly lookPoint = new Vector3();
  private readonly targetPoint = new Vector3();
  private readonly normal = new Vector3(0, 1, 0);
  private readonly zero = new Vector3(0, 0, 0);
  private readonly up = new Vector3();
  private width: number;
  private height: number;

  constructor(width = 512, height = 288) {
    this.width = Math.max(2, Math.round(width));
    this.height = Math.max(2, Math.round(height));
    this.target = new WebGLRenderTarget(this.width, this.height, {
      type: HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    });
    this.target.texture.name = 'newyear.water.mirror';
    this.target.texture.generateMipmaps = false;
    this.virtualCamera.matrixAutoUpdate = true;
  }

  get textureWidth(): number {
    return this.width;
  }

  get textureHeight(): number {
    return this.height;
  }

  setSize(width: number, height: number): void {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.target.setSize(w, h);
  }

  /** Returns false when the camera is at/below the water and no mirror is valid. */
  update(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, waterMesh: Mesh): boolean {
    camera.updateMatrixWorld();
    this.cameraPos.setFromMatrixPosition(camera.matrixWorld);
    if (this.cameraPos.y <= 0.02) return false;

    // Reflect the eye, its look point and its up vector across Y = 0.
    this.virtualCamera.position.set(this.cameraPos.x, -this.cameraPos.y, this.cameraPos.z);
    this.lookPoint.set(0, 0, -1).applyQuaternion(camera.quaternion).add(this.cameraPos);
    this.targetPoint.set(this.lookPoint.x, -this.lookPoint.y, this.lookPoint.z);
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.virtualCamera.up.set(this.up.x, -this.up.y, this.up.z);
    this.virtualCamera.lookAt(this.targetPoint);
    this.virtualCamera.near = camera.near;
    this.virtualCamera.far = camera.far;
    this.virtualCamera.updateMatrixWorld();
    this.virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

    // Project world positions into the mirror's clip space and then into UV.
    this.textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0,
    );
    this.textureMatrix.multiply(this.virtualCamera.projectionMatrix);
    this.textureMatrix.multiply(this.virtualCamera.matrixWorldInverse);

    // Oblique near plane = y = 0, clipping everything under the bay.
    this.reflectorPlane.setFromNormalAndCoplanarPoint(this.normal, this.zero);
    this.reflectorPlane.applyMatrix4(this.virtualCamera.matrixWorldInverse);
    this.clipPlane.set(
      this.reflectorPlane.normal.x,
      this.reflectorPlane.normal.y,
      this.reflectorPlane.normal.z,
      this.reflectorPlane.constant,
    );
    const p = this.virtualCamera.projectionMatrix;
    this.q.x = (Math.sign(this.clipPlane.x) + p.elements[8]) / p.elements[0];
    this.q.y = (Math.sign(this.clipPlane.y) + p.elements[9]) / p.elements[5];
    this.q.z = -1.0;
    this.q.w = (1.0 + p.elements[10]) / p.elements[14];
    this.clipPlane.multiplyScalar(2.0 / this.clipPlane.dot(this.q));
    p.elements[2] = this.clipPlane.x;
    p.elements[6] = this.clipPlane.y;
    p.elements[10] = this.clipPlane.z + 1.0 - 0.003;
    p.elements[14] = this.clipPlane.w;

    waterMesh.visible = false;
    const hidden: Mesh[] = [];
    scene.traverse((object) => {
      if (object !== waterMesh && object.visible && object.userData.noMirror === true) {
        object.visible = false;
        hidden.push(object as Mesh);
      }
    });

    const previousTarget = renderer.getRenderTarget();
    const previousXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    if (!renderer.autoClear) renderer.clear();
    renderer.render(scene, this.virtualCamera);
    renderer.setRenderTarget(previousTarget);
    renderer.xr.enabled = previousXr;

    for (const object of hidden) object.visible = true;
    waterMesh.visible = true;
    return true;
  }

  dispose(): void {
    this.target.dispose();
  }
}
