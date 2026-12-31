/**
 * パチスロ実機 A タイプ筐体の PBR マテリアル群＆カスタム・パーラー照明環境（PMREM）。
 *
 * RoomEnvironment ではなく、実際のホール環境（天井の細長い蛍光灯チューブ群・暗色壁・
 * 隣台の暖色/寒色バウンス・打ち手背後の暗部）をベイクすることで、
 * クロムベゼルやスモークガラスに「ホールで打っている本物の光沢帯」を映す。
 */
import {
  AdditiveBlending,
  Color,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
} from 'three';
import type { Material, Object3D, Texture, WebGLRenderer } from 'three';
import {
  createAbsGrainMaps,
  createBrushedSteelMaps,
  createDarkWoodMaps,
  createMedalMaps,
  createPrismCellEmissiveMap,
  createSmudgeTexture,
  createSpeakerMeshMaps,
} from './cabinet-textures.js';

export interface CabinetMaterialBank {
  outerWood: MeshStandardMaterial;
  pianoBlack: MeshPhysicalMaterial;
  absMatte: MeshStandardMaterial;
  mirrorChrome: MeshStandardMaterial;
  satinChrome: MeshStandardMaterial;
  champagneGold: MeshStandardMaterial;
  brushedSteel: MeshStandardMaterial;
  chuteRampSteel: MeshStandardMaterial;
  darkAnodized: MeshStandardMaterial;
  speakerMesh: MeshStandardMaterial;
  coinReturnRed: MeshPhysicalMaterial;
  prismCrown: MeshPhysicalMaterial;
  prismSide: MeshPhysicalMaterial;
  prismDotSideL: MeshPhysicalMaterial;
  prismDotSideR: MeshPhysicalMaterial;
  rubberBoot: MeshStandardMaterial;
  screwMetal: MeshStandardMaterial;
  medalSilver: MeshStandardMaterial;
  ashtraySteel: MeshStandardMaterial;
  interiorBlack: MeshBasicMaterial;
  antiGlareGlass: MeshStandardMaterial;
  dispose(): void;
}

/** ホール照明スタジオ（天井蛍光灯ストリップ＋隣台反射パネル）を PMREM へ焼く */
export function createParlorEnvironment(renderer: WebGLRenderer): {
  texture: Texture;
  dispose(): void;
} {
  const envScene = new Scene();
  envScene.background = new Color(0x0b0d14);

  const trackMat: MeshBasicMaterial[] = [];

  const addPanel = (
    w: number,
    h: number,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    colorHex: number,
    intensity: number,
  ) => {
    const geom = new PlaneGeometry(w, h);
    const mat = new MeshBasicMaterial({
      color: new Color(colorHex).multiplyScalar(intensity),
    });
    const mesh = new Mesh(geom, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, 0);
    envScene.add(mesh);
    trackMat.push(mat);
    return geom;
  };

  const extraGeoms: PlaneGeometry[] = [];
  // 天井蛍光灯チューブ 3 列（強すぎるとステンレス板や排出スロープが白飛びするため適度に抑える）
  extraGeoms.push(addPanel(28, 1.3, 0, 14, 9, Math.PI / 2, 0, 0xfff8ee, 2.9));
  extraGeoms.push(addPanel(28, 1.1, 0, 14, -4, Math.PI / 2, 0, 0xe8f0ff, 2.4));
  extraGeoms.push(addPanel(24, 0.9, 0, 12, 18, Math.PI / 2 + 0.35, 0, 0xfff5e4, 1.7));
  // 左隣台からの微かな暖色LED反射
  extraGeoms.push(addPanel(4, 14, -14, 1, 6, 0, Math.PI / 2 - 0.3, 0xffaa60, 1.35));
  // 右隣台からの微かな寒色LED反射
  extraGeoms.push(addPanel(4, 14, 14, 1, 6, 0, -Math.PI / 2 + 0.3, 0x6ea8ff, 1.25));
  // 正面斜め上からの柔らかいフィル
  extraGeoms.push(addPanel(14, 6, -9, 6, 16, 0.25, -Math.PI + 0.55, 0xd8e0f0, 1.15));
  extraGeoms.push(addPanel(14, 6, 9, 6, 16, 0.25, Math.PI - 0.55, 0xffe6cc, 1.05));
  // 下皿内や下向き金属面が真っ黒にならないための床面バウンス
  extraGeoms.push(addPanel(32, 32, 0, -12, 4, -Math.PI / 2, 0, 0x454a5c, 1.05));

  const pmrem = new PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.032);
  pmrem.dispose();
  for (const g of extraGeoms) g.dispose();
  for (const m of trackMat) m.dispose();

  return {
    texture: rt.texture,
    dispose() {
      rt.dispose();
    },
  };
}

export const PRISM_CROWN_IDLE = new Color(0xe6282a);
export const PRISM_SIDE_IDLE = new Color(0x3a6eff);

export function createCabinetMaterials(): CabinetMaterialBank {
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  const smudge = track(createSmudgeTexture());
  const brushed = createBrushedSteelMaps(1.8, 0.9);
  track(brushed.roughnessMap);
  track(brushed.normalMap);
  const absGrain = createAbsGrainMaps(4.5, 4.5);
  track(absGrain.roughnessMap);
  track(absGrain.normalMap);
  // GLB の UV は koma 単位（幅 10 × 高さ 17 koma）なので、木目は広めのピッチに合わせる
  const wood = createDarkWoodMaps(0.28, 0.2);
  if (wood.map) track(wood.map);
  track(wood.roughnessMap);
  track(wood.normalMap);
  // パンチング穴ピッチ ≒ 2.5 mm 相当（1 koma あたり約 19 穴）
  const speakerMaps = createSpeakerMeshMaps(1.6, 1.6);
  if (speakerMaps.map) track(speakerMaps.map);
  track(speakerMaps.roughnessMap);
  track(speakerMaps.normalMap);
  // CAD の UV は koma 単位のワールド座標なので、各プリズムの物理チャンバー溝と厳密に repeat / offset を合わせる
  const prismCrownMap = track(createPrismCellEmissiveMap(5, 1));
  prismCrownMap.repeat.set(0.2199, 1.6964);
  prismCrownMap.offset.set(0.5, -10.964);
  const prismSideMap = track(createPrismCellEmissiveMap(1, 8));
  prismSideMap.repeat.set(5.278, 0.1291);
  prismSideMap.offset.set(0.5, 0.212);
  const prismDotMapR = track(createPrismCellEmissiveMap(3, 1));
  prismDotMapR.repeat.set(0.8482, 1.4844);
  prismDotMapR.offset.set(-1.893, -3.094);
  const prismDotMapL = track(prismDotMapR.clone());
  prismDotMapL.repeat.set(0.8482, 1.4844);
  prismDotMapL.offset.set(2.893, -3.094);
  prismDotMapL.needsUpdate = true;
  const medalMaps = createMedalMaps();
  if (medalMaps.map) track(medalMaps.map);
  track(medalMaps.roughnessMap);
  track(medalMaps.normalMap);

  const outerWood = track(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: wood.map ?? null,
      roughness: 0.9,
      roughnessMap: wood.roughnessMap,
      normalMap: wood.normalMap,
      metalness: 0.04,
    }),
  );
  const pianoBlack = track(
    new MeshPhysicalMaterial({
      color: 0x22232b,
      roughness: 0.34,
      roughnessMap: smudge,
      metalness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      clearcoatRoughnessMap: smudge,
    }),
  );
  const absMatte = track(
    new MeshStandardMaterial({
      color: 0x2f3138,
      roughness: 1.0,
      roughnessMap: absGrain.roughnessMap,
      normalMap: absGrain.normalMap,
      metalness: 0.02,
    }),
  );
  const mirrorChrome = track(
    new MeshStandardMaterial({
      color: 0xebedf2,
      metalness: 1.0,
      roughness: 0.08,
      roughnessMap: smudge,
    }),
  );
  const satinChrome = track(
    new MeshStandardMaterial({
      color: 0xc9cdd6,
      metalness: 1.0,
      roughness: 0.36,
      roughnessMap: brushed.roughnessMap,
    }),
  );
  const champagneGold = track(
    new MeshStandardMaterial({
      color: 0xdfb860,
      metalness: 1.0,
      roughness: 0.18,
      roughnessMap: smudge,
    }),
  );
  const brushedSteel = track(
    new MeshStandardMaterial({
      color: 0x9aa0aa,
      metalness: 0.94,
      roughness: 1.0,
      roughnessMap: brushed.roughnessMap,
      normalMap: brushed.normalMap,
    }),
  );
  const chuteRampSteel = track(
    new MeshStandardMaterial({
      color: 0x5c626d,
      metalness: 0.85,
      roughness: 0.58,
      roughnessMap: brushed.roughnessMap,
      normalMap: brushed.normalMap,
    }),
  );
  const darkAnodized = track(
    new MeshStandardMaterial({
      color: 0x24262d,
      metalness: 0.65,
      roughness: 0.48,
      roughnessMap: absGrain.roughnessMap,
    }),
  );
  const speakerMesh = track(
    new MeshStandardMaterial({
      color: 0x868c98,
      map: speakerMaps.map ?? null,
      roughness: 1.0,
      roughnessMap: speakerMaps.roughnessMap,
      normalMap: speakerMaps.normalMap,
      metalness: 0.65,
    }),
  );
  const coinReturnRed = track(
    new MeshPhysicalMaterial({
      color: 0xb81e24,
      roughness: 0.24,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    }),
  );
  // CAD 側で実凹凸面を造形し、内部 LED コア＋反射カップ明暗マップを重ねて実機の奥行き感を出す
  const prismCrown = track(
    new MeshPhysicalMaterial({
      color: 0x450b14,
      roughness: 0.1,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      emissive: PRISM_CROWN_IDLE.clone(),
      emissiveMap: prismCrownMap,
      emissiveIntensity: 0.72,
    }),
  );
  const prismSide = track(
    new MeshPhysicalMaterial({
      color: 0x0e183b,
      roughness: 0.1,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      emissive: PRISM_SIDE_IDLE.clone(),
      emissiveMap: prismSideMap,
      emissiveIntensity: 0.92,
    }),
  );
  const prismDotSideL = track(
    new MeshPhysicalMaterial({
      color: 0x1e0e32,
      roughness: 0.1,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      emissive: PRISM_CROWN_IDLE.clone(),
      emissiveMap: prismDotMapL,
      emissiveIntensity: 0.62,
    }),
  );
  const prismDotSideR = track(
    new MeshPhysicalMaterial({
      color: 0x1e0e32,
      roughness: 0.1,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      emissive: PRISM_CROWN_IDLE.clone(),
      emissiveMap: prismDotMapR,
      emissiveIntensity: 0.62,
    }),
  );
  const rubberBoot = track(
    new MeshStandardMaterial({
      color: 0x1e1f24,
      roughness: 0.88,
      metalness: 0.0,
    }),
  );
  const screwMetal = track(
    new MeshStandardMaterial({
      color: 0x7c808c,
      metalness: 1.0,
      roughness: 0.3,
    }),
  );
  const medalSilver = track(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: medalMaps.map ?? null,
      roughnessMap: medalMaps.roughnessMap,
      normalMap: medalMaps.normalMap,
      metalness: 0.78,
      roughness: 0.9,
    }),
  );
  const ashtraySteel = track(
    new MeshStandardMaterial({
      color: 0x8a909c,
      metalness: 0.88,
      roughness: 0.55,
      roughnessMap: brushed.roughnessMap,
      normalMap: brushed.normalMap,
    }),
  );
  const interiorBlack = track(new MeshBasicMaterial({ color: 0x040406 }));
  const antiGlareGlass = track(
    new MeshStandardMaterial({
      color: 0x14171f,
      metalness: 1.0,
      roughness: 0.09,
      roughnessMap: smudge,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );

  return {
    outerWood,
    pianoBlack,
    absMatte,
    mirrorChrome,
    satinChrome,
    champagneGold,
    brushedSteel,
    chuteRampSteel,
    darkAnodized,
    speakerMesh,
    coinReturnRed,
    prismCrown,
    prismSide,
    prismDotSideL,
    prismDotSideR,
    rubberBoot,
    screwMetal,
    medalSilver,
    ashtraySteel,
    interiorBlack,
    antiGlareGlass,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

/** GLB ノード名 → PBR マテリアル & 影設定バインディング */
export function resolveCadMaterial(nodeName: string, bank: CabinetMaterialBank): {
  material: Material;
  castShadow: boolean;
  receiveShadow: boolean;
} {
  const name = nodeName.toLowerCase();
  if (name.startsWith('outer_cabinet_box')) {
    return { material: bank.outerWood, castShadow: true, receiveShadow: true };
  }
  if (name.startsWith('crown_prism_lens')) {
    return { material: bank.prismCrown, castShadow: false, receiveShadow: true };
  }
  if (name.startsWith('side_prism_lens')) {
    return { material: bank.prismSide, castShadow: false, receiveShadow: true };
  }
  if (name.startsWith('dot_lcd_side_lens_l')) {
    return { material: bank.prismDotSideL, castShadow: false, receiveShadow: true };
  }
  if (name.startsWith('dot_lcd_side_lens_r')) {
    return { material: bank.prismDotSideR, castShadow: false, receiveShadow: true };
  }
  if (name.includes('dot_lcd_hood')) {
    return { material: bank.darkAnodized, castShadow: true, receiveShadow: true };
  }
  if (name.includes('dot_lcd_housing')) {
    return { material: bank.pianoBlack, castShadow: true, receiveShadow: true };
  }
  if (name.includes('dot_lcd_chrome_bezel') || name.includes('dot_lcd_side_bezel') || name.includes('door_side_chrome')) {
    return { material: bank.mirrorChrome, castShadow: true, receiveShadow: true };
  }
  if (name.includes('payout_chute_flapper') || name.includes('ashtray_lid')) {
    return { material: bank.ashtraySteel, castShadow: true, receiveShadow: true };
  }
  if (name.includes('ashtray_housing') || name.includes('spec_plate_bezel')) {
    return { material: bank.satinChrome, castShadow: true, receiveShadow: true };
  }
  if (name.includes('speaker_grille')) {
    return { material: bank.speakerMesh, castShadow: false, receiveShadow: true };
  }
  if (name.includes('upper_panel_bezel') || name.includes('lower_panel_bezel')) {
    return { material: bank.champagneGold, castShadow: true, receiveShadow: true };
  }
  if (name.includes('payout_chute_ramp')) {
    return { material: bank.chuteRampSteel, castShadow: true, receiveShadow: true };
  }
  if (name.includes('stop_console_plate')) {
    return { material: bank.brushedSteel, castShadow: true, receiveShadow: true };
  }
  if (name.includes('coin_slot_slit')) {
    return { material: bank.interiorBlack, castShadow: false, receiveShadow: false };
  }
  if (name.includes('coin_return_btn')) {
    return { material: bank.coinReturnRed, castShadow: true, receiveShadow: true };
  }
  if (
    name.includes('chrome') ||
    name.includes('speaker_bezel') ||
    name.includes('notice_lamp_bezel') ||
    name.includes('coin_slot_tower') ||
    name.includes('door_key_bezel')
  ) {
    return { material: bank.mirrorChrome, castShadow: true, receiveShadow: true };
  }
  if (
    name.includes('display_visor_bezel') ||
    name.includes('stop_console_rim') ||
    name.includes('coin_return_bezel') ||
    name.includes('door_key_cylinder') ||
    name.includes('coin_drain_lever')
  ) {
    return { material: bank.satinChrome, castShadow: true, receiveShadow: true };
  }
  if (
    name.includes('door_hinges') ||
    name.includes('reel_window_shroud') ||
    name.includes('reel_dividers') ||
    name.includes('payout_chute_housing')
  ) {
    return { material: bank.darkAnodized, castShadow: true, receiveShadow: true };
  }
  if (name.includes('control_deck_body') || name.includes('lower_tray_body')) {
    return { material: bank.absMatte, castShadow: true, receiveShadow: true };
  }
  return { material: bank.pianoBlack, castShadow: true, receiveShadow: true };
}

/** GLTF シーン配下の全メッシュへ PBR マテリアルを割り当て、名前一覧を返す */
export function bindCadMaterials(root: Object3D, bank: CabinetMaterialBank): string[] {
  const bound: string[] = [];
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const key = mesh.name || mesh.parent?.name || '';
    const { material, castShadow, receiveShadow } = resolveCadMaterial(key, bank);
    // GLB の元マテリアルは破棄して置換する
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) m.dispose();
    }
    mesh.material = material;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    bound.push(key);
  });
  return bound;
}
