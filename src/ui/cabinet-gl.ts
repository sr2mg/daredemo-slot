/**
 * パチスロ実機 A タイプ 3D 筐体シーン（Three.js × OpenCASCADE B-rep CAD GLB）。
 *
 * 設計:
 * - 静的シェル・額縁・中空下皿・払い出し口・コイン投入タワー・スピーカー枠・鍵穴は
 *   tools/cad/build-cabinet-cad.py（build123d / OpenCASCADE）で生成した水密 CAD GLB
 *   （src/ui/assets/cabinet-cad.glb）を読み込み、ノード名ごとに物理 PBR 素材を割り当てる。
 * - 動きと発光のある機構（3本のリールドラム・5ライン有効ラインランプ・スモーク埋込告知窓・
 *   7セグ/状態表示バイザー・凹面照光ストップボタン・前傾スタートレバー・MAX BET / 1-BET / 精算・
 *   バックライト下パネル・下皿の銀色メダル群）は cabinet-spec.ts の同一ミリ仕様座標で組む。
 * - DOM ボタン（data-testid・disabled・キーボード・読み上げ）は透明アンカーとして
 *   立体のボタン位置へリアルタイム投影する（'inspect' 自由鑑賞モード中のみドラッグ優先）。
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  HalfFloatType,
  HemisphereLight,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  Object3D,
  Path,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Quaternion,
  Scene,
  Shape,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  TorusGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { Material, Texture } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import cabinetCadUrl from './assets/cabinet-cad.glb?url';
import type { StatusLamps } from './cabinet-fx.js';
import {
  bindCadMaterials,
  createCabinetMaterials,
  createParlorEnvironment,
  PRISM_CROWN_IDLE,
  PRISM_SIDE_IDLE,
} from './cabinet-materials.js';
import {
  CABINET_SPEC,
  CAMERA_DISTANCE,
  CAMERA_MODES,
  CAMERA_RISE,
  FACE_HW,
  MM_PER_KOMA,
  PANEL_Z,
  PLAY_H,
  REEL_COUNT,
  REEL_GAP,
  REEL_WIDTH,
  VIEW_CENTER_Y,
  VIEW_H,
  VIEW_W,
  WINDOW_OUTER_HH,
  WINDOW_OUTER_HW,
  cabinetFovDeg,
  counterText,
  deckSurface,
  deckSurfaceMm,
  mm,
  paylineLampLit,
  reelSightDrop,
  reelX,
  sevenSegmentMask,
  validateCabinetZones,
} from './cabinet-spec.js';
import type { CabinetCameraMode, CabinetSpec, CabinetZoneSpec, SurfaceFrame } from './cabinet-spec.js';
import {
  DISPLAY_PX_H,
  DISPLAY_PX_W,
  createHaloTexture,
  createLabelTexture,
  createLowerPanelTexture,
  createNoticeGraphicTexture,
  createReelFaceplateTexture,
  drawDisplayVisor,
} from './cabinet-textures.js';
import type { DisplayVisorContent } from './cabinet-textures.js';
import { createReelDrum, drumApothem, LAMPS_ALL_ON } from './reel-gl.js';
import type { LampLevels, ReelDrum, SymbolLook } from './reel-gl.js';

// 既存テスト・外部参照との 100% 互換のため仕様定数・純関数をすべて再エクスポート
export {
  CABINET_SPEC,
  CAMERA_DISTANCE,
  CAMERA_MODES,
  CAMERA_RISE,
  MM_PER_KOMA,
  PLAY_H,
  REEL_COUNT,
  REEL_GAP,
  REEL_WIDTH,
  VIEW_CENTER_Y,
  VIEW_H,
  VIEW_W,
  cabinetFovDeg,
  counterText,
  deckSurface,
  deckSurfaceMm,
  mm,
  paylineLampLit,
  reelSightDrop,
  reelX,
  sevenSegmentMask,
  validateCabinetZones,
};
export type { CabinetCameraMode, CabinetSpec, CabinetZoneSpec, SurfaceFrame };

// ---------------------------------------------------------------------------
// 後段シェーダー（色相を保つ高輝度リミッタ＋高域通過ブルーム）

const BLOOM_THRESHOLD = 1.12;
const BLOOM_STRENGTH = 0.16;
const BLOOM_RADIUS = 0.4;
const HIGHLIGHT_CEILING = 2.0;

const CEILING_SHADER = {
  uniforms: { tDiffuse: { value: null }, uCeiling: { value: HIGHLIGHT_CEILING } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uCeiling;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float peak = max(texel.r, max(texel.g, texel.b));
      gl_FragColor = vec4(texel.rgb * min(1.0, uCeiling / max(peak, 1e-4)), texel.a);
    }
  `,
};

const BLOOM_HIGH_PASS = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float luminosityThreshold;
  varying vec2 vUv;
  void main() {
    vec3 color = texture2D(tDiffuse, vUv).rgb;
    float peak = max(color.r, max(color.g, color.b));
    gl_FragColor = vec4(color * (max(peak - luminosityThreshold, 0.0) / max(peak, 1e-4)), 1.0);
  }
`;

// ---------------------------------------------------------------------------
// 補助ジオメトリ

function roundedRect(path: Shape | Path, x: number, y: number, w: number, h: number, r: number) {
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y);
  path.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  path.lineTo(x + w, y + h - r);
  path.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  path.lineTo(x + r, y + h);
  path.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  path.lineTo(x, y + r);
  path.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
}

function projectUv(geometry: BufferGeometry, x0: number, y0: number, w: number, h: number) {
  const position = geometry.getAttribute('position');
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    uv[i * 2] = (position.getX(i) - x0) / w;
    uv[i * 2 + 1] = (position.getY(i) - y0) / h;
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
}

function onSurface(frame: SurfaceFrame, lift = 0): Group {
  const group = new Group();
  const n = new Vector3(...frame.normal);
  group.position.set(...frame.position).addScaledVector(n, lift);
  group.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), n);
  return group;
}

function placeholderArt(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 266;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(280, 133, 20, 280, 133, 320);
  g.addColorStop(0, '#5a1f6a');
  g.addColorStop(0.6, '#1c1440');
  g.addColorStop(1, '#07060f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 560, 266);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function displayKey(c: DisplayVisorContent): string {
  const l = c.lamps;
  return [
    counterText(c.credit, 5),
    counterText(c.win, 3),
    l.insert && c.blinkOn,
    l.start && c.blinkOn,
    l.betCount,
    l.replay,
    l.wait,
  ].join('|');
}

// ---------------------------------------------------------------------------
// 公開インタフェース

export type ControlId = 'bet' | 'lever' | 'stop0' | 'stop1' | 'stop2';

export interface CabinetState {
  credit: number;
  win: number;
  lamps: StatusLamps;
  notice: 'off' | 'on' | 'rainbow';
  betLit: boolean;
  leverLit: boolean;
  stopLit: readonly boolean[];
  flash: boolean | null;
  /** ボーナス消化中（クラウン・サイド電飾の祝祭脈動） */
  inBonus?: boolean;
  /** 下パネル消灯（確定フラッシュ暗転や演出時） */
  lowerPanelOff?: boolean;
}

export interface CabinetView {
  setStrips(strips: readonly (readonly string[])[]): void;
  setKoma(reel: number, koma: number): void;
  setReelLamps(reel: number, levels: LampLevels): void;
  setState(state: CabinetState): void;
  press(control: ControlId): void;
  setCameraMode(mode: CabinetCameraMode): void;
  /** デバッグ・多視点検証用: 任意の角度・距離へ即時移動 */
  setCameraPose(azimuthDeg: number, elevationDeg: number, distance: number, targetY?: number): void;
  /** CAD GLB の読み込みが完了しているか */
  isReady(): boolean;
  dispose(): void;
}

export interface CabinetOptions {
  lookOf: (symbol: string) => SymbolLook;
  panelImage: string | null;
  anchors: Partial<Record<ControlId, HTMLElement>>;
  maxPixelRatio?: number;
}

const BLINK_MS = 600;
const STOP_LIT = new Color(0x2878ff);
const STOP_IDLE = new Color(0x22080a);
const BET_LIT = new Color(0xff8418);
const NOTICE_ON = new Color(0xffbe2e);
const TRIM_FLASH = new Color(0xfff1c4);
const PAYLINE_COLORS: Record<number, Color> = {
  1: new Color(0xff4028),
  2: new Color(0xffb424),
  3: new Color(0x38d890),
};

export function createCabinetView(host: HTMLElement, options: CabinetOptions): CabinetView {
  const canvas = document.createElement('canvas');
  canvas.className = 'cabinet-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (error) {
    canvas.remove();
    throw error;
  }
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const maxPixelRatio = options.maxPixelRatio ?? 3;

  let disposed = false;
  let rafId = 0;
  let loopReady = false;
  let width = 0;
  let height = 0;
  let frames = 0;
  let blinkTimer = 0;

  const scene = new Scene();
  const parlorEnv = createParlorEnvironment(renderer);
  scene.environment = parlorEnv.texture;
  scene.environmentIntensity = 0.68;

  const camera = new PerspectiveCamera(cabinetFovDeg(), VIEW_W / VIEW_H, 2.5, 90);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = true;
  controls.minDistance = 7.5;
  controls.maxDistance = 38;
  controls.minAzimuthAngle = -Math.PI * 0.48;
  controls.maxAzimuthAngle = Math.PI * 0.48;
  controls.minPolarAngle = Math.PI * 0.16;
  controls.maxPolarAngle = Math.PI * 0.68;
  controls.enabled = false;

  const composerTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, composerTarget);
  composer.addPass(new RenderPass(scene, camera));
  const ceiling = new ShaderPass(CEILING_SHADER);
  composer.addPass(ceiling);
  const bloom = new UnrealBloomPass(new Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
  bloom.materialHighPassFilter.fragmentShader = BLOOM_HIGH_PASS;
  bloom.materialHighPassFilter.needsUpdate = true;
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const disposables: { dispose(): void }[] = [parlorEnv];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const mats = track(createCabinetMaterials());
  const haloTex = track(createHaloTexture());
  const haloMeshes = new Map<MeshBasicMaterial, Mesh>();

  const makeHalo = (size: number, parent: Object3D): MeshBasicMaterial => {
    const material = track(
      new MeshBasicMaterial({
        map: haloTex,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        opacity: 0,
      }),
    );
    const mesh = new Mesh(track(new PlaneGeometry(size, size)), material);
    mesh.renderOrder = 3;
    parent.add(mesh);
    haloMeshes.set(material, mesh);
    return material;
  };

  // --- 筐体シェルルート -----------------------------------------------------
  // shell の z=0 がリール帯の正面。コマ数で apothem が変わるので shell ごと前後させる
  const shell = new Group();
  scene.add(shell);

  const add = (geometry: BufferGeometry, material: Material, parent: Object3D = shell): Mesh => {
    const mesh = new Mesh(track(geometry), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const addScrew = (parent: Object3D, x: number, z: number, radius = mm(2.6)) => {
    const head = new Mesh(track(new CylinderGeometry(radius, radius * 1.06, mm(1.3), 18)), mats.screwMetal);
    head.position.set(x, mm(0.65), z);
    head.castShadow = true;
    parent.add(head);
    for (const turn of [0.35, 0.35 + Math.PI / 2]) {
      const groove = new Mesh(track(new PlaneGeometry(radius * 1.35, radius * 0.24)), mats.interiorBlack);
      groove.rotation.set(-Math.PI / 2, 0, turn);
      groove.position.set(x, mm(1.32), z);
      parent.add(groove);
    }
  };

  // --- Code-CAD GLB（OpenCASCADE 42 ノード）の読み込み ----------------------
  const cadGroup = new Group();
  shell.add(cadGroup);
  const cadGeometries: BufferGeometry[] = [];
  let cadLoaded = false;

  new GLTFLoader().load(
    cabinetCadUrl,
    (gltf) => {
      if (disposed) {
        gltf.scene.traverse((obj) => {
          const m = obj as Mesh;
          if (!m.isMesh) return;
          m.geometry.dispose();
          const list = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of list) mat.dispose();
        });
        return;
      }
      bindCadMaterials(gltf.scene, mats);
      gltf.scene.traverse((obj) => {
        const m = obj as Mesh;
        if (m.isMesh) cadGeometries.push(m.geometry);
      });
      cadGroup.add(gltf.scene);
      cadLoaded = true;
      renderer.shadowMap.needsUpdate = true;
      requestRender();
    },
    undefined,
    (err) => {
      console.warn('Failed to load CAD cabinet GLB:', err);
    },
  );

  // --- Zone 2: 上部バックライトパネル（panel.png 2.105:1 厳密収容） ---------
  const up = CABINET_SPEC.upperPanel;
  const artMaterial = track(new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  const setArt = (texture: Texture) => {
    artMaterial.map = texture;
    artMaterial.needsUpdate = true;
  };
  setArt(track(placeholderArt()));
  if (options.panelImage) {
    new TextureLoader().load(options.panelImage, (texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 8;
      setArt(track(texture));
      requestRender();
    });
  }
  const upperArt = add(new PlaneGeometry(mm(up.artWidth), mm(up.artHeight)), artMaterial);
  upperArt.position.set(0, mm(up.centerY), mm(up.frontZ));
  upperArt.castShadow = false;
  const upperGlass = add(new PlaneGeometry(mm(up.artWidth), mm(up.artHeight)), mats.antiGlareGlass);
  upperGlass.position.set(0, mm(up.centerY), mm(up.glassZ));
  upperGlass.castShadow = false;
  upperGlass.receiveShadow = false;

  // --- Zone 3: リール化粧フェイスプレート・窓ガラス・5 ラインランプ・告知窓 ---
  const rz = CABINET_SPEC.reelZone;
  {
    const y0 = mm(rz.yBot);
    const y1 = mm(rz.yTop);
    const shape = new Shape();
    roundedRect(shape, -FACE_HW, y0, 2 * FACE_HW, y1 - y0, mm(3.0));
    // リール窓穴（CAD クロム枠 z=25.5..30.6 の内縁に綺麗に隠れるサイズ）
    const windowHole = new Path();
    roundedRect(
      windowHole,
      -WINDOW_OUTER_HW,
      -WINDOW_OUTER_HH,
      2 * WINDOW_OUTER_HW,
      2 * WINDOW_OUTER_HH,
      mm(4.0),
    );
    shape.holes.push(windowHole);
    // 左下スモーク告知窓のくり抜き穴
    const nw = rz.noticeWindow;
    const noticeHole = new Path();
    roundedRect(
      noticeHole,
      mm(nw.x - nw.width / 2),
      mm(nw.y - nw.height / 2),
      mm(nw.width),
      mm(nw.height),
      mm(3.0),
    );
    shape.holes.push(noticeHole);

    const depth = mm(1.6);
    const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 8 });
    projectUv(geometry, -FACE_HW, y0, 2 * FACE_HW, y1 - y0);
    const faceMat = track(
      new MeshPhysicalMaterial({
        map: track(createReelFaceplateTexture()),
        roughness: 0.28,
        metalness: 0.2,
        clearcoat: 0.95,
        clearcoatRoughness: 0.07,
      }),
    );
    const faceplate = add(geometry, faceMat);
    faceplate.position.z = PANEL_Z - depth;
    faceplate.castShadow = false;
  }

  // リール奥の完全遮光背板（21 コマドラム半径 159.4mm より後ろへ逃がす）
  const reelBack = add(
    new PlaneGeometry(2 * WINDOW_OUTER_HW + mm(18), 2 * WINDOW_OUTER_HH + mm(18)),
    mats.interiorBlack,
  );
  reelBack.position.z = -mm(335);
  reelBack.castShadow = false;
  reelBack.receiveShadow = false;

  // リール窓ガラス（わずかに反射を足す保護アクリル）
  const windowGlass = add(
    new PlaneGeometry(2 * WINDOW_OUTER_HW, 2 * WINDOW_OUTER_HH),
    mats.antiGlareGlass,
  );
  windowGlass.position.z = mm(rz.glassZ);
  windowGlass.castShadow = false;
  windowGlass.receiveShadow = false;

  // 5 ライン有効ラインランプ（左右計 10 個のファセット宝石インジケータ）
  interface PaylineJewel {
    lineGroup: number;
    material: MeshPhysicalMaterial;
    color: Color;
  }
  const paylineJewels: PaylineJewel[] = [];
  const jewelGeom = track(new CylinderGeometry(mm(3.4), mm(4.2), mm(2.4), 8));
  jewelGeom.rotateX(Math.PI / 2);
  const collarGeom = track(new CylinderGeometry(mm(4.9), mm(5.1), mm(1.6), 16));
  collarGeom.rotateX(Math.PI / 2);
  rz.paylineYs.forEach((yMm, idx) => {
    const lineGroup = rz.paylineLineIndices[idx] ?? 1;
    const baseColor = PAYLINE_COLORS[lineGroup] ?? PAYLINE_COLORS[1]!;
    for (const side of [-1, 1]) {
      const cx = mm(side * rz.paylineX);
      const cy = mm(yMm);
      const collar = new Mesh(collarGeom, mats.darkAnodized);
      collar.position.set(cx, cy, PANEL_Z + mm(0.7));
      shell.add(collar);
      const jMat = track(
        new MeshPhysicalMaterial({
          color: baseColor.clone().multiplyScalar(0.18),
          roughness: 0.14,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
          emissive: baseColor.clone(),
          emissiveIntensity: 0.05,
        }),
      );
      const gem = new Mesh(jewelGeom, jMat);
      gem.position.set(cx, cy, PANEL_Z + mm(1.7));
      shell.add(gem);
      paylineJewels.push({ lineGroup, material: jMat, color: baseColor });
    }
  });

  // スモーク埋込告知窓（左下: 消灯時は漆黒スモーク、点灯時に CHANCE! が浮き上がる）
  const nw = rz.noticeWindow;
  const noticeBack = add(new PlaneGeometry(mm(nw.width), mm(nw.height)), mats.interiorBlack);
  noticeBack.position.set(mm(nw.x), mm(nw.y), mm(21.5));
  noticeBack.castShadow = false;
  const noticeGraphicTex = track(createNoticeGraphicTexture());
  const noticeGraphicMat = track(
    new MeshBasicMaterial({
      map: noticeGraphicTex,
      color: new Color(0xffffff),
      transparent: true,
      opacity: 0,
      toneMapped: false,
      depthWrite: false,
    }),
  );
  const noticeGraphic = add(new PlaneGeometry(mm(nw.width - 2.5), mm(nw.height - 2.5)), noticeGraphicMat);
  noticeGraphic.position.set(mm(nw.x), mm(nw.y), mm(24.8));
  noticeGraphic.renderOrder = 4;
  noticeGraphic.castShadow = false;
  noticeGraphic.receiveShadow = false;
  // スモークアクリル窓カバー（消灯時の深いツヤ黒。depthWrite を切って背後の CHANCE! グラフィックの深度棄却を防ぐ）
  const noticeSmokeMat = track(
    new MeshPhysicalMaterial({
      color: 0x060608,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    }),
  );
  const noticeSmoke = add(new PlaneGeometry(mm(nw.width), mm(nw.height)), noticeSmokeMat);
  noticeSmoke.position.set(mm(nw.x), mm(nw.y), mm(nw.frontZ + 0.3));
  noticeSmoke.renderOrder = 2;
  noticeSmoke.castShadow = false;
  noticeSmoke.receiveShadow = false;

  const noticeHalo = makeHalo(mm(86), shell);
  haloMeshes.get(noticeHalo)!.position.set(mm(nw.x), mm(nw.y), mm(nw.frontZ + 2.2));
  haloMeshes.get(noticeHalo)!.renderOrder = 1;
  const noticeLight = new PointLight(0xffb830, 0, mm(180), 1.6);
  noticeLight.position.set(mm(nw.x), mm(nw.y), mm(nw.frontZ + 14));
  shell.add(noticeLight);

  // リール窓からの漏れ光
  const windowGlow = new PointLight(0xfff0d8, 1.85, mm(175), 1.5);
  windowGlow.position.set(0, 0, PANEL_Z + mm(18));
  shell.add(windowGlow);

  // --- Zone 4: スモークアクリル状態＆7 セグ表示バイザー ---------------------
  const dv = CABINET_SPEC.displayVisor;
  const displayCanvas = document.createElement('canvas');
  displayCanvas.width = DISPLAY_PX_W;
  displayCanvas.height = DISPLAY_PX_H;
  const displayCtx = displayCanvas.getContext('2d')!;
  const displayTexture = track(new CanvasTexture(displayCanvas));
  displayTexture.colorSpace = SRGBColorSpace;
  displayTexture.anisotropy = 8;
  const displayMaterial = track(new MeshBasicMaterial({ map: displayTexture, toneMapped: false }));
  const displayMesh = add(new PlaneGeometry(mm(dv.width), mm(dv.height)), displayMaterial);
  displayMesh.position.set(0, mm(dv.centerY), mm(dv.frontZ));
  displayMesh.castShadow = false;
  const displayGlass = add(new PlaneGeometry(mm(dv.width), mm(dv.height)), mats.antiGlareGlass);
  displayGlass.position.set(0, mm(dv.centerY), mm(dv.frontZ + 0.7));
  displayGlass.castShadow = false;
  displayGlass.receiveShadow = false;

  // --- Zone 5: 操作部可動メカ（ストップ 3 基 / レバー / BET / 精算 / ビス） -
  const cd = CABINET_SPEC.controlDeck;

  // ストッププレート四隅の極小十字ビス（プレート上面は法線方向 +3.0 mm）
  {
    const plate = onSurface(deckSurfaceMm(cd.shelfB, cd.faceB, cd.stopPlate.s, 0), mm(3.0));
    shell.add(plate);
    const sxOff = mm(cd.stopPlate.width / 2 - 7.5);
    const szOff = mm(cd.stopPlate.depth / 2 - 7.0);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) addScrew(plate, sx * sxOff, sz * szOff, mm(2.1));
    }
  }

  interface Pressable {
    cap: Object3D;
    restY: number;
    travel: number;
  }
  const pressables: Partial<Record<ControlId, Pressable>> = {};
  const anchorTargets: Partial<Record<ControlId, { object: Object3D; halfW: number; halfH: number }>> = {};

  // ストップボタン 3 基（CAD 座: 法線方向 +2.2 mm, 直径 36 mm 内に Ø34 mm クロムカラーを格納）
  const stopMaterials: MeshPhysicalMaterial[] = [];
  const stopRingMaterials: MeshStandardMaterial[] = [];
  const stopHalos: MeshBasicMaterial[] = [];
  const stopBezelProfile = [
    new Vector2(mm(17.0), 0),
    new Vector2(mm(17.0), mm(1.8)),
    new Vector2(mm(16.2), mm(4.2)),
    new Vector2(mm(14.8), mm(5.6)),
    new Vector2(mm(13.5), mm(5.8)),
    new Vector2(mm(13.2), mm(4.2)),
    new Vector2(mm(13.2), 0),
  ];
  const stopCapProfile = [
    new Vector2(mm(12.8), 0),
    new Vector2(mm(12.8), mm(7.2)),
    new Vector2(mm(12.1), mm(9.0)),
    new Vector2(mm(10.8), mm(9.8)),
    new Vector2(mm(8.0), mm(9.4)),
    new Vector2(mm(4.0), mm(8.5)),
    new Vector2(0, mm(8.2)),
  ];
  cd.stopButtons.xs.forEach((xMm, reel) => {
    const button = onSurface(deckSurfaceMm(cd.shelfB, cd.faceB, cd.stopButtons.s, xMm), mm(2.2));
    shell.add(button);
    add(new LatheGeometry(stopBezelProfile, 56), mats.mirrorChrome, button);
    const ringMat = track(
      new MeshStandardMaterial({ color: 0x101218, roughness: 0.32, emissive: STOP_LIT, emissiveIntensity: 0 }),
    );
    stopRingMaterials.push(ringMat);
    const ring = add(new CylinderGeometry(mm(13.1), mm(13.1), mm(5.0), 48, 1, true), ringMat, button);
    ring.position.y = mm(2.6);
    ring.castShadow = false;
    const capMat = track(
      new MeshPhysicalMaterial({
        color: 0xbac3d0,
        roughness: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        emissive: STOP_IDLE.clone(),
        emissiveIntensity: 0.9,
        side: DoubleSide,
      }),
    );
    stopMaterials.push(capMat);
    const cap = add(new LatheGeometry(stopCapProfile, 56), capMat, button);
    cap.position.y = mm(3.2);
    const stopHalo = makeHalo(mm(66), button);
    haloMeshes.get(stopHalo)!.rotation.x = -Math.PI / 2;
    haloMeshes.get(stopHalo)!.position.y = mm(13.5);
    stopHalo.color.copy(STOP_LIT);
    stopHalos.push(stopHalo);
    const id = `stop${reel}` as ControlId;
    pressables[id] = { cap, restY: mm(3.2), travel: mm(3.4) };
    anchorTargets[id] = { object: cap, halfW: mm(21), halfH: mm(21) };
  });

  // スタートレバー（左端: タカデン JSL / LB-30 実機準拠。Ø30mm 玉・全突出長 約 42.5mm・水平 +13.6° 上向き）
  const leverRingMaterial = track(
    new MeshStandardMaterial({ color: 0x1c0f06, roughness: 0.28, emissive: BET_LIT, emissiveIntensity: 0 }),
  );
  const leverPivot = new Group();
  // デッキ前面法線（仰角 27.3°）から local +Z 方向へ +13.7° 倒し、ワールド基準で水平より +13.6° 上向きに構える
  const LEVER_REST = 0.24;
  {
    const lever = onSurface(deckSurfaceMm(cd.shelfB, cd.faceB, cd.lever.s, cd.lever.x), 0);
    shell.add(lever);
    const baseProfile = [
      new Vector2(mm(cd.lever.baseDiameter / 2), 0),
      new Vector2(mm(cd.lever.baseDiameter / 2), mm(1.4)),
      new Vector2(mm(15.2), mm(3.4)),
      new Vector2(mm(11.8), mm(4.4)),
      new Vector2(mm(10.0), mm(3.8)),
      new Vector2(mm(9.0), mm(1.2)),
    ];
    add(new LatheGeometry(baseProfile, 56), mats.mirrorChrome, lever);
    const ring = add(new TorusGeometry(mm(13.4), mm(1.0), 12, 56), leverRingMaterial, lever);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = mm(4.0);
    ring.castShadow = false;
    const bootProfile = [
      new Vector2(mm(9.0), mm(1.0)),
      new Vector2(mm(8.6), mm(2.8)),
      new Vector2(mm(6.8), mm(4.0)),
      new Vector2(mm(7.3), mm(5.2)),
      new Vector2(mm(5.4), mm(6.4)),
      new Vector2(mm(5.8), mm(7.3)),
      new Vector2(mm(4.4), mm(8.2)),
    ];
    const bootMat = track(
      new MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.85, metalness: 0, side: DoubleSide }),
    );
    add(new LatheGeometry(bootProfile, 40), bootMat, lever);
    leverPivot.position.y = mm(3.0);
    leverPivot.rotation.x = LEVER_REST;
    lever.add(leverPivot);
    // 太く短い実機クロムシャフト（直径 7.6〜8.6 mm、露出首長 約 5〜6 mm）
    add(new CylinderGeometry(mm(3.8), mm(4.3), mm(14.0), 28), mats.mirrorChrome, leverPivot).position.y = mm(10.0);
    add(new CylinderGeometry(mm(5.8), mm(4.4), mm(3.0), 28), mats.mirrorChrome, leverPivot).position.y = mm(15.5);
    const knobMat = track(
      new MeshPhysicalMaterial({
        color: 0x1c1d22,
        roughness: 0.14,
        metalness: 0.08,
        clearcoat: 1.0,
        clearcoatRoughness: 0.025,
      }),
    );
    const knob = add(new SphereGeometry(mm(cd.lever.knobDiameter / 2), 48, 32), knobMat, leverPivot);
    knob.scale.set(1, 0.96, 1);
    knob.position.y = mm(24.5);
    anchorTargets.lever = { object: knob, halfW: mm(19), halfH: mm(20) };

    const startTag = new Mesh(
      track(new PlaneGeometry(mm(26), mm(7.5))),
      track(
        new MeshBasicMaterial({
          map: track(createLabelTexture('START', 256, 72, '#cfd3dc', '800 50px "Arial Narrow", Arial, sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
    );
    startTag.rotation.x = -Math.PI / 2;
    startTag.position.set(0, mm(0.4), mm(23.0));
    lever.add(startTag);
  }

  // MAX BET（大型照光） + 1-BET（小型照光） + 精算（クロム） + 投入口 LED（上段棚 +0 mm）
  const betMaterial = track(
    new MeshPhysicalMaterial({
      color: 0xc98444,
      roughness: 0.22,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissive: BET_LIT.clone(),
      emissiveIntensity: 0,
    }),
  );
  const oneBetMaterial = track(
    new MeshPhysicalMaterial({
      color: 0xb67b42,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: BET_LIT.clone(),
      emissiveIntensity: 0.08,
    }),
  );
  let betHalo: MeshBasicMaterial;
  {
    // MAX BET
    const mb = cd.maxBet;
    const bet = onSurface(deckSurfaceMm(cd.shelfA, cd.shelfB, mb.s, mb.x), 0);
    shell.add(bet);
    add(new RoundedBoxGeometry(mm(mb.width), mm(4.8), mm(mb.depth), 3, mm(2.0)), mats.mirrorChrome, bet).position.y =
      mm(2.4);
    const cap = add(
      new RoundedBoxGeometry(mm(mb.width - 8), mm(9.0), mm(mb.depth - 7), 4, mm(3.2)),
      betMaterial,
      bet,
    );
    cap.position.y = mm(6.8);
    const mbLabel = add(
      new PlaneGeometry(mm(mb.width - 14), mm(mb.depth - 12)),
      track(
        new MeshBasicMaterial({
          map: track(createLabelTexture('MAX BET', 512, 160, '#1c0c02', '900 92px "Arial Narrow", Arial, sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
      cap,
    );
    mbLabel.rotation.x = -Math.PI / 2;
    mbLabel.position.y = mm(4.6);
    mbLabel.castShadow = false;
    mbLabel.receiveShadow = false;
    betHalo = makeHalo(mm(88), bet);
    haloMeshes.get(betHalo)!.rotation.x = -Math.PI / 2;
    haloMeshes.get(betHalo)!.position.y = mm(13.5);
    betHalo.color.copy(BET_LIT);
    pressables.bet = { cap, restY: mm(6.8), travel: mm(2.8) };
    anchorTargets.bet = { object: cap, halfW: mm(30), halfH: mm(16) };

    // 1-BET
    const ob = cd.oneBet;
    const oneBet = onSurface(deckSurfaceMm(cd.shelfA, cd.shelfB, ob.s, ob.x), 0);
    shell.add(oneBet);
    add(new RoundedBoxGeometry(mm(ob.width), mm(4.4), mm(ob.depth), 3, mm(1.8)), mats.satinChrome, oneBet).position.y =
      mm(2.2);
    const obCap = add(
      new RoundedBoxGeometry(mm(ob.width - 6), mm(8.0), mm(ob.depth - 6), 3, mm(2.5)),
      oneBetMaterial,
      oneBet,
    );
    obCap.position.y = mm(6.0);
    const obLabel = add(
      new PlaneGeometry(mm(ob.width - 8), mm(ob.depth - 10)),
      track(
        new MeshBasicMaterial({
          map: track(createLabelTexture('1 BET', 256, 128, '#1a0c02', '900 72px "Arial Narrow", Arial, sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
      obCap,
    );
    obLabel.rotation.x = -Math.PI / 2;
    obLabel.position.y = mm(4.1);
    obLabel.castShadow = false;

    // 精算（PAYOUT）小型丸ボタン
    const pb = cd.payoutBtn;
    const payout = onSurface(deckSurfaceMm(cd.shelfA, cd.shelfB, pb.s, pb.x), 0);
    shell.add(payout);
    add(
      new CylinderGeometry(mm(pb.diameter / 2), mm(pb.diameter / 2 + 1.2), mm(4.4), 32),
      mats.mirrorChrome,
      payout,
    ).position.y = mm(2.2);
    add(
      new CylinderGeometry(mm(pb.diameter / 2 - 2.2), mm(pb.diameter / 2 - 2.0), mm(6.2), 32),
      mats.satinChrome,
      payout,
    ).position.y = mm(3.6);
    const pLabel = new Mesh(
      track(new PlaneGeometry(mm(14), mm(6.5))),
      track(
        new MeshBasicMaterial({
          map: track(createLabelTexture('精算', 192, 96, '#cfd4de', '800 58px "Hiragino Kaku Gothic ProN", sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
    );
    pLabel.rotation.x = -Math.PI / 2;
    pLabel.position.set(0, mm(0.4), mm(14.5));
    payout.add(pLabel);
  }

  // コイン投入口インジケータ LED（投入口タワー左脇に配置、INSERT 点滅連動）
  const coinLedMat = track(
    new MeshStandardMaterial({
      color: 0x0b1f14,
      roughness: 0.25,
      emissive: new Color(0x36e67a),
      emissiveIntensity: 0,
    }),
  );
  {
    const slotLed = onSurface(deckSurfaceMm(cd.shelfA, cd.shelfB, cd.coinSlot.s, cd.coinSlot.x - 27), mm(1.4));
    shell.add(slotLed);
    const ledBar = add(new RoundedBoxGeometry(mm(3.6), mm(2.4), mm(16.0), 2, mm(0.8)), coinLedMat, slotLed);
    ledBar.castShadow = false;
  }

  // --- Zone 6: バックライト下パネル（オリジナル配当表＋消灯・点滅演出） ----
  const lp = CABINET_SPEC.lowerPanel;
  const lowerTex = track(createLowerPanelTexture(() => requestRender()));
  const lowerPanelMat = track(
    new MeshStandardMaterial({
      color: 0x262834,
      map: lowerTex,
      emissive: new Color(0xffffff),
      emissiveMap: lowerTex,
      emissiveIntensity: 0.92,
      roughness: 0.25,
      metalness: 0.05,
    }),
  );
  const lowerPanelMesh = add(new PlaneGeometry(mm(lp.width), mm(lp.height)), lowerPanelMat);
  lowerPanelMesh.position.set(0, mm(lp.centerY), mm(lp.frontZ));
  lowerPanelMesh.castShadow = false;
  const lowerGlass = add(new PlaneGeometry(mm(lp.width), mm(lp.height)), mats.antiGlareGlass);
  lowerGlass.position.set(0, mm(lp.centerY), mm(lp.glassZ));
  lowerGlass.castShadow = false;
  lowerGlass.receiveShadow = false;

  // --- Zone 7: 下皿内部の銀色 3D パチスロメダル群（InstancedMesh） ----------
  {
    const tr = CABINET_SPEC.lowerTray;
    const med = tr.medal;
    const medalGeom = track(new CylinderGeometry(mm(med.diameter / 2), mm(med.diameter / 2), mm(med.thickness), 28));
    // 安全配置座標（床 y=-444 mm、|x|<=114, z in [56, 94]、樋 |x|<=28.2 & z<=58.3 を厳密回避）
    const placements: readonly [number, number, number, number, number][] = [
      // [xMm, zMm, stackLayer, tiltX, tiltZ]
      [-92, 62, 0, 0.0, 0.0],
      [-70, 56, 0, 0.0, 0.0],
      [-80, 78, 0, 0.0, 0.0],
      [-55, 76, 0, 0.0, 0.0],
      [-46, 94, 0, 0.0, 0.0],
      [-20, 82, 0, 0.0, 0.0],
      [4, 86, 0, 0.0, 0.0],
      [26, 80, 0, 0.0, 0.0],
      [48, 72, 0, 0.0, 0.0],
      [68, 58, 0, 0.0, 0.0],
      [88, 66, 0, 0.0, 0.0],
      [76, 88, 0, 0.0, 0.0],
      [54, 94, 0, 0.0, 0.0],
      [-104, 84, 0, 0.0, 0.0],
      // 2 段目（重なり・わずかな傾きで本物の光沢ランダム性を演出）
      [-82, 66, 1, 0.05, -0.06],
      [-64, 70, 1, -0.04, 0.07],
      [-10, 86, 1, 0.06, 0.03],
      [18, 84, 1, -0.05, -0.04],
      [60, 70, 1, 0.04, -0.06],
      [80, 74, 1, -0.06, 0.05],
    ];
    const inst = new InstancedMesh(medalGeom, mats.medalSilver, placements.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    const m4 = new Matrix4();
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3(1, 1, 1);
    const baseY = tr.floorInnerY + med.thickness * 0.52;
    placements.forEach(([xMm, zMm, layer, rx, rzTilt], i) => {
      pos.set(mm(xMm), mm(baseY + layer * med.thickness * 1.04), mm(zMm));
      quat.setFromAxisAngle(new Vector3(1, 0, 0), rx).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rzTilt));
      m4.compose(pos, quat, scl);
      inst.setMatrixAt(i, m4);
    });
    inst.instanceMatrix.needsUpdate = true;
    shell.add(inst);
    // 下皿内部だけをごく局所的に照らす補助光（下パネルに光斑が映り込まない距離・高さに留める）
    const trayLight = new PointLight(0xeaf2ff, 2.4, mm(135), 1.6);
    trayLight.position.set(mm(20), mm(tr.frontRimTopY + 14), mm(tr.innerFrontZ - 14));
    shell.add(trayLight);
  }

  // --- リールドラム 3 本 ---------------------------------------------------
  const drums: ReelDrum[] = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const drum = createReelDrum({ lookOf: options.lookOf, width: REEL_WIDTH, onChange: () => requestRender() });
    drum.object.position.set(reelX(reel), -reelSightDrop(), 0);
    scene.add(drum.object);
    drums.push(drum);
  }

  // --- 光源 -----------------------------------------------------------------
  scene.add(new HemisphereLight(0xf6f8ff, 0x3b4052, 0.58));
  const key = new DirectionalLight(0xfff4e4, 1.38);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -7.5;
  key.shadow.camera.right = 7.5;
  key.shadow.camera.top = 10.5;
  key.shadow.camera.bottom = -12.5;
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 65;
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 4;
  scene.add(key);
  scene.add(key.target);

  const rim = new DirectionalLight(0xcce0ff, 0.48);
  scene.add(rim);
  scene.add(rim.target);

  // --- 状態＆カメラ制御 -----------------------------------------------------
  let cameraMode: CabinetCameraMode = 'full';
  let state: CabinetState = {
    credit: 0,
    win: 0,
    lamps: { insert: false, betCount: 0, replay: false, start: false, wait: false },
    notice: 'off',
    betLit: false,
    leverLit: false,
    stopLit: [false, false, false],
    flash: null,
  };
  let lastDisplayKey = '';
  const animations = new Map<string, (now: number) => boolean>();

  const blinkOnAt = (now: number) => Math.floor(now / BLINK_MS) % 2 === 0;

  const targetZ = () => (frames > 0 ? drumApothem(frames) : 3.16) + PANEL_Z;

  const cameraGoalsFor = (mode: 'full' | 'play'): { pos: Vector3; look: Vector3 } => {
    const tz = targetZ();
    if (mode === 'play') {
      const c = CABINET_SPEC.camera;
      return {
        pos: new Vector3(0, c.playZoomCenterY + c.playZoomRise + 0.5, tz + c.playZoomDistance + 2.8),
        look: new Vector3(0, c.playZoomCenterY + 0.25, tz + mm(28)),
      };
    }
    return {
      pos: new Vector3(0, VIEW_CENTER_Y + CAMERA_RISE, tz + CAMERA_DISTANCE),
      look: new Vector3(0, VIEW_CENTER_Y, tz),
    };
  };

  const applyLayout = () => {
    const apothem = frames > 0 ? drumApothem(frames) : 3.16;
    shell.position.z = apothem;
    const tz = apothem + PANEL_Z;
    if (cameraMode !== 'inspect') {
      const goal = cameraGoalsFor(cameraMode);
      camera.position.copy(goal.pos);
      camera.lookAt(goal.look);
      controls.target.copy(goal.look);
    }
    key.position.set(-5.8, 14.5, tz + 17);
    key.target.position.set(0, -2.5, tz);
    key.target.updateMatrixWorld();
    rim.position.set(8.5, 6.5, tz + 13);
    rim.target.position.set(0, -1.5, tz);
    rim.target.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    renderer.shadowMap.needsUpdate = true;
  };

  const placeAnchors = () => {
    if (width === 0 || height === 0) return;
    camera.updateMatrixWorld();
    const center = new Vector3();
    const edge = new Vector3();
    for (const id of Object.keys(anchorTargets) as ControlId[]) {
      const element = options.anchors[id];
      const target = anchorTargets[id];
      if (!element || !target) continue;
      target.object.getWorldPosition(center);
      edge.copy(center);
      edge.x += 1;
      center.project(camera);
      edge.project(camera);
      const cx = ((center.x + 1) / 2) * width;
      const cy = ((1 - center.y) / 2) * height;
      const pxPerKoma = Math.abs(edge.x - center.x) * 0.5 * width;
      const hw = target.halfW * pxPerKoma;
      const hh = target.halfH * pxPerKoma;
      element.style.left = `${cx - hw}px`;
      element.style.top = `${cy - hh}px`;
      element.style.width = `${hw * 2}px`;
      element.style.height = `${hh * 2}px`;
    }
  };

  const applySize = () => {
    const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), maxPixelRatio, 4096 / Math.max(width, height));
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(ratio);
    composer.setSize(width, height);
    camera.aspect = width / height;
    const baseFovRad = (cabinetFovDeg() * Math.PI) / 180;
    const targetAspect = VIEW_W / VIEW_H;
    // 縦長の画面では横幅基準に FOV を広げて左右が切れないようにし、横長ステージでは全幅を自由鑑賞へ開放
    const vFovRad =
      camera.aspect < targetAspect
        ? 2 * Math.atan(Math.tan(baseFovRad / 2) * (targetAspect / camera.aspect))
        : baseFovRad;
    camera.fov = (vFovRad * 180) / Math.PI;
    camera.updateProjectionMatrix();
    placeAnchors();
  };

  const onControlsChange = () => {
    if (cameraMode === 'inspect') requestRender();
  };
  controls.addEventListener('change', onControlsChange);

  const applyState = (now: number) => {
    const blink = blinkOnAt(now);
    const content: DisplayVisorContent = {
      credit: state.credit,
      win: state.win,
      lamps: state.lamps,
      blinkOn: blink,
    };
    const nextKey = displayKey(content);
    if (nextKey !== lastDisplayKey) {
      lastDisplayKey = nextKey;
      drawDisplayVisor(displayCtx, content);
      displayTexture.needsUpdate = true;
    }

    // ストップボタン照光（青＝押下可、深紅＝待機/停止済）
    stopMaterials.forEach((material, reel) => {
      const lit = state.stopLit[reel] === true;
      material.emissive.copy(lit ? STOP_LIT : STOP_IDLE);
      material.emissiveIntensity = lit ? 1.65 : 0.85;
      stopRingMaterials[reel]!.emissiveIntensity = lit ? 2.8 : 0.0;
      stopHalos[reel]!.opacity = lit ? 0.48 : 0;
    });

    // MAX BET / 1-BET / レバーリング / コイン投入口 LED
    const betLevel = state.betLit ? (blink ? 1.85 : 0.85) : 0.06;
    betMaterial.emissiveIntensity = betLevel;
    betHalo.opacity = state.betLit ? betLevel * 0.2 : 0;
    oneBetMaterial.emissiveIntensity = state.lamps.betCount === 1 ? 1.5 : state.betLit ? 0.35 : 0.06;
    leverRingMaterial.emissiveIntensity = state.leverLit ? 2.2 : 0.08;
    coinLedMat.emissiveIntensity = state.lamps.insert && blink ? 2.6 : 0.08;

    // 5 ライン有効ラインランプ
    for (const jewel of paylineJewels) {
      const lit = paylineLampLit(jewel.lineGroup, state.lamps.betCount);
      jewel.material.emissiveIntensity = lit ? 2.1 : 0.04;
    }

    // スモーク埋込告知窓（CHANCE!）＋動的バウンス光
    if (state.notice === 'off') {
      noticeGraphicMat.opacity = 0;
      noticeSmoke.visible = true;
      noticeSmokeMat.opacity = 0.94;
      noticeHalo.opacity = 0;
      noticeLight.intensity = 0;
    } else {
      const pulse = 0.88 + 0.12 * Math.sin(now / 170);
      noticeGraphicMat.opacity = 1.0;
      noticeSmoke.visible = false;
      if (state.notice === 'rainbow') {
        const hue = (now / 1200) % 1;
        noticeGraphicMat.color.setHSL(hue, 0.85, 0.72);
        noticeHalo.color.setHSL(hue, 1.0, 0.58);
        noticeLight.color.setHSL(hue, 1.0, 0.55);
      } else {
        noticeGraphicMat.color.setRGB(1.18 * pulse, 1.12 * pulse, 1.02 * pulse);
        noticeHalo.color.copy(NOTICE_ON);
        noticeLight.color.copy(NOTICE_ON);
      }
      noticeHalo.opacity = 0.22 * pulse;
      noticeLight.intensity = 1.9 * pulse;
    }

    // クラウン＆サイドプリズム電飾 + バックライト下パネル消灯演出
    if (state.flash !== null) {
      const level = state.flash ? 3.2 : 0.04;
      mats.prismCrown.emissive.copy(TRIM_FLASH);
      mats.prismCrown.emissiveIntensity = level;
      mats.prismSide.emissive.copy(TRIM_FLASH);
      mats.prismSide.emissiveIntensity = level;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : state.flash ? 1.35 : 0.12;
    } else if (state.inBonus) {
      const wave = 0.5 + 0.5 * Math.sin(now / 220);
      mats.prismCrown.emissive.setHSL((0.02 + 0.12 * wave) % 1, 0.92, 0.5);
      mats.prismCrown.emissiveIntensity = 1.0 + 0.75 * wave;
      mats.prismSide.emissive.setHSL((0.58 + 0.35 * (1 - wave)) % 1, 0.92, 0.52);
      mats.prismSide.emissiveIntensity = 1.1 + 0.7 * (1 - wave);
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : 1.02 + 0.12 * wave;
    } else {
      mats.prismCrown.emissive.copy(PRISM_CROWN_IDLE);
      mats.prismCrown.emissiveIntensity = 0.52;
      mats.prismSide.emissive.copy(PRISM_SIDE_IDLE);
      mats.prismSide.emissiveIntensity = 0.72;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : 0.9;
    }
  };

  const frame = (now: number) => {
    rafId = 0;
    if (disposed || width === 0 || height === 0) return;
    let cameraMoved = false;
    for (const [id, step] of animations) {
      if (id === 'camera') cameraMoved = true;
      if (step(now)) animations.delete(id);
    }
    if (cameraMode === 'inspect') {
      controls.update();
    } else if (cameraMoved) {
      placeAnchors();
    }
    applyState(now);
    composer.render();

    if (animations.size > 0 || state.notice !== 'off' || state.inBonus) {
      requestRender();
    } else if (state.lamps.insert || state.lamps.start || state.betLit) {
      window.clearTimeout(blinkTimer);
      blinkTimer = window.setTimeout(requestRender, BLINK_MS - (now % BLINK_MS) + 1);
    }
  };

  function requestRender() {
    if (disposed || !loopReady || rafId !== 0) return;
    rafId = window.requestAnimationFrame(frame);
  }

  const resizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect) return;
    width = rect.width;
    height = rect.height;
    if (width === 0 || height === 0) return;
    applySize();
    requestRender();
  });
  resizeObserver.observe(host);

  const onWindowResize = () => {
    if (width === 0 || height === 0) return;
    applySize();
    requestRender();
  };
  window.addEventListener('resize', onWindowResize);

  const onContextLost = (event: Event) => event.preventDefault();
  const onContextRestored = () => {
    renderer.shadowMap.needsUpdate = true;
    requestRender();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  applyLayout();
  loopReady = true;
  requestRender();

  return {
    setStrips(strips) {
      if (disposed) return;
      const nextFrames = strips[0]?.length ?? 0;
      drums.forEach((drum, reel) => {
        const strip = strips[reel];
        if (strip) drum.setStrip(strip);
      });
      if (nextFrames !== frames) {
        frames = nextFrames;
        applyLayout();
        placeAnchors();
      }
      requestRender();
    },
    setKoma(reel, koma) {
      drums[reel]?.setKoma(koma);
    },
    setReelLamps(reel, levels) {
      drums[reel]?.setLamps(levels ?? LAMPS_ALL_ON);
    },
    setState(next) {
      state = next;
      requestRender();
    },
    setCameraMode(mode) {
      if (disposed || mode === cameraMode) return;
      cameraMode = mode;
      controls.enabled = mode === 'inspect';
      if (mode === 'inspect') {
        animations.delete('camera');
        controls.target.set(0, VIEW_CENTER_Y, targetZ());
        controls.update();
        requestRender();
        return;
      }
      const fromPos = camera.position.clone();
      const fromLook = controls.target.clone();
      const goal = cameraGoalsFor(mode);
      const start = performance.now();
      const duration = 360;
      animations.set('camera', (now) => {
        const t = Math.min(1, (now - start) / duration);
        const ease = 1 - (1 - t) ** 3;
        camera.position.lerpVectors(fromPos, goal.pos, ease);
        controls.target.lerpVectors(fromLook, goal.look, ease);
        camera.lookAt(controls.target);
        return t >= 1;
      });
      requestRender();
    },
    setCameraPose(azimuthDeg, elevationDeg, distance, targetY = VIEW_CENTER_Y) {
      if (disposed) return;
      animations.delete('camera');
      const tz = targetZ();
      const az = (azimuthDeg * Math.PI) / 180;
      const el = (elevationDeg * Math.PI) / 180;
      const horiz = distance * Math.cos(el);
      const y = targetY + distance * Math.sin(el);
      const x = horiz * Math.sin(az);
      const z = tz + horiz * Math.cos(az);
      camera.position.set(x, y, z);
      controls.target.set(0, targetY, tz);
      camera.lookAt(controls.target);
      if (cameraMode !== 'inspect') placeAnchors();
      requestRender();
    },
    isReady() {
      return cadLoaded;
    },
    press(control) {
      if (disposed) return;
      const start = performance.now();
      if (control === 'lever') {
        const duration = 400;
        animations.set(control, (now) => {
          const t = Math.min(1, (now - start) / duration);
          const down =
            t < 0.22
              ? Math.sin((t / 0.22) * (Math.PI / 2))
              : Math.exp(-(t - 0.22) * 7.5) * Math.cos((t - 0.22) * 11.5);
          leverPivot.rotation.x = LEVER_REST + 0.32 * down * (t < 1 ? 1 : 0);
          renderer.shadowMap.needsUpdate = true;
          return t >= 1;
        });
      } else {
        const target = pressables[control];
        if (!target) return;
        const duration = 145;
        animations.set(control, (now) => {
          const t = Math.min(1, (now - start) / duration);
          target.cap.position.y = target.restY - target.travel * Math.sin(Math.PI * t);
          renderer.shadowMap.needsUpdate = true;
          return t >= 1;
        });
      }
      requestRender();
    },
    dispose() {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(blinkTimer);
      resizeObserver.disconnect();
      window.removeEventListener('resize', onWindowResize);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      controls.removeEventListener('change', onControlsChange);
      controls.dispose();
      for (const drum of drums) drum.dispose();
      for (const g of cadGeometries) g.dispose();
      for (const item of disposables) item.dispose();
      bloom.dispose();
      ceiling.dispose();
      composer.dispose();
      composerTarget.dispose();
      renderer.forceContextLoss();
      renderer.dispose();
      canvas.remove();
    },
  };
}
