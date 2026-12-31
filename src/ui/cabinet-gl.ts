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
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import cabinetCadUrl from './assets/cabinet-cad.glb?url';
import type { StatusLamps } from './cabinet-fx.js';

// Meshopt WASM デコーダをモジュール評価時に先行起動して GLB 復元の待ち時間を隠す
void MeshoptDecoder.ready;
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
  createSpecPlateTexture,
  createStopCoreEmissiveMap,
  drawDisplayVisor,
} from './cabinet-textures.js';
import type { DisplayVisorContent } from './cabinet-textures.js';
import { createDotLcdUnit } from './dot-lcd.js';
import type { DotLcdCustomRenderer, DotLcdInput, DotLcdMode } from './dot-lcd.js';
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
export type { CabinetCameraMode, CabinetSpec, CabinetZoneSpec, DotLcdCustomRenderer, DotLcdInput, DotLcdMode, SurfaceFrame };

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

export type ControlId = 'bet' | 'oneBet' | 'lever' | 'stop0' | 'stop1' | 'stop2';

export interface CabinetState {
  credit: number;
  win: number;
  lamps: StatusLamps;
  notice: 'off' | 'on' | 'rainbow';
  betLit: boolean;
  oneBetLit?: boolean;
  leverLit: boolean;
  stopLit: readonly boolean[];
  flash: boolean | null;
  /** ボーナス消化中（クラウン・サイド電飾の祝祭脈動） */
  inBonus?: boolean;
  /** 下パネル消灯（確定フラッシュ暗転や演出時） */
  lowerPanelOff?: boolean;
  /** 64×18 ドット液晶の表示指示（未指定時は idle 表示） */
  dot?: DotLcdInput;
}

export interface CabinetView {
  setStrips(strips: readonly (readonly string[])[]): void;
  setKoma(reel: number, koma: number): void;
  setReelLamps(reel: number, levels: LampLevels): void;
  setState(state: CabinetState): void;
  press(control: ControlId): void;
  setCameraMode(mode: CabinetCameraMode): void;
  /** 将来の独自アニメーション演出を 64×18 ドット液晶へ差し込む */
  setDotRenderer(fn: DotLcdCustomRenderer | null): void;
  /** 64×18 の生インデックスバッファ（0〜7）をドット液晶へ直接表示 */
  setDotFrame(pixels: Uint8Array | null): void;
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
  let disposed = false;
  let sceneReady = false;
  let pendingGltf: Group | null = null;
  let pendingPanelTexture: Texture | null = null;
  let applyCadScene: ((gltfScene: Group) => void) | null = null;
  let applyPanelTexture: ((texture: Texture) => void) | null = null;

  // ウォーターフォール解消: WebGLRenderer / PMREM / 手続き PBR 生成より先に
  // CAD GLB と上部パネル画像のネットワーク取得を開始する
  const gltfLoader = new GLTFLoader();
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);
  gltfLoader.load(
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
      if (sceneReady && applyCadScene) applyCadScene(gltf.scene);
      else pendingGltf = gltf.scene;
    },
    undefined,
    (err) => {
      console.warn('Failed to load CAD cabinet GLB:', err);
    },
  );

  if (options.panelImage) {
    new TextureLoader().load(options.panelImage, (texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 8;
      if (sceneReady && applyPanelTexture) applyPanelTexture(texture);
      else pendingPanelTexture = texture;
    });
  }

  const canvas = document.createElement('canvas');
  canvas.className = 'cabinet-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (error) {
    disposed = true;
    canvas.remove();
    throw error;
  }
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const isMobileGpu =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(pointer: coarse)').matches === true ||
      Math.min(window.innerWidth || 9999, window.innerHeight || 9999) <= 600);
  const maxPixelRatio = options.maxPixelRatio ?? (isMobileGpu ? 2 : 3);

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
  canvas.style.touchAction = 'pan-y';

  const composerTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: isMobileGpu ? 2 : 4 });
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

  // --- Code-CAD GLB（OpenCASCADE 55 ノード）の適用ハンドラ ------------------
  const cadGroup = new Group();
  shell.add(cadGroup);
  const cadGeometries: BufferGeometry[] = [];
  let cadLoaded = false;

  applyCadScene = (gltfScene: Group) => {
    bindCadMaterials(gltfScene, mats);
    gltfScene.traverse((obj) => {
      const m = obj as Mesh;
      if (m.isMesh) cadGeometries.push(m.geometry);
    });
    cadGroup.add(gltfScene);
    cadLoaded = true;
    renderer.shadowMap.needsUpdate = true;
    requestRender();
  };

  // --- Zone 2: 上部バックライトパネル（panel.webp 2.105:1 厳密収容） ---------
  const up = CABINET_SPEC.upperPanel;
  const artMaterial = track(new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  const setArt = (texture: Texture) => {
    artMaterial.map = texture;
    artMaterial.needsUpdate = true;
  };
  setArt(track(placeholderArt()));
  applyPanelTexture = (texture: Texture) => {
    setArt(track(texture));
    requestRender();
  };
  const upperArt = add(new PlaneGeometry(mm(up.artWidth), mm(up.artHeight)), artMaterial);
  upperArt.position.set(0, mm(up.centerY), mm(up.frontZ));
  upperArt.castShadow = false;
  const upperGlass = add(new PlaneGeometry(mm(up.artWidth), mm(up.artHeight)), mats.antiGlareGlass);
  upperGlass.position.set(0, mm(up.centerY), mm(up.glassZ));
  upperGlass.castShadow = false;
  upperGlass.receiveShadow = false;

  // --- Zone 2.5: 64×18 ドットマトリクス液晶ユニット -------------------------
  const lcdSpec = CABINET_SPEC.dotLcdBay;
  const dotLcd = track(createDotLcdUnit());
  const dotScreenMat = track(new MeshBasicMaterial({ map: dotLcd.texture, toneMapped: false }));
  const dotScreen = add(new PlaneGeometry(mm(lcdSpec.lcdWidth), mm(lcdSpec.lcdHeight)), dotScreenMat);
  dotScreen.position.set(0, mm(lcdSpec.centerY), mm(lcdSpec.screenZ));
  dotScreen.castShadow = false;
  // フード開口 138.58 × 40.58 mm に隙間なく収まるスモーク保護ガラス
  const dotGlass = add(
    new PlaneGeometry(mm(lcdSpec.lcdWidth + 2.4), mm(lcdSpec.lcdHeight + 2.4)),
    mats.antiGlareGlass,
  );
  dotGlass.position.set(0, mm(lcdSpec.centerY), mm(lcdSpec.glassZ));
  dotGlass.castShadow = false;
  dotGlass.receiveShadow = false;
  const dotBounce = new PointLight(0xffb448, 0.72, mm(95), 1.8);
  dotBounce.position.set(0, mm(lcdSpec.centerY), mm(lcdSpec.hoodFrontZ + 1.5));
  shell.add(dotBounce);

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

  // 化粧板四隅と表示バイザー両脇の極小十字ビス
  {
    const faceScrews = new Group();
    faceScrews.rotation.x = Math.PI / 2;
    faceScrews.position.z = PANEL_Z;
    shell.add(faceScrews);
    for (const sx of [-1, 1]) {
      addScrew(faceScrews, sx * mm(196), -mm(rz.yTop - 7), mm(1.8));
      addScrew(faceScrews, sx * mm(196), -mm(rz.yBot + 7), mm(1.8));
      addScrew(faceScrews, sx * mm(198), -mm(CABINET_SPEC.displayVisor.centerY), mm(1.8));
    }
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

  // ストップボタン 3 基（CAD 座: 法線方向 +2.2 mm, 直径 36 mm 内に Ø34 mm クロムカラー＋集光コア）
  const stopCoreTex = track(createStopCoreEmissiveMap());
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
  const projectPlanarRadialUv = (geom: BufferGeometry, diameter: number) => {
    const pos = geom.getAttribute('position');
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = pos.getX(i) / diameter + 0.5;
      uv[i * 2 + 1] = pos.getZ(i) / diameter + 0.5;
    }
    geom.setAttribute('uv', new BufferAttribute(uv, 2));
  };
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
        emissiveMap: stopCoreTex,
        emissiveIntensity: 0.9,
        side: DoubleSide,
      }),
    );
    stopMaterials.push(capMat);
    const capGeom = new LatheGeometry(stopCapProfile, 56);
    projectPlanarRadialUv(capGeom, mm(25.6));
    const cap = add(capGeom, capMat, button);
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
    pressables.oneBet = { cap: obCap, restY: mm(6.0), travel: mm(2.4) };
    anchorTargets.oneBet = { object: obCap, halfW: mm(16), halfH: mm(15) };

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

  // --- Zone 7: 左下型式・証紙ステッカー & 下皿の刻印段付き 3D 銀メダル 24 枚 -
  {
    const sp = CABINET_SPEC.lowerTray.specPlate;
    const specMat = track(
      new MeshStandardMaterial({
        map: track(createSpecPlateTexture()),
        roughness: 0.36,
        metalness: 0.28,
      }),
    );
    // CAD 額縁内面 z=25.20 に対して z=25.60 に配置（開口 41×17 mm 内に収まる 40.4×16.4 mm）
    const specSticker = add(new PlaneGeometry(mm(40.4), mm(16.4)), specMat);
    specSticker.position.set(mm(sp.x), mm(sp.y), mm(25.6));
    specSticker.castShadow = false;
  }
  {
    const tr = CABINET_SPEC.lowerTray;
    const med = tr.medal;
    const rOuter = mm(med.diameter / 2);
    const hHalf = mm(med.thickness / 2);
    // 外周リム段付きのリアルパチスロメダル断面（LatheGeometry + 上面平面 UV で刻印法線が歪まない）
    const coinProfile = [
      new Vector2(0, -hHalf * 0.85),
      new Vector2(rOuter * 0.86, -hHalf * 0.85),
      new Vector2(rOuter * 0.9, -hHalf),
      new Vector2(rOuter, -hHalf),
      new Vector2(rOuter, hHalf),
      new Vector2(rOuter * 0.9, hHalf),
      new Vector2(rOuter * 0.86, hHalf * 0.85),
      new Vector2(0, hHalf * 0.85),
    ];
    const medalGeom = track(new LatheGeometry(coinProfile, 30));
    projectPlanarRadialUv(medalGeom, mm(med.diameter));
    // 安全中心範囲: x∈[-116.5,116.5], z∈[38.5,98.5], 樋 |x|<40.7 && z<70.8 除外, 抜き穴 hypot(x-114,z-48)<27.5 除外
    const placements: readonly [number, number, number, number, number, number][] = [
      // [xMm, zMm, layer, rx, rz, ry]
      [-108, 52, 0, 0, 0, 0.4],
      [-84, 52, 0, 0, 0, 1.8],
      [-60, 52, 0, 0, 0, 0.9],
      [-106, 76, 0, 0, 0, 2.5],
      [-80, 74, 0, 0, 0, 1.2],
      [-54, 78, 0, 0, 0, 3.1],
      [-72, 95, 0, 0, 0, 0.3],
      [-32, 82, 0, 0, 0, 2.0],
      [-6, 86, 0, 0, 0, 1.4],
      [20, 82, 0, 0, 0, 2.8],
      [-46, 94, 0, 0, 0, 0.7],
      [54, 56, 0, 0, 0, 1.9],
      [78, 56, 0, 0, 0, 3.5],
      [52, 82, 0, 0, 0, 0.5],
      [76, 82, 0, 0, 0, 2.2],
      [100, 84, 0, 0, 0, 1.1],
      [42, 94, 0, 0, 0, 4.0],
      // 2 段目（重なり・わずかな傾きで金属エッジがホール光を拾う）
      [-96, 62, 1, 0.05, -0.05, 0.6],
      [-68, 66, 1, -0.04, 0.06, 2.4],
      [-20, 86, 1, 0.06, 0.03, 1.3],
      [8, 84, 1, -0.05, -0.04, 3.0],
      [66, 68, 1, 0.04, -0.06, 0.8],
      [88, 78, 1, -0.06, 0.05, 2.7],
      [-56, 86, 1, 0.04, 0.04, 1.5],
    ];
    const inst = new InstancedMesh(medalGeom, mats.medalSilver, placements.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    const m4 = new Matrix4();
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3(1, 1, 1);
    const baseY = tr.floorInnerY + med.thickness * 0.52;
    placements.forEach(([xMm, zMm, layer, rx, rzTilt, ry], i) => {
      pos.set(mm(xMm), mm(baseY + layer * med.thickness * 1.05), mm(zMm));
      quat
        .setFromAxisAngle(new Vector3(0, 1, 0), ry)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), rx))
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rzTilt));
      m4.compose(pos, quat, scl);
      inst.setMatrixAt(i, m4);
    });
    inst.instanceMatrix.needsUpdate = true;
    shell.add(inst);
    // 下皿内部だけをごく局所的に照らす補助光（下パネルに光斑が映り込まない距離・高さに留める）
    const trayLight = new PointLight(0xeaf2ff, 2.6, mm(138), 1.6);
    trayLight.position.set(mm(18), mm(tr.frontRimTopY + 14), mm(tr.innerFrontZ - 14));
    shell.add(trayLight);
  }

  // --- リールドラム 3 本 ＋ 側面メカニカルフランジ -------------------------
  const drums: ReelDrum[] = [];
  const flangeRings: Mesh[] = [];
  const flangeGeom = track(new CylinderGeometry(1, 1, mm(1.1), 40, 1, true));
  flangeGeom.rotateZ(Math.PI / 2);
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const drum = createReelDrum({ lookOf: options.lookOf, width: REEL_WIDTH, onChange: () => requestRender() });
    drum.object.position.set(reelX(reel), -reelSightDrop(), 0);
    scene.add(drum.object);
    drums.push(drum);
    for (const side of [-1, 1]) {
      const f = new Mesh(flangeGeom, mats.darkAnodized);
      f.position.set(reelX(reel) + side * (REEL_WIDTH / 2 + mm(0.55)), -reelSightDrop(), 0);
      f.scale.set(1, 3.16, 3.16);
      scene.add(f);
      flangeRings.push(f);
    }
  }

  // --- 光源 -----------------------------------------------------------------
  const hemi = new HemisphereLight(0xf6f8ff, 0x3b4052, 0.58);
  scene.add(hemi);
  const key = new DirectionalLight(0xfff4e4, 1.38);
  key.castShadow = true;
  const shadowSize = isMobileGpu ? 1024 : 2048;
  key.shadow.mapSize.set(shadowSize, shadowSize);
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

  const applyLookForMode = (mode: CabinetCameraMode) => {
    const focus = mode === 'focus';
    scene.environmentIntensity = focus ? 0.44 : 0.68;
    hemi.intensity = focus ? 0.42 : 0.58;
    key.intensity = focus ? 0.96 : 1.38;
    rim.intensity = focus ? 0.3 : 0.48;
    mats.antiGlareGlass.opacity = focus ? 0.32 : 1.0;
    artMaterial.color.setRGB(focus ? 0.68 : 1.0, focus ? 0.68 : 1.0, focus ? 0.72 : 1.0);
    dotScreenMat.color.setRGB(focus ? 1.16 : 1.0, focus ? 1.16 : 1.0, focus ? 1.16 : 1.0);
    dotBounce.intensity = focus ? 1.05 : 0.72;
  };

  const cameraGoalsFor = (mode: 'full' | 'play' | 'focus'): { pos: Vector3; look: Vector3 } => {
    const tz = targetZ();
    if (mode === 'focus') {
      const c = CABINET_SPEC.camera;
      const vFovRad = (camera.fov * Math.PI) / 180;
      const tanHalfV = Math.tan(vFovRad / 2);
      const tanHalfH = tanHalfV * Math.max(camera.aspect, 0.35);
      const boxW = mm(camera.aspect < 0.8 ? c.focusMobileWidthMm : c.focusWidthMm);
      const boxH = mm(c.focusHeightMm);
      const dist = Math.max(boxH / 2 / tanHalfV, boxW / 2 / tanHalfH);
      const cy = mm(c.focusCenterYMm);
      return {
        pos: new Vector3(0, cy + c.focusRise, tz + dist),
        look: new Vector3(0, cy, tz + mm(14)),
      };
    }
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
      const rawHw = target.halfW * pxPerKoma;
      const rawHh = target.halfH * pxPerKoma;
      let hw = rawHw;
      let hh = rawHh;
      if (id === 'bet') {
        hw = Math.max(rawHw, Math.min(26, pxPerKoma * mm(32)));
        hh = Math.max(rawHh, Math.min(18, pxPerKoma * mm(20)));
      } else if (id === 'oneBet') {
        hw = Math.max(rawHw, Math.min(18, pxPerKoma * mm(16)));
        hh = Math.max(rawHh, Math.min(18, pxPerKoma * mm(18)));
      } else if (id === 'lever') {
        const minR = Math.min(22, pxPerKoma * mm(24));
        hw = Math.max(rawHw, minR);
        hh = Math.max(rawHh, minR);
      } else {
        const minR = Math.min(22, pxPerKoma * mm(34));
        hw = Math.max(rawHw, minR);
        hh = Math.max(rawHh, minR);
      }
      element.style.left = `${cx - hw}px`;
      element.style.top = `${cy - hh}px`;
      element.style.width = `${hw * 2}px`;
      element.style.height = `${hh * 2}px`;
    }
  };

  const applySize = () => {
    const minRatio = isMobileGpu ? 1 : 1.5;
    const ratio = Math.min(Math.max(window.devicePixelRatio || 1, minRatio), maxPixelRatio, 4096 / Math.max(width, height));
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
    if (cameraMode === 'focus' && !animations.has('camera')) {
      const goal = cameraGoalsFor('focus');
      camera.position.copy(goal.pos);
      controls.target.copy(goal.look);
      camera.lookAt(goal.look);
    }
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
    oneBetMaterial.emissiveIntensity =
      state.lamps.betCount === 1
        ? 1.9
        : state.oneBetLit
          ? blink
            ? 1.45
            : 0.75
          : 0.06;
    leverRingMaterial.emissiveIntensity = state.leverLit ? 2.2 : 0.08;
    coinLedMat.emissiveIntensity = state.lamps.insert && blink ? 2.6 : 0.08;

    const fxBoost = cameraMode === 'focus' ? 1.18 : 1.0;

    // 5 ライン有効ラインランプ
    for (const jewel of paylineJewels) {
      const lit = paylineLampLit(jewel.lineGroup, state.lamps.betCount);
      jewel.material.emissiveIntensity = lit ? 2.1 * fxBoost : 0.04;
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
      noticeHalo.opacity = Math.min(0.45, 0.22 * pulse * fxBoost);
      noticeLight.intensity = 1.9 * pulse * fxBoost;
    }

    // クラウン＆サイド＆ドット液晶脇プリズム電飾 + バックライト下パネル消灯演出
    if (state.flash !== null) {
      const level = state.flash ? 3.2 : 0.04;
      mats.prismCrown.emissive.copy(TRIM_FLASH);
      mats.prismCrown.emissiveIntensity = level;
      mats.prismSide.emissive.copy(TRIM_FLASH);
      mats.prismSide.emissiveIntensity = level;
      mats.prismDotSideL.emissive.copy(TRIM_FLASH);
      mats.prismDotSideL.emissiveIntensity = level;
      mats.prismDotSideR.emissive.copy(TRIM_FLASH);
      mats.prismDotSideR.emissiveIntensity = level;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : state.flash ? 1.35 : 0.12;
    } else if (state.inBonus) {
      const wave = 0.5 + 0.5 * Math.sin(now / 220);
      mats.prismCrown.emissive.setHSL((0.02 + 0.12 * wave) % 1, 0.92, 0.5);
      mats.prismCrown.emissiveIntensity = 1.1 + 0.8 * wave;
      mats.prismSide.emissive.setHSL((0.58 + 0.35 * (1 - wave)) % 1, 0.92, 0.52);
      mats.prismSide.emissiveIntensity = (1.2 + 0.75 * (1 - wave)) * fxBoost;
      mats.prismDotSideL.emissive.setHSL((0.08 + 0.2 * wave) % 1, 0.95, 0.54);
      mats.prismDotSideL.emissiveIntensity = (1.3 + 0.9 * wave) * fxBoost;
      mats.prismDotSideR.emissive.setHSL((0.08 + 0.2 * (1 - wave)) % 1, 0.95, 0.54);
      mats.prismDotSideR.emissiveIntensity = (1.3 + 0.9 * (1 - wave)) * fxBoost;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : 1.02 + 0.12 * wave;
    } else if (state.notice !== 'off') {
      const pulse = 0.5 + 0.5 * Math.sin(now / 170);
      mats.prismCrown.emissive.copy(PRISM_CROWN_IDLE);
      mats.prismCrown.emissiveIntensity = 0.95 + 0.45 * pulse;
      mats.prismSide.emissive.copy(PRISM_SIDE_IDLE);
      mats.prismSide.emissiveIntensity = (1.0 + 0.35 * pulse) * fxBoost;
      mats.prismDotSideL.emissive.copy(NOTICE_ON);
      mats.prismDotSideL.emissiveIntensity = 1.45 * (0.65 + 0.35 * pulse) * fxBoost;
      mats.prismDotSideR.emissive.copy(NOTICE_ON);
      mats.prismDotSideR.emissiveIntensity = 1.45 * (0.65 + 0.35 * (1 - pulse)) * fxBoost;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : 0.92;
    } else {
      mats.prismCrown.emissive.copy(PRISM_CROWN_IDLE);
      mats.prismCrown.emissiveIntensity = 0.72;
      mats.prismSide.emissive.copy(PRISM_SIDE_IDLE);
      mats.prismSide.emissiveIntensity = 0.92 * fxBoost;
      mats.prismDotSideL.emissive.copy(PRISM_CROWN_IDLE);
      mats.prismDotSideL.emissiveIntensity = 0.55 * fxBoost;
      mats.prismDotSideR.emissive.copy(PRISM_CROWN_IDLE);
      mats.prismDotSideR.emissiveIntensity = 0.55 * fxBoost;
      lowerPanelMat.emissiveIntensity = state.lowerPanelOff ? 0.05 : 0.9;
    }

    // 64×18 ドット液晶フレーム更新（約 24fps）
    const dotInput: DotLcdInput = state.dot ?? { mode: 'idle', label: 'SARUDORA A-TYPE', credit: state.credit };
    dotLcd.update(now, dotInput);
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

    if (animations.size > 0 || state.notice !== 'off' || state.inBonus || state.dot?.mode === 'spin') {
      requestRender();
    } else {
      // ドット液晶の待機アニメ＆点滅ランプを低負荷（約 22fps）で維持
      window.clearTimeout(blinkTimer);
      blinkTimer = window.setTimeout(requestRender, 45);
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
  sceneReady = true;
  if (pendingGltf !== null) {
    const sceneToApply: Group = pendingGltf;
    pendingGltf = null;
    applyCadScene(sceneToApply);
  }
  if (pendingPanelTexture !== null) {
    const texToApply: Texture = pendingPanelTexture;
    pendingPanelTexture = null;
    applyPanelTexture(texToApply);
  }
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
        const rFlange = frames > 0 ? drumApothem(frames) : 3.16;
        for (const f of flangeRings) f.scale.set(1, rFlange, rFlange);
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
    setDotRenderer(fn) {
      dotLcd.setCustomRenderer(fn);
      requestRender();
    },
    setDotFrame(pixels) {
      dotLcd.setRawBuffer(pixels);
      requestRender();
    },
    setCameraMode(mode) {
      if (disposed || mode === cameraMode) return;
      cameraMode = mode;
      applyLookForMode(mode);
      controls.enabled = mode === 'inspect';
      canvas.style.touchAction = mode === 'inspect' ? 'none' : 'pan-y';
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
          return t >= 1;
        });
      } else {
        const target = pressables[control];
        if (!target) return;
        const duration = 145;
        animations.set(control, (now) => {
          const t = Math.min(1, (now - start) / duration);
          target.cap.position.y = target.restY - target.travel * Math.sin(Math.PI * t);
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
