import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  assetUrl,
  type Aabb3,
  type ClashReport,
  type InstanceMeshRef,
  type Point3,
  type RenderMesh,
  type RenderPlan,
} from './api';

// Configure Three.js for BIMbo Z-up world coordinates (zero axis swapping).
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

export type CameraMode = 'perspective' | 'orthographic';
export type ViewPreset = 'iso' | 'top' | 'front';

export interface PreviewMesh {
  positions: Point3[];
  indices: number[];
  normals?: Point3[];
  color?: string;
  opacity?: number;
  wireframe?: boolean;
}

export interface PreviewLine {
  points?: Point3[];
  start?: Point3;
  end?: Point3;
  color?: string;
  closed?: boolean;
  dashed?: boolean;
}

export interface ViewportCallbacks {
  onSelectEntity: (entityId: string | null) => void;
}

type ActivePick =
  | { kind: 'entity'; resolve: (id: string | null) => void }
  | {
      kind: 'point';
      zPlane: number | undefined;
      onHover?: (pt: Point3) => void;
      resolve: (pt: Point3 | null) => void;
    };

interface HighlightBackup {
  mesh: THREE.Mesh;
  material: THREE.Material;
  emissiveHex: number | null;
  emissiveIntensity: number;
}

export class BimViewport {
  private readonly container: HTMLElement;
  private readonly callbacks: ViewportCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;

  private readonly perspCamera: THREE.PerspectiveCamera;
  private readonly orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private cameraMode: CameraMode = 'perspective';
  private controls: OrbitControls;

  private readonly meshesGroup = new THREE.Group();
  private readonly edgesGroup = new THREE.Group();
  private readonly spacesGroup = new THREE.Group();
  private readonly instancesGroup = new THREE.Group();
  private readonly gridLinesGroup = new THREE.Group();
  private readonly clashesGroup = new THREE.Group();
  private readonly selectionBoxGroup = new THREE.Group();
  private readonly previewGroup = new THREE.Group();
  private readonly previewLinesGroup = new THREE.Group();

  private readonly gltfLoader = new GLTFLoader();
  private readonly gltfCache = new Map<string, Promise<THREE.Group | null>>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerDownPos = new THREE.Vector2();

  private worldBounds: THREE.Box3 | null = null;
  private selectedEntityId: string | null = null;
  private highlightBackups: HighlightBackup[] = [];
  private activePick: ActivePick | null = null;
  private showEdges = true;
  private showSpaces = true;
  private showGrid = true;
  private showClashes = true;

  private applySeq = 0;
  private rafId = 0;
  private resizeObserver: ResizeObserver;
  private hasInitialFit = false;
  private readonly clock = new THREE.Clock();

  constructor(container: HTMLElement, callbacks: ViewportCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#11141a');

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.container.appendChild(this.renderer.domElement);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    const aspect = width / height;

    this.perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.05, 5000);
    this.perspCamera.up.set(0, 0, 1);
    this.perspCamera.position.set(18, -18, 14);

    const frustumHalf = 15;
    this.orthoCamera = new THREE.OrthographicCamera(
      -frustumHalf * aspect,
      frustumHalf * aspect,
      frustumHalf,
      -frustumHalf,
      -500,
      5000,
    );
    this.orthoCamera.up.set(0, 0, 1);
    this.orthoCamera.position.copy(this.perspCamera.position);

    this.activeCamera = this.perspCamera;
    this.controls = this.createControls(this.activeCamera);

    this.setupStudioEnvironment();

    this.meshesGroup.name = 'bimbo:meshes';
    this.edgesGroup.name = 'bimbo:edges';
    this.spacesGroup.name = 'bimbo:spaces';
    this.instancesGroup.name = 'bimbo:instances';
    this.gridLinesGroup.name = 'bimbo:gridLines';
    this.clashesGroup.name = 'bimbo:clashes';
    this.selectionBoxGroup.name = 'bimbo:selectionBox';
    this.previewGroup.name = 'bimbo:preview';
    this.previewLinesGroup.name = 'bimbo:previewLines';

    this.scene.add(
      this.meshesGroup,
      this.edgesGroup,
      this.spacesGroup,
      this.instancesGroup,
      this.gridLinesGroup,
      this.clashesGroup,
      this.selectionBoxGroup,
      this.previewGroup,
      this.previewLinesGroup,
    );

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.renderer.domElement.addEventListener(
      'pointerdown',
      this.onPointerDown,
    );
    this.renderer.domElement.addEventListener(
      'pointermove',
      this.onPointerMove,
    );
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('keydown', this.onKeyDown);

    this.animate();
  }

  private createControls(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  ): OrbitControls {
    const ctrl = new OrbitControls(camera, this.renderer.domElement);
    ctrl.enableDamping = true;
    ctrl.dampingFactor = 0.08;
    ctrl.screenSpacePanning = true;
    ctrl.maxDistance = 2000;
    ctrl.minDistance = 0.2;
    ctrl.target.set(0, 0, 0);
    ctrl.update();
    return ctrl;
  }

  private setupStudioEnvironment(): void {
    const hemi = new THREE.HemisphereLight('#dbeafe', '#1e2430', 0.85);
    hemi.position.set(0, 0, 100);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#fff7ed', 1.35);
    keyLight.position.set(35, -45, 65);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight('#93c5fd', 0.55);
    fillLight.position.set(-40, 35, 30);
    this.scene.add(fillLight);

    const ambient = new THREE.AmbientLight('#ffffff', 0.25);
    this.scene.add(ambient);

    // Subtle XY ground grid (GridHelper defaults to XZ, rotate +90deg around X -> XY).
    const studioGrid = new THREE.GridHelper(120, 60, '#2a3342', '#1b212c');
    studioGrid.rotation.x = Math.PI / 2;
    studioGrid.position.z = -0.002;
    if (!Array.isArray(studioGrid.material)) {
      studioGrid.material.transparent = true;
      studioGrid.material.opacity = 0.55;
    }
    this.scene.add(studioGrid);

    const axes = new THREE.AxesHelper(2.5);
    axes.position.set(0, 0, 0.005);
    this.scene.add(axes);
  }

  private handleResize(): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;

    this.renderer.setSize(width, height, false);

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const halfH = (this.orthoCamera.top - this.orthoCamera.bottom) / 2;
    this.orthoCamera.left = -halfH * aspect;
    this.orthoCamera.right = halfH * aspect;
    this.orthoCamera.updateProjectionMatrix();
  }

  private animate = (): void => {
    this.rafId = window.requestAnimationFrame(this.animate);
    const elapsed = this.clock.getElapsedTime();

    if (this.clashesGroup.visible && this.clashesGroup.children.length > 0) {
      const pulse = 1 + 0.18 * Math.sin(elapsed * 4.2);
      for (const child of this.clashesGroup.children) {
        if (child.userData.isClashHalo) {
          child.scale.setScalar(pulse);
        }
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.activeCamera);
  };

  setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    const prevTarget = this.controls.target.clone();
    const prevPos = this.activeCamera.position.clone();
    const dist = Math.max(prevPos.distanceTo(prevTarget), 0.5);

    this.cameraMode = mode;
    if (mode === 'orthographic') {
      const width = Math.max(this.container.clientWidth, 1);
      const height = Math.max(this.container.clientHeight, 1);
      const aspect = width / height;
      const halfH =
        dist * Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov / 2));
      this.orthoCamera.left = -halfH * aspect;
      this.orthoCamera.right = halfH * aspect;
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.position.copy(prevPos);
      this.orthoCamera.up.set(0, 0, 1);
      this.orthoCamera.updateProjectionMatrix();
      this.activeCamera = this.orthoCamera;
    } else {
      const halfH =
        (this.orthoCamera.top - this.orthoCamera.bottom) /
        (2 * Math.max(this.orthoCamera.zoom, 0.05));
      const newDist =
        halfH / Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov / 2));
      const dir = prevPos.clone().sub(prevTarget);
      if (dir.lengthSq() < 1e-8) {
        dir.set(1, -1, 1);
      }
      dir.normalize().multiplyScalar(Math.max(newDist, 0.5));
      this.perspCamera.position.copy(prevTarget).add(dir);
      this.perspCamera.up.set(0, 0, 1);
      this.perspCamera.updateProjectionMatrix();
      this.activeCamera = this.perspCamera;
    }

    this.controls.dispose();
    this.controls = this.createControls(this.activeCamera);
    this.controls.target.copy(prevTarget);
    this.controls.update();
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  setShowEdges(show: boolean): void {
    this.showEdges = show;
    this.edgesGroup.visible = show;
  }

  setShowSpaces(show: boolean): void {
    this.showSpaces = show;
    this.spacesGroup.visible = show;
  }

  setShowGrid(show: boolean): void {
    this.showGrid = show;
    this.gridLinesGroup.visible = show;
  }

  setShowClashes(show: boolean): void {
    this.showClashes = show;
    this.clashesGroup.visible = show;
  }

  async applyRenderPlan(plan: RenderPlan): Promise<void> {
    const seq = ++this.applySeq;

    this.clearHighlights();
    this.disposeGroup(this.meshesGroup);
    this.disposeGroup(this.edgesGroup);
    this.disposeGroup(this.spacesGroup);
    this.disposeGroup(this.instancesGroup);
    this.disposeGroup(this.gridLinesGroup);

    this.edgesGroup.visible = this.showEdges;
    this.spacesGroup.visible = this.showSpaces;
    this.gridLinesGroup.visible = this.showGrid;

    for (const m of plan.meshes) {
      this.addRenderMesh(m);
    }

    for (const line of plan.lines) {
      const start = new THREE.Vector3(line.start[0], line.start[1], line.start[2]);
      const end = new THREE.Vector3(line.end[0], line.end[1], line.end[2]);
      const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
      const mat = new THREE.LineDashedMaterial({
        color: line.color || '#64748b',
        dashSize: 0.45,
        gapSize: 0.25,
        transparent: true,
        opacity: 0.75,
      });
      const threeLine = new THREE.Line(geo, mat);
      threeLine.computeLineDistances();
      threeLine.userData.entityId = line.entityId;
      threeLine.userData.entityType = line.entityType;
      this.gridLinesGroup.add(threeLine);
    }

    const instances = plan.instances ?? [];
    if (instances.length > 0) {
      await Promise.all(
        instances.map((inst) => this.addInstance(inst, seq)),
      );
    }

    if (seq !== this.applySeq) return;

    this.worldBounds = this.computeBounds(plan.worldAabb);
    if (!this.hasInitialFit && this.worldBounds) {
      this.fitToModel();
      this.hasInitialFit = true;
    }

    if (this.selectedEntityId) {
      this.applySelectionHighlight(this.selectedEntityId);
    }
  }

  resetInitialFit(): void {
    this.hasInitialFit = false;
  }

  setClashes(clashes: ClashReport[]): void {
    this.disposeGroup(this.clashesGroup);
    this.clashesGroup.visible = this.showClashes;

    const coreGeo = new THREE.SphereGeometry(0.16, 16, 12);
    const haloGeo = new THREE.SphereGeometry(0.32, 16, 12);

    clashes.forEach((clash, idx) => {
      const coreMat = new THREE.MeshBasicMaterial({
        color: '#ef4444',
      });
      const core = new THREE.Mesh(coreGeo.clone(), coreMat);
      core.position.set(clash.point[0], clash.point[1], clash.point[2]);
      core.userData.entityId = clash.entityA;
      core.userData.clashIndex = idx;

      const haloMat = new THREE.MeshBasicMaterial({
        color: '#f87171',
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
      });
      const halo = new THREE.Mesh(haloGeo.clone(), haloMat);
      halo.position.copy(core.position);
      halo.userData.isClashHalo = true;
      halo.userData.entityId = clash.entityA;

      this.clashesGroup.add(core, halo);
    });

    coreGeo.dispose();
    haloGeo.dispose();
  }

  setSelectedEntity(entityId: string | null): void {
    this.selectedEntityId = entityId;
    this.applySelectionHighlight(entityId);
  }

  fitToModel(): void {
    this.setViewPreset('iso');
  }

  setViewPreset(preset: ViewPreset): void {
    const box = this.worldBounds ?? this.computeSceneMeshBox();
    const center = new THREE.Vector3(0, 0, 1.5);
    let radius = 10;

    if (box && !box.isEmpty()) {
      box.getCenter(center);
      const sphere = new THREE.Sphere();
      box.getBoundingSphere(sphere);
      radius = Math.max(sphere.radius, 1.5);
    }

    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const dist = (radius / Math.sin(fovRad / 2)) * 1.15;

    let offset: THREE.Vector3;
    switch (preset) {
      case 'top':
        // Slight -Y offset avoids OrbitControls gimbal lock when looking straight down -Z with Z-up.
        offset = new THREE.Vector3(0, -0.001 * dist, dist);
        break;
      case 'front':
        offset = new THREE.Vector3(0, -dist, radius * 0.15);
        break;
      case 'iso':
      default:
        offset = new THREE.Vector3(0.68, -0.78, 0.56)
          .normalize()
          .multiplyScalar(dist);
        break;
    }

    this.controls.target.copy(center);
    this.activeCamera.position.copy(center).add(offset);

    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      const width = Math.max(this.container.clientWidth, 1);
      const height = Math.max(this.container.clientHeight, 1);
      const aspect = width / height;
      const halfH = radius * 1.25;
      this.orthoCamera.left = -halfH * aspect;
      this.orthoCamera.right = halfH * aspect;
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
    }

    this.controls.update();
  }

  focusPoint(pt: Point3, distance = 4.5): void {
    const target = new THREE.Vector3(pt[0], pt[1], pt[2]);
    const dir = this.activeCamera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) {
      dir.set(1, -1, 0.8);
    }
    dir.normalize().multiplyScalar(distance);
    this.controls.target.copy(target);
    this.activeCamera.position.copy(target).add(dir);
    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      const width = Math.max(this.container.clientWidth, 1);
      const height = Math.max(this.container.clientHeight, 1);
      const aspect = width / height;
      const halfH = distance * 0.5;
      this.orthoCamera.left = -halfH * aspect;
      this.orthoCamera.right = halfH * aspect;
      this.orthoCamera.top = halfH;
      this.orthoCamera.bottom = -halfH;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
    }
    this.controls.update();
  }

  focusEntity(entityId: string): void {
    const box = this.computeEntityBox(entityId);
    if (!box) return;
    const center = new THREE.Vector3();
    const sphere = new THREE.Sphere();
    box.getCenter(center);
    box.getBoundingSphere(sphere);
    const dist = Math.max(sphere.radius * 2.8, 3.0);
    this.focusPoint([center.x, center.y, center.z], dist);
  }

  pickEntity(): Promise<string | null> {
    this.cancelActivePick();
    return new Promise((resolve) => {
      this.activePick = { kind: 'entity', resolve };
      this.renderer.domElement.style.cursor = 'crosshair';
    });
  }

  pickPoint(
    zPlane?: number,
    onHover?: (pt: Point3) => void,
  ): Promise<Point3 | null> {
    this.cancelActivePick();
    return new Promise((resolve) => {
      this.activePick = { kind: 'point', zPlane, onHover, resolve };
      this.renderer.domElement.style.cursor = 'crosshair';
    });
  }

  cancelPick(): void {
    this.cancelActivePick();
  }

  setPreviewLines(lines: PreviewLine[]): void {
    this.disposeGroup(this.previewLinesGroup);
    for (const line of lines) {
      const rawPts: Point3[] = line.points
        ? [...line.points]
        : line.start && line.end
          ? [line.start, line.end]
          : [];
      if (rawPts.length < 2) continue;
      if (line.closed) {
        const first = rawPts[0];
        if (first) rawPts.push(first);
      }

      const vectors = rawPts.map((p) => new THREE.Vector3(p[0], p[1], p[2] + 0.004));
      const geo = new THREE.BufferGeometry().setFromPoints(vectors);
      const color = line.color ?? '#38bdf8';
      if (line.dashed) {
        const mat = new THREE.LineDashedMaterial({
          color,
          dashSize: 0.35,
          gapSize: 0.2,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
        });
        const l = new THREE.Line(geo, mat);
        l.computeLineDistances();
        l.renderOrder = 999;
        this.previewLinesGroup.add(l);
      } else {
        const mat = new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
        });
        const l = new THREE.Line(geo, mat);
        l.renderOrder = 999;
        this.previewLinesGroup.add(l);
      }
    }
  }

  setPreview(meshes: PreviewMesh[]): void {
    this.clearPreview();
    for (const m of meshes) {
      const vertCount = m.positions.length;
      if (vertCount === 0 || m.indices.length === 0) continue;

      const posArr = new Float32Array(vertCount * 3);
      const normArr = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        const p = m.positions[i];
        const n = m.normals?.[i];
        if (p) {
          posArr[i * 3] = p[0];
          posArr[i * 3 + 1] = p[1];
          posArr[i * 3 + 2] = p[2];
        }
        if (n) {
          normArr[i * 3] = n[0];
          normArr[i * 3 + 1] = n[1];
          normArr[i * 3 + 2] = n[2];
        } else {
          normArr[i * 3 + 2] = 1;
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
      geo.setIndex(
        vertCount > 65535
          ? new THREE.Uint32BufferAttribute(m.indices, 1)
          : new THREE.Uint16BufferAttribute(m.indices, 1),
      );
      if (!m.normals || m.normals.length === 0) {
        geo.computeVertexNormals();
      }

      const opacity = m.opacity ?? 0.45;
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(m.color ?? '#38bdf8'),
        opacity,
        transparent: opacity < 0.999,
        depthWrite: false,
        wireframe: Boolean(m.wireframe),
        side: THREE.DoubleSide,
      });
      this.previewGroup.add(new THREE.Mesh(geo, mat));
    }
  }

  clearPreview(): void {
    this.disposeGroup(this.previewGroup);
    this.disposeGroup(this.previewLinesGroup);
  }

  dispose(): void {
    window.cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.cancelActivePick();
    this.renderer.domElement.removeEventListener(
      'pointerdown',
      this.onPointerDown,
    );
    this.renderer.domElement.removeEventListener(
      'pointermove',
      this.onPointerMove,
    );
    this.renderer.domElement.removeEventListener(
      'pointerup',
      this.onPointerUp,
    );
    window.removeEventListener('keydown', this.onKeyDown);
    this.clearHighlights();
    this.disposeGroup(this.meshesGroup);
    this.disposeGroup(this.edgesGroup);
    this.disposeGroup(this.spacesGroup);
    this.disposeGroup(this.instancesGroup);
    this.disposeGroup(this.gridLinesGroup);
    this.disposeGroup(this.clashesGroup);
    this.disposeGroup(this.selectionBoxGroup);
    this.disposeGroup(this.previewGroup);
    this.disposeGroup(this.previewLinesGroup);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private addRenderMesh(m: RenderMesh): void {
    let posArr: Float32Array;
    let vertCount: number;
    if (m.positions instanceof Float32Array) {
      posArr = m.positions;
      vertCount = Math.floor(posArr.length / 3);
    } else {
      vertCount = m.positions.length;
      posArr = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        const p = m.positions[i];
        if (p) {
          posArr[i * 3] = p[0];
          posArr[i * 3 + 1] = p[1];
          posArr[i * 3 + 2] = p[2];
        }
      }
    }

    if (vertCount === 0 || m.indices.length === 0) return;

    let normArr: Float32Array;
    if (m.normals instanceof Float32Array) {
      normArr = m.normals;
    } else {
      normArr = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        const n = m.normals[i];
        if (n) {
          normArr[i * 3] = n[0];
          normArr[i * 3 + 1] = n[1];
          normArr[i * 3 + 2] = n[2];
        } else {
          normArr[i * 3 + 2] = 1;
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    if (m.indices instanceof Uint32Array) {
      geometry.setIndex(new THREE.BufferAttribute(m.indices, 1));
    } else {
      geometry.setIndex(
        vertCount > 65535
          ? new THREE.Uint32BufferAttribute(m.indices, 1)
          : new THREE.Uint16BufferAttribute(m.indices, 1),
      );
    }
    geometry.computeBoundingSphere();

    const isSpace = m.entityType === 'Space';
    const opacity = isSpace
      ? Math.min(Math.max(m.opacity, 0.12), 0.28)
      : Math.min(Math.max(m.opacity, 0.05), 1.0);
    const transparent = isSpace || opacity < 0.999;

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(m.color || '#cbd5e1'),
      opacity,
      transparent,
      depthWrite: !transparent,
      roughness: isSpace ? 0.9 : 0.72,
      metalness: m.entityType === 'Reinforcement' ? 0.45 : 0.08,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.entityId = m.entityId;
    mesh.userData.entityType = m.entityType;
    mesh.userData.entityName = m.name;

    if (isSpace) {
      this.spacesGroup.add(mesh);
    } else {
      this.meshesGroup.add(mesh);
      const edgesGeo = new THREE.EdgesGeometry(geometry, 28);
      const edgesMat = new THREE.LineBasicMaterial({
        color: '#0f172a',
        transparent: true,
        opacity: 0.45,
      });
      const edges = new THREE.LineSegments(edgesGeo, edgesMat);
      edges.userData.entityId = m.entityId;
      this.edgesGroup.add(edges);
    }
  }

  private async addInstance(
    inst: InstanceMeshRef,
    seq: number,
  ): Promise<void> {
    const template = await this.loadGltfCached(inst.sha256);
    if (seq !== this.applySeq) return;

    if (template) {
      const clone = template.clone(true);
      const mat4 = new THREE.Matrix4().fromArray(inst.transform);
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false;
      holder.matrix.copy(mat4);
      holder.userData.entityId = inst.entityId;

      clone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.userData.entityId = inst.entityId;
          if (inst.materialOverrideColor) {
            const baseMat = Array.isArray(obj.material)
              ? obj.material[0]
              : obj.material;
            if (baseMat instanceof THREE.MeshStandardMaterial) {
              const clonedMat = baseMat.clone();
              clonedMat.color.set(inst.materialOverrideColor);
              obj.material = clonedMat;
            }
          }
        }
      });

      holder.add(clone);
      this.instancesGroup.add(holder);
      return;
    }

    // Fallback when GLB asset is missing (404) or fails to decode: translucent wireframe bbox.
    this.addBboxFallback(inst);
  }

  private addBboxFallback(inst: InstanceMeshRef): void {
    const min = new THREE.Vector3(
      inst.bbox.min[0],
      inst.bbox.min[1],
      inst.bbox.min[2],
    );
    const max = new THREE.Vector3(
      inst.bbox.max[0],
      inst.bbox.max[1],
      inst.bbox.max[2],
    );
    const size = new THREE.Vector3().subVectors(max, min);
    const center = new THREE.Vector3().addVectors(min, max).multiplyScalar(0.5);

    const sx = Math.max(size.x, 0.05);
    const sy = Math.max(size.y, 0.05);
    const sz = Math.max(size.z, 0.05);

    const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
    const fillMat = new THREE.MeshBasicMaterial({
      color: inst.materialOverrideColor || '#38bdf8',
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });
    const fillMesh = new THREE.Mesh(boxGeo, fillMat);
    fillMesh.position.copy(center);
    fillMesh.userData.entityId = inst.entityId;

    const wireGeo = new THREE.EdgesGeometry(boxGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.75,
    });
    const wire = new THREE.LineSegments(wireGeo, wireMat);
    wire.position.copy(center);

    this.instancesGroup.add(fillMesh, wire);
  }

  private loadGltfCached(sha256: string): Promise<THREE.Group | null> {
    const existing = this.gltfCache.get(sha256);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const resp = await fetch(assetUrl(sha256));
        if (!resp.ok) return null;
        const buffer = await resp.arrayBuffer();
        const gltf = await this.gltfLoader.parseAsync(buffer, '');
        return gltf.scene;
      } catch {
        return null;
      }
    })();

    this.gltfCache.set(sha256, promise);
    return promise;
  }

  private cancelActivePick(): void {
    if (!this.activePick) return;
    const pending = this.activePick;
    this.activePick = null;
    this.renderer.domElement.style.cursor = '';
    pending.resolve(null);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.activePick) {
      this.cancelActivePick();
    }
  };

  private computePointPick(
    clientX: number,
    clientY: number,
    zPlane: number | undefined,
  ): Point3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);

    if (zPlane === undefined) {
      const pickables: THREE.Object3D[] = [
        this.meshesGroup,
        this.instancesGroup,
      ];
      if (this.spacesGroup.visible) pickables.push(this.spacesGroup);
      const hits = this.raycaster.intersectObjects(pickables, true);
      const hit = hits[0];
      if (hit) {
        return [hit.point.x, hit.point.y, hit.point.z];
      }
    }

    const planeZ = zPlane ?? 0;
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -planeZ);
    const hitPt = new THREE.Vector3();
    const intersected = this.raycaster.ray.intersectPlane(plane, hitPt);
    return intersected ? [hitPt.x, hitPt.y, hitPt.z] : null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos.set(e.clientX, e.clientY);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.activePick?.kind !== 'point' || !this.activePick.onHover) return;
    const pt = this.computePointPick(
      e.clientX,
      e.clientY,
      this.activePick.zPlane,
    );
    if (pt) {
      this.activePick.onHover(pt);
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    if (dx * dx + dy * dy > 25) return; // drag, not click

    if (this.activePick?.kind === 'point') {
      const pending = this.activePick;
      this.activePick = null;
      this.renderer.domElement.style.cursor = '';
      pending.resolve(
        this.computePointPick(e.clientX, e.clientY, pending.zPlane),
      );
      return;
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);

    const pickables: THREE.Object3D[] = [
      this.meshesGroup,
      this.instancesGroup,
    ];
    if (this.spacesGroup.visible) pickables.push(this.spacesGroup);
    if (this.clashesGroup.visible) pickables.push(this.clashesGroup);

    const hits = this.raycaster.intersectObjects(pickables, true);
    let pickedId: string | null = null;
    for (const hit of hits) {
      const entityId = this.findEntityId(hit.object);
      if (entityId) {
        pickedId = entityId;
        break;
      }
    }

    if (this.activePick?.kind === 'entity') {
      const pending = this.activePick;
      this.activePick = null;
      this.renderer.domElement.style.cursor = '';
      pending.resolve(pickedId);
      return;
    }

    this.callbacks.onSelectEntity(pickedId);
  };

  private findEntityId(obj: THREE.Object3D | null): string | null {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      const eid = cur.userData?.entityId;
      if (typeof eid === 'string' && eid.length > 0) {
        return eid;
      }
      cur = cur.parent;
    }
    return null;
  }

  private clearHighlights(): void {
    for (const item of this.highlightBackups) {
      const mat = item.material;
      if (
        item.emissiveHex !== null &&
        'emissive' in mat &&
        mat.emissive instanceof THREE.Color
      ) {
        mat.emissive.setHex(item.emissiveHex);
        if ('emissiveIntensity' in mat) {
          (mat as THREE.MeshStandardMaterial).emissiveIntensity =
            item.emissiveIntensity;
        }
      }
    }
    this.highlightBackups = [];
    this.disposeGroup(this.selectionBoxGroup);
  }

  private applySelectionHighlight(entityId: string | null): void {
    this.clearHighlights();
    if (!entityId) return;

    const combinedBox = new THREE.Box3();
    let found = false;

    const inspectGroup = (group: THREE.Group) => {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && this.findEntityId(obj) === entityId) {
          found = true;
          combinedBox.expandByObject(obj);
          const mats = Array.isArray(obj.material)
            ? obj.material
            : [obj.material];
          for (const mat of mats) {
            if (
              mat instanceof THREE.MeshStandardMaterial ||
              mat instanceof THREE.MeshPhysicalMaterial
            ) {
              this.highlightBackups.push({
                mesh: obj,
                material: mat,
                emissiveHex: mat.emissive.getHex(),
                emissiveIntensity: mat.emissiveIntensity,
              });
              mat.emissive.set('#38bdf8');
              mat.emissiveIntensity = 0.42;
            }
          }
        }
      });
    };

    inspectGroup(this.meshesGroup);
    inspectGroup(this.instancesGroup);
    inspectGroup(this.spacesGroup);

    if (found && !combinedBox.isEmpty()) {
      const helper = new THREE.Box3Helper(
        combinedBox,
        new THREE.Color('#38bdf8'),
      );
      this.selectionBoxGroup.add(helper);
    }
  }

  private computeEntityBox(entityId: string): THREE.Box3 | null {
    const box = new THREE.Box3();
    let found = false;
    const scan = (group: THREE.Group) => {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && this.findEntityId(obj) === entityId) {
          box.expandByObject(obj);
          found = true;
        }
      });
    };
    scan(this.meshesGroup);
    scan(this.instancesGroup);
    scan(this.spacesGroup);
    return found && !box.isEmpty() ? box : null;
  }

  private computeBounds(worldAabb: Aabb3 | null): THREE.Box3 | null {
    if (worldAabb) {
      return new THREE.Box3(
        new THREE.Vector3(worldAabb.min[0], worldAabb.min[1], worldAabb.min[2]),
        new THREE.Vector3(worldAabb.max[0], worldAabb.max[1], worldAabb.max[2]),
      );
    }
    return this.computeSceneMeshBox();
  }

  private computeSceneMeshBox(): THREE.Box3 | null {
    const box = new THREE.Box3();
    if (this.meshesGroup.children.length > 0) {
      box.expandByObject(this.meshesGroup);
    }
    if (this.instancesGroup.children.length > 0) {
      box.expandByObject(this.instancesGroup);
    }
    return box.isEmpty() ? null : box;
  }

  private disposeGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      if (!child) break;
      group.remove(child);
      child.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.Line ||
          obj instanceof THREE.LineSegments
        ) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material)
            ? obj.material
            : [obj.material];
          for (const mat of mats) {
            mat?.dispose();
          }
        }
      });
    }
  }
}
