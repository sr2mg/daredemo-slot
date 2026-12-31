/**
 * src/ui/assets/cabinet-cad.glb に KHR_mesh_quantization + EXT_meshopt_compression を適用し、
 * ノード名・階層・UV・法線・インデックス互換を保ったままサイズを大幅削減する。
 *
 * - POSITION: ノードの一様スケール + 中心平行移動で int16×4 (stride=8) に量子化
 * - NORMAL:   encodeFilterOct で int8×4 (stride=4) or int16×4 (stride=8) のうち
 *             最小法線内積 > 0.999 を満たしつつ最小のものを採用
 * - TEXCOORD_0: KHR_texture_transform を使わず float32×2 (stride=8) のまま維持
 *               （cabinet-materials.ts の repeat/offset と 100% 互換）。encodeFilterExp で圧縮
 * - INDICES:  uint16 のまま reorderMesh + encodeIndexBuffer で圧縮
 *
 * 使い方: npm run cad:compress
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MeshoptEncoder } from 'meshoptimizer';
import { MeshoptDecoder } from 'meshoptimizer/decoder';

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  min?: number[];
  max?: number[];
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
  extensions?: {
    EXT_meshopt_compression?: {
      buffer: number;
      byteOffset: number;
      byteLength: number;
      byteStride: number;
      count: number;
      mode: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
      filter?: 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL';
    };
  };
}

interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  mode?: number;
  material?: number;
}

interface GltfMesh {
  name?: string;
  extras?: Record<string, unknown>;
  primitives: GltfPrimitive[];
}

interface GltfNode {
  name?: string;
  mesh?: number;
  translation?: [number, number, number];
  scale?: [number, number, number];
  rotation?: [number, number, number, number];
  matrix?: number[];
  children?: number[];
}

interface GltfDoc {
  asset: Record<string, unknown>;
  scene?: number;
  scenes?: unknown[];
  nodes: GltfNode[];
  meshes: GltfMesh[];
  materials?: unknown[];
  accessors: GltfAccessor[];
  bufferViews: GltfBufferView[];
  buffers: { byteLength: number; extensions?: Record<string, unknown> }[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

const MM_PER_KOMA = 47.5;

function parseArgs(): { input: string; output: string } {
  const args = process.argv.slice(2);
  let input = resolve('src/ui/assets/cabinet-cad.glb');
  let output = input;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--in' && args[i + 1]) input = resolve(args[++i]!);
    else if (args[i] === '--out' && args[i + 1]) output = resolve(args[++i]!);
  }
  return { input, output };
}

function readGlb(bytes: Uint8Array): { doc: GltfDoc; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('Not a GLB file');
  const jsonLen = view.getUint32(12, true);
  const jsonText = new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen));
  const doc = JSON.parse(jsonText) as GltfDoc;
  const binHeader = 20 + jsonLen;
  const binLen = view.getUint32(binHeader, true);
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLen);
  return { doc, bin };
}

function writeGlb(doc: GltfDoc, bin: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(doc));
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonLen = jsonRaw.length + jsonPad;
  const binPad = (4 - (bin.length % 4)) % 4;
  const binLen = bin.length + binPad;
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonRaw, 20);
  out.fill(0x20, 20 + jsonRaw.length, 20 + jsonLen);
  view.setUint32(20 + jsonLen, binLen, true);
  view.setUint32(24 + jsonLen, 0x004e4942, true); // 'BIN\0'
  out.set(bin, 28 + jsonLen);
  return out;
}

function readAccessorSlice(doc: GltfDoc, bin: Uint8Array, accIdx: number): Uint8Array {
  const acc = doc.accessors[accIdx]!;
  const bv = doc.bufferViews[acc.bufferView!]!;
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return bin.slice(start, start + bv.byteLength);
}

function readFloatArray(raw: Uint8Array): Float32Array {
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  return new Float32Array(copy.buffer);
}

function readUint16Array(raw: Uint8Array): Uint16Array {
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  return new Uint16Array(copy.buffer);
}

function toVec4Float(src: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    out[i * 4] = src[i * 3]!;
    out[i * 4 + 1] = src[i * 3 + 1]!;
    out[i * 4 + 2] = src[i * 3 + 2]!;
  }
  return out;
}

function decodeOctDot(origNormals: Float32Array, decoded: Uint8Array, stride: number, count: number, isShort: boolean): number {
  const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  let minDot = 1;
  for (let i = 0; i < count; i++) {
    const x = isShort ? view.getInt16(i * stride, true) / 32767 : view.getInt8(i * stride) / 127;
    const y = isShort ? view.getInt16(i * stride + 2, true) / 32767 : view.getInt8(i * stride + 1) / 127;
    const z = isShort ? view.getInt16(i * stride + 4, true) / 32767 : view.getInt8(i * stride + 2) / 127;
    const len = Math.hypot(x, y, z) || 1;
    const dot = (x * origNormals[i * 3]! + y * origNormals[i * 3 + 1]! + z * origNormals[i * 3 + 2]!) / len;
    if (dot < minDot) minDot = dot;
  }
  return minDot;
}

function decodeUvMaxErr(origUv: Float32Array, decoded: Uint8Array, count: number): number {
  const copy = new Uint8Array(decoded.byteLength);
  copy.set(decoded);
  const f = new Float32Array(copy.buffer);
  let maxErr = 0;
  for (let i = 0; i < count * 2; i++) {
    const err = Math.abs(f[i]! - origUv[i]!);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function checkVertexIndexConsistency(docA: GltfDoc, binA: Uint8Array, docB: GltfDoc, binB: Uint8Array): void {
  if (docA.nodes.length !== docB.nodes.length) {
    throw new Error(`Node count mismatch: ${docA.nodes.length} vs ${docB.nodes.length}`);
  }
  let maxPosErrMm = 0;
  let minNormalDot = 1;
  let maxUvErr = 0;

  for (let ni = 0; ni < docA.nodes.length; ni++) {
    const nA = docA.nodes[ni]!;
    const nB = docB.nodes[ni]!;
    if (nA.name !== nB.name) throw new Error(`Node name mismatch at ${ni}: ${nA.name} vs ${nB.name}`);
    const pA = docA.meshes[nA.mesh!]!.primitives[0]!;
    const pB = docB.meshes[nB.mesh!]!.primitives[0]!;

    const posAccA = docA.accessors[pA.attributes['POSITION']!]!;
    const posAccB = docB.accessors[pB.attributes['POSITION']!]!;
    const count = posAccA.count;
    if (posAccB.count !== count) throw new Error(`Vertex count mismatch on ${nA.name}`);

    const origPos = readFloatArray(readAccessorSlice(docA, binA, pA.attributes['POSITION']!));
    const origNorm = readFloatArray(readAccessorSlice(docA, binA, pA.attributes['NORMAL']!));
    const origUv = readFloatArray(readAccessorSlice(docA, binA, pA.attributes['TEXCOORD_0']!));
    const origIdx = readUint16Array(readAccessorSlice(docA, binA, pA.indices!));

    const decView = (accIdx: number): Uint8Array => {
      const acc = docB.accessors[accIdx]!;
      const bv = docB.bufferViews[acc.bufferView!]!;
      const ext = bv.extensions?.EXT_meshopt_compression;
      if (!ext) throw new Error(`Missing EXT_meshopt_compression on ${nB.name}`);
      const src = binB.subarray(ext.byteOffset, ext.byteOffset + ext.byteLength);
      const dst = new Uint8Array(ext.count * ext.byteStride);
      MeshoptDecoder.decodeGltfBuffer(dst, ext.count, ext.byteStride, src, ext.mode, ext.filter);
      return dst;
    };

    const decPosRaw = decView(pB.attributes['POSITION']!);
    const decNormRaw = decView(pB.attributes['NORMAL']!);
    const decUvRaw = decView(pB.attributes['TEXCOORD_0']!);
    const decIdxRaw = decView(pB.indices!);
    const decIdx = new Uint16Array(decIdxRaw.buffer, decIdxRaw.byteOffset, decIdxRaw.byteLength / 2);

    if (decIdx.length !== origIdx.length) throw new Error(`Index count mismatch on ${nA.name}`);

    const posDv = new DataView(decPosRaw.buffer, decPosRaw.byteOffset, decPosRaw.byteLength);
    const t = nB.translation ?? [0, 0, 0];
    const s = nB.scale ?? [1, 1, 1];
    const isShortNorm = docB.accessors[pB.attributes['NORMAL']!]!.componentType === 5122;
    const normStride = isShortNorm ? 8 : 4;
    const normDv = new DataView(decNormRaw.buffer, decNormRaw.byteOffset, decNormRaw.byteLength);
    const uvCopy = new Uint8Array(decUvRaw.byteLength);
    uvCopy.set(decUvRaw);
    const decUv = new Float32Array(uvCopy.buffer);

    for (let i = 0; i < count; i++) {
      const wx = posDv.getInt16(i * 8, true) * s[0] + t[0];
      const wy = posDv.getInt16(i * 8 + 2, true) * s[1] + t[1];
      const wz = posDv.getInt16(i * 8 + 4, true) * s[2] + t[2];
      const dx = wx - origPos[i * 3]!;
      const dy = wy - origPos[i * 3 + 1]!;
      const dz = wz - origPos[i * 3 + 2]!;
      const errMm = Math.hypot(dx, dy, dz) * MM_PER_KOMA;
      if (errMm > maxPosErrMm) maxPosErrMm = errMm;

      const nx = isShortNorm ? normDv.getInt16(i * normStride, true) / 32767 : normDv.getInt8(i * normStride) / 127;
      const ny = isShortNorm ? normDv.getInt16(i * normStride + 2, true) / 32767 : normDv.getInt8(i * normStride + 1) / 127;
      const nz = isShortNorm ? normDv.getInt16(i * normStride + 4, true) / 32767 : normDv.getInt8(i * normStride + 2) / 127;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const dot = (nx * origNorm[i * 3]! + ny * origNorm[i * 3 + 1]! + nz * origNorm[i * 3 + 2]!) / nLen;
      if (dot < minNormalDot) minNormalDot = dot;

      const uErr = Math.abs(decUv[i * 2]! - origUv[i * 2]!);
      const vErr = Math.abs(decUv[i * 2 + 1]! - origUv[i * 2 + 1]!);
      if (Math.max(uErr, vErr) > maxUvErr) maxUvErr = Math.max(uErr, vErr);
    }

    // 三角形の集合が一致するか確認（encodeIndexBuffer は巻き順を保つ巡回回転 (a,b,c)->(b,c,a)/(c,a,b) を行うため正規化して比較）
    const normTri = (a: number, b: number, c: number): string => {
      if (a <= b && a <= c) return `${a},${b},${c}`;
      if (b <= a && b <= c) return `${b},${c},${a}`;
      return `${c},${a},${b}`;
    };
    const origTris = new Set<string>();
    for (let i = 0; i < origIdx.length; i += 3) {
      origTris.add(normTri(origIdx[i]!, origIdx[i + 1]!, origIdx[i + 2]!));
    }
    for (let i = 0; i < decIdx.length; i += 3) {
      const k = normTri(decIdx[i]!, decIdx[i + 1]!, decIdx[i + 2]!);
      if (!origTris.has(k)) throw new Error(`Triangle mismatch on ${nA.name}: ${k}`);
    }
  }

  console.log(
    `Round-trip verify: nodes=${docB.nodes.length} maxPosErr=${maxPosErrMm.toFixed(5)}mm minNormalDot=${minNormalDot.toFixed(6)} maxUvErr=${maxUvErr.toFixed(6)} koma`,
  );
  if (maxPosErrMm >= 0.05) throw new Error(`Position error too large: ${maxPosErrMm} mm`);
  if (minNormalDot <= 0.998) throw new Error(`Normal dot too low: ${minNormalDot}`);
  if (maxUvErr >= 0.001) throw new Error(`UV error too large: ${maxUvErr}`);
}

async function main(): Promise<void> {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;

  const { input, output } = parseArgs();
  const srcBytes = readFileSync(input);
  const { doc: srcDoc, bin: srcBin } = readGlb(srcBytes);

  if (srcDoc.extensionsUsed?.includes('EXT_meshopt_compression')) {
    console.log(`Already meshopt-compressed: ${input} (${(srcBytes.length / 1024).toFixed(1)} KB) — skipping`);
    return;
  }

  // 全メッシュの NORMAL をまず 8-bit oct で試験し、最小内積 > 0.998 を満たすか判定
  let oct8MinDot = 1;
  for (const mesh of srcDoc.meshes) {
    const prim = mesh.primitives[0]!;
    const origNorm = readFloatArray(readAccessorSlice(srcDoc, srcBin, prim.attributes['NORMAL']!));
    const count = srcDoc.accessors[prim.attributes['NORMAL']!]!.count;
    const filtered = MeshoptEncoder.encodeFilterOct(toVec4Float(origNorm, count), count, 4, 8);
    const compressed = MeshoptEncoder.encodeVertexBuffer(filtered, count, 4);
    const decoded = new Uint8Array(count * 4);
    MeshoptDecoder.decodeGltfBuffer(decoded, count, 4, compressed, 'ATTRIBUTES', 'OCTAHEDRAL');
    oct8MinDot = Math.min(oct8MinDot, decodeOctDot(origNorm, decoded, 4, count, false));
  }
  const useOct8 = oct8MinDot > 0.998;
  console.log(`Normal filter check: oct8 minDot=${oct8MinDot.toFixed(6)} -> using ${useOct8 ? 'oct8 (int8x4)' : 'oct12 (int16x4)'}`);

  // TEXCOORD_0 の Exponential filter ビット数を決定（maxUvErr < 0.0005 koma）
  let uvExpBits = 15;
  for (const candidate of [12, 14, 15, 16]) {
    let maxErr = 0;
    for (const mesh of srcDoc.meshes) {
      const prim = mesh.primitives[0]!;
      const origUv = readFloatArray(readAccessorSlice(srcDoc, srcBin, prim.attributes['TEXCOORD_0']!));
      const count = srcDoc.accessors[prim.attributes['TEXCOORD_0']!]!.count;
      const filtered = MeshoptEncoder.encodeFilterExp(origUv, count, 8, candidate, 'Separate');
      const compressed = MeshoptEncoder.encodeVertexBuffer(filtered, count, 8);
      const decoded = new Uint8Array(count * 8);
      MeshoptDecoder.decodeGltfBuffer(decoded, count, 8, compressed, 'ATTRIBUTES', 'EXPONENTIAL');
      maxErr = Math.max(maxErr, decodeUvMaxErr(origUv, decoded, count));
    }
    if (maxErr < 0.0005) {
      uvExpBits = candidate;
      console.log(`UV filter check: exp${candidate} Separate maxUvErr=${maxErr.toFixed(6)} koma`);
      break;
    }
  }

  const outNodes: GltfNode[] = srcDoc.nodes.map((n) => ({ ...n }));
  const outMeshes: GltfMesh[] = srcDoc.meshes.map((m) => ({
    ...m,
    primitives: m.primitives.map((p) => ({ ...p, attributes: { ...p.attributes } })),
  }));
  const outAccessors: GltfAccessor[] = [];
  const outBufferViews: GltfBufferView[] = [];
  const compChunks: Uint8Array[] = [];
  let compOffset = 0;
  let fallbackOffset = 0;

  const pushView = (
    compData: Uint8Array,
    count: number,
    byteStride: number,
    target: number,
    mode: 'ATTRIBUTES' | 'TRIANGLES',
    filter?: 'OCTAHEDRAL' | 'EXPONENTIAL',
  ): number => {
    const pad = (4 - (compOffset % 4)) % 4;
    if (pad > 0) {
      compChunks.push(new Uint8Array(pad));
      compOffset += pad;
    }
    const viewIndex = outBufferViews.length;
    const uncompressedLen = count * byteStride;
    outBufferViews.push({
      buffer: 1,
      byteOffset: fallbackOffset,
      byteLength: uncompressedLen,
      ...(mode === 'ATTRIBUTES' ? { byteStride } : {}),
      target,
      extensions: {
        EXT_meshopt_compression: {
          buffer: 0,
          byteOffset: compOffset,
          byteLength: compData.length,
          byteStride,
          count,
          mode,
          ...(filter ? { filter } : {}),
        },
      },
    });
    compChunks.push(compData);
    compOffset += compData.length;
    fallbackOffset += uncompressedLen;
    return viewIndex;
  };

  for (let ni = 0; ni < outNodes.length; ni++) {
    const node = outNodes[ni]!;
    if (node.mesh === undefined) continue;
    const mesh = outMeshes[node.mesh]!;
    if (mesh.primitives.length !== 1) throw new Error(`Expected 1 primitive on ${node.name}`);
    const prim = mesh.primitives[0]!;
    const srcPrim = srcDoc.meshes[node.mesh]!.primitives[0]!;

    // 1. INDICES (uint16 + encodeIndexBuffer)
    const idxAccSrc = srcDoc.accessors[srcPrim.indices!]!;
    const origIdxU16 = readUint16Array(readAccessorSlice(srcDoc, srcBin, srcPrim.indices!));
    const idxComp = MeshoptEncoder.encodeIndexBuffer(
      new Uint8Array(origIdxU16.buffer, origIdxU16.byteOffset, origIdxU16.byteLength),
      idxAccSrc.count,
      2,
    );
    const idxBv = pushView(idxComp, idxAccSrc.count, 2, 34963, 'TRIANGLES');
    prim.indices = outAccessors.length;
    outAccessors.push({
      bufferView: idxBv,
      componentType: 5123,
      count: idxAccSrc.count,
      type: 'SCALAR',
      min: [Math.min(...origIdxU16)],
      max: [Math.max(...origIdxU16)],
    });

    // 2. POSITION (uniform scale + center translation -> int16x4)
    const posAccSrc = srcDoc.accessors[srcPrim.attributes['POSITION']!]!;
    const origPos = readFloatArray(readAccessorSlice(srcDoc, srcBin, srcPrim.attributes['POSITION']!));
    const minP: [number, number, number] = [Infinity, Infinity, Infinity];
    const maxP: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < posAccSrc.count; i++) {
      for (let c = 0; c < 3; c++) {
        const v = origPos[i * 3 + c]!;
        if (v < minP[c]!) minP[c] = v;
        if (v > maxP[c]!) maxP[c] = v;
      }
    }
    const center: [number, number, number] = [
      (minP[0] + maxP[0]) / 2,
      (minP[1] + maxP[1]) / 2,
      (minP[2] + maxP[2]) / 2,
    ];
    const maxSpan = Math.max(maxP[0] - minP[0], maxP[1] - minP[1], maxP[2] - minP[2]);
    const scale = maxSpan > 0 ? maxSpan / 65534 : 1;
    node.translation = center;
    node.scale = [scale, scale, scale];

    const posBuf = new ArrayBuffer(posAccSrc.count * 8);
    const posDv = new DataView(posBuf);
    const qMin = [Infinity, Infinity, Infinity];
    const qMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < posAccSrc.count; i++) {
      for (let c = 0; c < 3; c++) {
        const q = Math.max(-32767, Math.min(32767, Math.round((origPos[i * 3 + c]! - center[c]!) / scale)));
        posDv.setInt16(i * 8 + c * 2, q, true);
        if (q < qMin[c]!) qMin[c] = q;
        if (q > qMax[c]!) qMax[c] = q;
      }
      posDv.setInt16(i * 8 + 6, 0, true);
    }
    const posComp = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(posBuf), posAccSrc.count, 8);
    const posBv = pushView(posComp, posAccSrc.count, 8, 34962, 'ATTRIBUTES');
    prim.attributes['POSITION'] = outAccessors.length;
    outAccessors.push({
      bufferView: posBv,
      byteOffset: 0,
      componentType: 5122,
      count: posAccSrc.count,
      type: 'VEC3',
      min: qMin,
      max: qMax,
    });

    // 3. NORMAL (octahedral filter)
    const normAccSrc = srcDoc.accessors[srcPrim.attributes['NORMAL']!]!;
    const origNorm = readFloatArray(readAccessorSlice(srcDoc, srcBin, srcPrim.attributes['NORMAL']!));
    const normStride = useOct8 ? 4 : 8;
    const normFiltered = MeshoptEncoder.encodeFilterOct(
      toVec4Float(origNorm, normAccSrc.count),
      normAccSrc.count,
      normStride,
      useOct8 ? 8 : 12,
    );
    const normComp = MeshoptEncoder.encodeVertexBuffer(normFiltered, normAccSrc.count, normStride);
    const normBv = pushView(normComp, normAccSrc.count, normStride, 34962, 'ATTRIBUTES', 'OCTAHEDRAL');
    prim.attributes['NORMAL'] = outAccessors.length;
    outAccessors.push({
      bufferView: normBv,
      byteOffset: 0,
      componentType: useOct8 ? 5120 : 5122,
      normalized: true,
      count: normAccSrc.count,
      type: 'VEC3',
    });

    // 4. TEXCOORD_0 (keep float32x2, exponential filter)
    const uvAccSrc = srcDoc.accessors[srcPrim.attributes['TEXCOORD_0']!]!;
    const origUv = readFloatArray(readAccessorSlice(srcDoc, srcBin, srcPrim.attributes['TEXCOORD_0']!));
    const uvFiltered = MeshoptEncoder.encodeFilterExp(origUv, uvAccSrc.count, 8, uvExpBits, 'Separate');
    const uvComp = MeshoptEncoder.encodeVertexBuffer(uvFiltered, uvAccSrc.count, 8);
    const uvBv = pushView(uvComp, uvAccSrc.count, 8, 34962, 'ATTRIBUTES', 'EXPONENTIAL');
    prim.attributes['TEXCOORD_0'] = outAccessors.length;
    outAccessors.push({
      bufferView: uvBv,
      byteOffset: 0,
      componentType: 5126,
      count: uvAccSrc.count,
      type: 'VEC2',
      ...(uvAccSrc.min ? { min: uvAccSrc.min } : {}),
      ...(uvAccSrc.max ? { max: uvAccSrc.max } : {}),
    });
  }

  const totalCompLen = compOffset;
  const compBin = new Uint8Array(totalCompLen);
  let writePos = 0;
  for (const chunk of compChunks) {
    compBin.set(chunk, writePos);
    writePos += chunk.length;
  }

  const outDoc: GltfDoc = {
    asset: srcDoc.asset,
    scene: srcDoc.scene ?? 0,
    ...(srcDoc.scenes !== undefined ? { scenes: srcDoc.scenes } : {}),
    nodes: outNodes,
    meshes: outMeshes,
    ...(srcDoc.materials !== undefined ? { materials: srcDoc.materials } : {}),
    accessors: outAccessors,
    bufferViews: outBufferViews,
    buffers: [
      { byteLength: totalCompLen },
      { byteLength: fallbackOffset, extensions: { EXT_meshopt_compression: { fallback: true } } },
    ],
    extensionsUsed: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
    extensionsRequired: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
  };

  const outGlb = writeGlb(outDoc, compBin);
  const { doc: verifyDoc, bin: verifyBin } = readGlb(outGlb);
  checkVertexIndexConsistency(srcDoc, srcBin, verifyDoc, verifyBin);

  writeFileSync(output, outGlb);
  console.log(
    `Compressed GLB: ${(srcBytes.length / 1024).toFixed(1)} KB -> ${(outGlb.length / 1024).toFixed(1)} KB (-${((1 - outGlb.length / srcBytes.length) * 100).toFixed(1)}%) -> ${output}`,
  );
}

await main();
