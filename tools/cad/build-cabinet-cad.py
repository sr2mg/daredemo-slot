# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "build123d==0.15.0",
#   "trimesh>=4.4",
#   "numpy>=1.26",
# ]
# ///
"""パチスロ A タイプ筐体の Code-CAD 生成器（build123d / OpenCASCADE B-rep）。

    uv run --script tools/cad/build-cabinet-cad.py            # 生成 + 検証レポート
    uv run --script tools/cad/build-cabinet-cad.py --no-audit # 干渉監査を省いて高速生成

入力 : tools/cad/cabinet-spec.json（寸法の正本。配置・外形は必ずここから導く）
出力 : src/ui/assets/cabinet-cad.glb

座標系は spec と同じ（+X 右 / +Y 上 / +Z 手前、Y=0 リール窓中段、Z=0 リール帯正面）。
CAD は mm で組み、書き出し時に meta.mmPerKoma で割って koma 単位にする。

設計上の約束:
- 「取付基準面」DATUM = 化粧板の裏 (reelZone.frontZ - 2 = 24 mm)。扉に載る部品は
  すべてこの面に着座させ、同一平面の重なり（Z ファイティング）を作らない。
- spec に無い値は面取り・板厚などの意匠寸法だけで、使う場所の近くに置く。
- 法線は B-rep 面の解析法線。平面は完全にフラット、フィレットは接線連続のまま滑らか。
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import time
from importlib.metadata import version
from pathlib import Path

import numpy as np
import trimesh
from build123d import (
    Align,
    Axis,
    Box,
    Circle,
    Cylinder,
    Edge,
    Face,
    GeomType,
    Part,
    Plane,
    Polyline,
    Pos,
    RectangleRounded,
    Rot,
    Sphere,
    Vector,
    Wire,
    chamfer,
    extrude,
    fillet,
    loft,
)
from nanocct.BRep import BRep_Tool
from nanocct.BRepGProp import BRepGProp_Face
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.gp import gp_Pnt, gp_Vec
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location

ROOT = Path(__file__).resolve().parents[2]
SPEC_PATH = Path(__file__).resolve().parent / "cabinet-spec.json"
OUT_PATH = ROOT / "src" / "ui" / "assets" / "cabinet-cad.glb"

S = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
MM = S["meta"]["mmPerKoma"]
OUTER, DOOR, REELS = S["outer"], S["door"], S["reels"]
CANOPY, UPPER, REELZ = S["topCanopy"], S["upperPanel"], S["reelZone"]
VISOR, DECK, LOWER, TRAY = S["displayVisor"], S["controlDeck"], S["lowerPanel"], S["lowerTray"]
ZONE = {z["id"]: z for z in S["zones"]}

# 扉部品の取付基準面。化粧板平面 (26 mm) の 2 mm 裏
DATUM = REELZ["frontZ"] - 2.0
# リール帯の最大コマ数（21 コマ = 規則上限）。ドラム干渉監査と背面逃げに使う
MAX_FRAMES = 21
CREASE_DEG = 35.0

REQUIRED_NODES = """
outer_cabinet_box door_chassis_body door_side_pillar_L door_side_pillar_R door_hinges
top_canopy_housing top_canopy_chrome_trim crown_prism_lens_C crown_prism_lens_L crown_prism_lens_R
side_prism_lens_L side_prism_lens_R
speaker_bezel_upper_L speaker_bezel_upper_R speaker_grille_upper_L speaker_grille_upper_R
speaker_bezel_lower_L speaker_bezel_lower_R speaker_grille_lower_L speaker_grille_lower_R
upper_panel_bezel reel_window_shroud reel_window_chrome_bezel reel_dividers
notice_lamp_bezel display_visor_bezel
control_deck_body control_deck_chrome_trim stop_console_plate stop_console_rim
coin_slot_tower coin_slot_slit coin_return_bezel coin_return_btn
door_key_bezel door_key_cylinder
lower_panel_bezel lower_tray_body lower_tray_chrome_rail
payout_chute_housing payout_chute_ramp coin_drain_lever
""".split()

NODES: dict[str, list] = {}


def node(name: str, *shapes) -> None:
    NODES[name] = [solid for shape in shapes for solid in shape.solids()]


# ---------------------------------------------------------------------------
# 形状ヘルパ


def box(x0, x1, y0, y1, z0, z1) -> Part:
    return Pos((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2) * Box(x1 - x0, y1 - y0, z1 - z0)


def rrect(cx, cy, w, h, r, z0, z1, frame: Plane | None = None) -> Part:
    """角丸矩形の押し出し。frame を渡すとその局所座標で作る"""
    solid = extrude(Pos(cx, cy, z0) * RectangleRounded(w, h, r), z1 - z0, dir=(0, 0, 1))
    return frame.location * solid if frame else solid


def rounded_face(points, radii, to3d) -> Face:
    """折れ線の角を解析的に丸めた閉じた面（OCC の後付けフィレットに頼らない）"""
    n = len(points)
    pts = [np.array(p, float) for p in points]
    corners = []
    for i in range(n):
        p, r = pts[i], radii[i] if radii else 0.0
        a, b = pts[i - 1] - p, pts[(i + 1) % n] - p
        a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
        half = math.acos(float(np.clip(a @ b, -1, 1))) / 2
        if r <= 0 or half > math.pi / 2 - 1e-6:
            corners.append((p, None, p))
            continue
        t = r / math.tan(half)
        mid_dir = (a + b) / np.linalg.norm(a + b)
        apex = p + mid_dir * (r / math.sin(half) - r)
        corners.append((p + a * t, apex, p + b * t))
    edges = []
    for i, (start, apex, end) in enumerate(corners):
        if apex is not None:
            edges.append(Edge.make_three_point_arc(to3d(start), to3d(apex), to3d(end)))
        nxt = corners[(i + 1) % n][0]
        if np.linalg.norm(nxt - end) > 1e-6:
            edges.append(Edge.make_line(to3d(end), to3d(nxt)))
    return Face(Wire(edges))


def prism_x(points_zy, x0, x1, radii=None) -> Part:
    """[z, y] 断面を X 方向へ押し出す"""
    face = rounded_face(points_zy, radii, lambda p: (x0, p[1], p[0]))
    return Part(extrude(face, x1 - x0, dir=(1, 0, 0)).wrapped)


def prism_y(points_xz, y0, y1, radii=None) -> Part:
    """[x, z] 断面を Y 方向へ押し出す"""
    face = rounded_face(points_xz, radii, lambda p: (p[0], y0, p[1]))
    return Part(extrude(face, y1 - y0, dir=(0, 1, 0)).wrapped)


def plan_block(hw, z0, z1, r, y0, y1) -> Part:
    """手前 2 隅だけ丸めた平面形の柱"""
    return prism_y([(-hw, z0), (hw, z0), (hw, z1), (-hw, z1)], y0, y1, [0, 0, r, r])


def offset_chain(points, d):
    """開いた折れ線を進行方向左へ d だけ平行移動（角は留め継ぎ）"""
    pts = [np.array(p, float) for p in points]
    normals = []
    for a, b in zip(pts, pts[1:]):
        t = (b - a) / np.linalg.norm(b - a)
        normals.append(np.array([-t[1], t[0]]))
    out = [pts[0] + normals[0] * d]
    for i in range(1, len(pts) - 1):
        m = normals[i - 1] + normals[i]
        out.append(pts[i] + m * (d / (1 + normals[i - 1] @ normals[i])))
    out.append(pts[-1] + normals[-1] * d)
    return out


def chain_band(points, radii, d_out, d_in, x0, x1) -> Part:
    """折れ線に沿う帯板。左側へ d_out、右側へ d_in の厚み"""
    left, right = offset_chain(points, d_out), offset_chain(points, -d_in)
    turn = []
    for i in range(len(points)):
        if i in (0, len(points) - 1):
            turn.append(0.0)
            continue
        a = np.array(points[i], float) - points[i - 1]
        b = np.array(points[i + 1], float) - points[i]
        turn.append(math.copysign(1.0, a[0] * b[1] - a[1] * b[0]))
    # 左へ曲がる角では左オフセット側の半径が縮む
    r_left = [max(0.0, r - s * d_out) if r else 0.0 for r, s in zip(radii, turn)]
    r_right = [max(0.0, r + s * d_in) if r else 0.0 for r, s in zip(radii, turn)]
    return prism_x(left + right[::-1], x0, x1, r_left + r_right[::-1])


def edges_at_z(part, z, eps=1e-3):
    return [
        e for e in part.edges()
        if abs(e.bounding_box().min.Z - z) < eps and abs(e.bounding_box().max.Z - z) < eps
    ]


def top_loops(part, z):
    """z=一定の上面の (外周エッジ, 内周エッジ)"""
    outer, inner = [], []
    for f in part.faces().filter_by(GeomType.PLANE):
        bb = f.bounding_box()
        if abs(bb.min.Z - z) < 1e-3 and abs(bb.max.Z - z) < 1e-3 and f.normal_at().Z > 0.5:
            outer += f.outer_wire().edges()
            for w in f.inner_wires():
                inner += w.edges()
    return outer, inner


def ring(cx, cy, w, h, bx, by, z0, z1, *, r_in=0.0, r_out=2.0, f_out=0.0, c_in=0.0, step=None):
    """開口 w×h の外側に bx/by 幅で付く額縁。
    f_out=外周上端の丸め、c_in=内周上端の面取り、step=(段の幅割合, 段の高さ z)
    """
    def outer(kx, ky, za, zb, r):
        return rrect(cx, cy, w + 2 * kx, h + 2 * ky, r, za, zb)

    hole = (
        rrect(cx, cy, w, h, r_in, z0 - 1, z1 + 1) if r_in > 0
        else box(cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, z0 - 1, z1 + 1)
    )
    if step:
        frac, zs = step
        lower = outer(bx, by, z0, zs, r_out) - hole
        upper = outer(bx * frac, by * frac, zs - 0.01, z1, max(f_out + 0.3, r_out - by * (1 - frac))) - hole
        lo, _ = top_loops(lower, zs)
        lower = fillet(lo, min(f_out, by * (1 - frac) * 0.8)) if f_out else lower
        parts = [upper, lower]
    else:
        parts = [outer(bx, by, z0, z1, r_out) - hole]
    top = parts[0]
    if c_in:
        _, inn = top_loops(top, z1)
        top = chamfer(inn, c_in)
    if f_out:
        out, _ = top_loops(top, z1)
        top = fillet(out, f_out)
    return top + parts[1] if step else top


def deck_frame(a, b, s, x) -> Plane:
    """cabinet-spec.ts の deckSurface と同じ面。局所 z=外向き法線、局所 y=斜面の上り方向"""
    tz, ty = b[0] - a[0], b[1] - a[1]
    n = math.hypot(tz, ty)
    return Plane(
        origin=(x, a[1] + ty * s, a[0] + tz * s), x_dir=(1, 0, 0), z_dir=(0, tz / n, -ty / n)
    )


def mirror_x(part) -> Part:
    return part.mirror(Plane.YZ)


# ---------------------------------------------------------------------------
# 外箱・扉


def build_outer_box() -> None:
    hw, hc = OUTER["width"] / 2, OUTER["cavityWidth"] / 2
    top, bot, wall = OUTER["topY"], OUTER["bottomY"], OUTER["wallThickness"]
    z0, z1 = OUTER["backZ"], OUTER["frontZ"]
    cav_top, cav_bot = top - wall, bot + wall
    assert abs(cav_top - cav_bot - OUTER["cavityHeight"]) < 1e-6
    body = rrect(0, (top + bot) / 2, 2 * hw, top - bot, 3.0, z0, z1)
    body = chamfer(edges_at_z(body, z1), 1.6)
    body -= box(-hc, hc, cav_bot, cav_top, z0 + wall, z1 + 10)
    _, inner = top_loops(body, z1)
    body = chamfer(inner, 0.6)
    # 側板の運搬用手掛け（貫通させない浅い掘り込み）
    grip = extrude(
        Plane((hw, 120, -150), x_dir=(0, 0, 1), z_dir=(1, 0, 0)) * RectangleRounded(110, 34, 12),
        8, both=True,
    ) & box(hw - 4.5, hw + 1, 0, 300, -300, 0)
    body = body - grip - mirror_x(grip)
    # 背板の放熱溝（止まり溝。背面から内部の光は漏れない）
    for i in range(6):
        y = 210 - i * 14
        body -= rrect(0, y, 180, 5, 2.4, z0 - 1, z0 + 3.5)
    node("outer_cabinet_box", body)


def build_chassis() -> None:
    hw, inner = DOOR["pillarOuterX"], DOOR["pillarInnerX"]
    top, bot, zb = DOOR["topY"], DOOR["bottomY"], DOOR["chassisBackZ"]
    canopy_y = CANOPY["yBot"]
    body = box(-inner, inner, bot, canopy_y, zb, DATUM) + box(-hw, hw, canopy_y, top, zb, DATUM)

    # リール窓: 前側はシュラウドが嵌まる口、奥側は回胴の膨らみを逃がす広い口
    ow, oh = REELS["windowOuterHW"] + SHROUD_WALL, REELS["windowOuterHH"] + SHROUD_WALL
    relief = 3.0
    body -= box(-ow, ow, -oh, oh, zb - 1, DATUM + 1)
    drum_hh = math.sqrt(drum_radius() ** 2 - (drum_apothem() + zb) ** 2) + reel_drop() + 6.0
    body -= box(-ow, ow, -drum_hh, drum_hh, zb - 1, relief)

    # 払い出し口の貫通穴
    chute = TRAY["payoutChute"]
    cw, ch = chute["width"] / 2 + CHUTE_WALL, chute["height"] / 2 + CHUTE_WALL
    body -= box(chute["x"] - cw, chute["x"] + cw, chute["y"] - ch, chute["y"] + ch, zb - 1, DATUM + 1)

    # 上下パネル両脇の化粧ウイング（額縁と柱の間の平地を埋める段付き凸面）
    def wing(x0, x1, y0, y1, z1):
        w, h, cx, cy = x1 - x0, y1 - y0, (x0 + x1) / 2, (y0 + y1) / 2
        raised = rrect(cx, cy, w, h, 2.5, DATUM - 1, z1)
        raised = chamfer(edges_at_z(raised, z1), 1.4)
        sunk = rrect(cx, cy, w - 9, h - 9, 1.5, z1 - 1.2, z1 + 1)
        fin_n = int((h - 18) // 13)
        fins = [
            box(cx - w / 2 + 6.5, cx + w / 2 - 6.5, y - 2.5, y + 2.5, z1 - 2, z1 - 0.2)
            for y in (cy + (i - (fin_n - 1) / 2) * 13 for i in range(fin_n))
        ]
        raised = raised - sunk
        for f in fins:
            raised += chamfer(edges_at_z(f, z1 - 0.2), 0.5)
        return raised

    ub = UPPER["artWidth"] / 2 + UPPER_BORDER
    up = wing(ub + 2, inner - 1.2, REELZ["yTop"] + 2, canopy_y - 2, DATUM + 4)
    lb = LOWER["width"] / 2 + LOWER_BORDER
    low = wing(lb + 2, inner - 1.2, LOWER["yBot"] + 2, LOWER["yTop"] - 2, DATUM + 4)
    for w in (up, low):
        body = body + w + mirror_x(w)
    node("door_chassis_body", body)


def build_pillars(deck_body) -> None:
    xi, xo = DOOR["pillarInnerX"], DOOR["pillarOuterX"]
    y0, y1, zb = DOOR["bottomY"], CANOPY["yBot"], DOOR["chassisBackZ"]
    # 多段の丸み: 内側段 → 主稜 → 外側段 → 側面
    prof = [
        (xi, zb), (xi, 28.0), (xi + 3.2, 28.0), (xi + 5.4, PILLAR_Z), (xo - 5.0, PILLAR_Z),
        (xo - 3.2, 30.4), (xo - 1.4, 30.4), (xo, 28.0), (xo, zb),
    ]
    pillar = prism_y(prof, y0, y1, [0, 1.0, 0.8, 1.6, 1.8, 0.6, 1.2, 1.6, 0])

    # サイドプリズムの嵌まる溝
    cx, w = DOOR["sidePrismCenterX"], DOOR["sidePrismWidth"] + 0.8
    ya, yb = DOOR["sidePrismYBot"], DOOR["sidePrismYTop"]
    pillar -= box(cx - w / 2, cx + w / 2, ya - 0.4, yb + 0.4, PRISM_SEAT_Z, PILLAR_Z + 5)

    # 下部スピーカーの額縁を避ける（0.8 mm の見切り）
    pillar -= rrect(
        TRAY["speakerCenterX"], TRAY["speakerY"],
        TRAY["speakerWidth"] + 1.6, TRAY["speakerHeight"] + 1.6, LOW_SPK_R + 0.8, DATUM, 60,
    )
    # 操作部と重なる部分は操作部に譲る（側面が同一平面で重ならない）
    right = pillar - deck_body
    node("door_side_pillar_R", right)
    node("door_side_pillar_L", mirror_x(right))

    # 縦プリズム: 稜線断面 + 横 V 溝 = ひし形カット
    ridge = prism_y(
        [
            (cx - 4.5, PRISM_SEAT_Z), (cx + 4.5, PRISM_SEAT_Z), (cx + 4.5, PILLAR_Z + 0.8),
            (cx + 0.5, PILLAR_Z + 5.0), (cx - 0.5, PILLAR_Z + 5.0), (cx - 4.5, PILLAR_Z + 0.8),
        ],
        ya, yb,
    )
    n = round((yb - ya) / 7.5)
    pitch = (yb - ya) / n
    apex = PILLAR_Z + 5.0
    grooves = [
        prism_x(
            [(apex - 3.4, y), (apex + 0.4, y - pitch / 2 + 0.15), (apex + 0.4, y + pitch / 2 - 0.15)],
            cx - 8, cx + 8,
        )
        for y in (ya + pitch * i for i in range(n + 1))
    ]
    lens = Part(ridge.cut(*[g.solid() for g in grooves]).wrapped)
    node("side_prism_lens_R", lens)
    node("side_prism_lens_L", mirror_x(lens))


def build_hinges() -> None:
    x_door, x_box = -DOOR["pillarOuterX"], -OUTER["cavityWidth"] / 2
    xc, zc, r = (x_door + x_box) / 2, DOOR["frontZ"] + 2.6, 3.8
    parts = []
    for y in DOOR["hingeYs"]:
        # 隙間 2.5 mm の中に収まる蝶番の羽根
        parts.append(box(x_box + 0.45, x_door - 0.45, y - 24, y + 24, -16, zc))
        for k in (-1, 0, 1):
            barrel = Pos(xc, y + k * 15.2, zc) * Rot(-90, 0, 0) * Cylinder(r, 14.4)
            circ = [e for e in barrel.edges() if e.geom_type == GeomType.CIRCLE]
            parts.append(chamfer(circ, 0.7))
        pin = Pos(xc, y, zc) * Rot(-90, 0, 0) * Cylinder(2.3, 50.4)
        parts.append(fillet([e for e in pin.edges() if e.geom_type == GeomType.CIRCLE], 1.1))
    body = parts[0]
    for p in parts[1:]:
        body = body + p
    node("door_hinges", body)


# ---------------------------------------------------------------------------
# 上部キャノピー


def diamond_lens(cx, cy, w, h, z_seat, z_top, bevel=3.4, pitch=7.2, depth=2.7):
    """周囲を斜めに落とした板へ ±45° の V 溝を切ったダイヤカットレンズ"""
    block = box(cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, z_seat, z_top)
    block = chamfer(edges_at_z(block, z_top), bevel)
    reach = (w + h) / 2 + pitch
    k = int(reach / math.sqrt(2) // pitch) + 1
    half = pitch / 2 - 0.1
    tools = []
    for sign in (1, -1):
        for i in range(-k, k + 1):
            g = prism_x(
                [(-depth, 0.0), (0.4, -half), (0.4, half)], -reach, reach
            )
            tools.append(
                (Pos(cx, cy, z_top) * Rot(0, 0, 45 * sign) * Pos(0, (i + 0.5) * pitch, 0) * g).solid()
            )
    return Part(block.cut(*tools).wrapped)


def build_canopy() -> None:
    hw = DOOR["pillarOuterX"]
    # 箱の上枠との見切り隙間を保つため、上端は扉上端で止める（zone の 328 ではなく 325.5）
    y0, y1, zf, cy = CANOPY["yBot"], min(CANOPY["yTop"], DOOR["topY"]), CANOPY["frontZ"], CANOPY["centerY"]
    fy0, fy1 = cy - 19.6, cy + 19.6
    prof = [
        (DATUM, y0), (zf - 11.5, y0), (zf - 6.5, y0 + 2.4), (zf - 5.2, y0 + 5.2), (zf - 1.6, y0 + 6.2),
        (zf, fy0), (zf, fy1), (zf - 1.6, y1 - 4.6), (zf - 5.0, y1 - 3.8), (zf - 6.4, y1 - 1.6),
        (zf - 11.0, y1), (DATUM, y1),
    ]
    body = prism_x(prof, -hw, hw, [0, 1.5, 1.2, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 1.2, 1.5, 0])
    body = body & plan_block(hw, DATUM - 1, zf, 3.0, y0 - 1, y1 + 1)

    seat = zf - 8.0
    cw, ch = CANOPY["centerPrismWidth"], CANOPY["centerPrismHeight"]
    kx, kw, kh = CANOPY["cornerPrismCenterX"], CANOPY["cornerPrismWidth"], CANOPY["cornerPrismHeight"]
    sx, sy, sw, sh = (CANOPY[k] for k in ("speakerCenterX", "speakerY", "speakerWidth", "speakerHeight"))
    body -= box(-cw / 2, cw / 2, cy - ch / 2, cy + ch / 2, seat, zf + 5)
    border, spk_r = 5.0, 9.0
    for s in (-1, 1):
        body -= box(s * kx - kw / 2, s * kx + kw / 2, cy - kh / 2, cy + kh / 2, seat, zf + 5)
        body -= rrect(s * sx, sy, sw - 2 * border + 2, sh - 2 * border + 2, spk_r - border + 1, zf - 5, zf + 5)
        # パーツ割り線
        for x in ((cw / 2 + sx - sw / 2) / 2 + 1.5, (sx + sw / 2 + kx - kw / 2) / 2 - 0.5):
            body -= box(s * x - 0.4, s * x + 0.4, y0 - 1, y1 + 1, zf - 1.0, zf + 5)
    node("top_canopy_housing", body)

    trims = [ring(0, cy, cw, ch, 3.0, 3.0, zf, zf + 3.4, r_out=3.0, f_out=1.4, c_in=0.8)]
    for s in (-1, 1):
        trims.append(ring(s * kx, cy, kw, kh, 1.5, 3.0, zf, zf + 2.6, r_out=1.6, f_out=0.7, c_in=0.4))
    node("top_canopy_chrome_trim", *trims)

    n = CANOPY["centerPrismSegments"]
    seg = cw / n
    node("crown_prism_lens_C", *[
        diamond_lens((i - (n - 1) / 2) * seg, cy, seg - 0.8, ch - 0.6, seat, zf + 5.0) for i in range(n)
    ])
    corner = diamond_lens(kx, cy, kw - 0.6, kh - 0.6, seat, zf + 4.4, bevel=2.6, pitch=6.0, depth=2.3)
    node("crown_prism_lens_R", corner)
    node("crown_prism_lens_L", mirror_x(corner))

    speaker("upper", sx, sy, sw, sh, zf, zf + 4.2, zf - 5.0, zf + 1.4, border, spk_r)


def speaker(tag, cx, cy, w, h, z0, z1, z_grille, z_dome, border, r) -> None:
    """額縁（横ガード 3 本付き）と、球面で張り出したグリル"""
    iw, ih = w - 2 * border, h - 2 * border
    bezel = ring(cx, cy, iw, ih, border, border, z0, z1, r_in=r - border, r_out=r, f_out=1.8, c_in=1.0,
                 step=(0.62, z0 + (z1 - z0) * 0.45))
    for k in (-1, 0, 1):
        bar = Pos(cx, cy + k * ih / 4, z1 - 1.5) * Rot(0, 90, 0) * Cylinder(1.05, iw + border)
        bezel += bar
    # 縁で 2.6 mm 落ちる球面
    corner = math.hypot(iw / 2, ih / 2)
    R = (corner**2 + 2.6**2) / (2 * 2.6)
    dome = rrect(cx, cy, iw + 2, ih + 2, r - border + 1, z_grille, z_dome + 1)
    dome = dome & (Pos(cx, cy, z_dome - R) * Sphere(R))
    node(f"speaker_bezel_{tag}_R", bezel)
    node(f"speaker_bezel_{tag}_L", mirror_x(bezel))
    node(f"speaker_grille_{tag}_R", dome)
    node(f"speaker_grille_{tag}_L", mirror_x(dome))


# ---------------------------------------------------------------------------
# パネル額縁・リール窓


def panel_bezel(name, cy, w, h, bx, by, z1, ledge_z, z_step) -> None:
    """絵柄平面の外側だけに立つ段付き額縁。ledge は絵柄の裏で隙間を塞ぐ受け"""
    crest = by * 0.6  # 上段の見付け幅
    frame = ring(0, cy, w, h, bx, by, DATUM, z1, r_out=2.4, f_out=min(1.1, crest * 0.42),
                 c_in=min(0.9, crest * 0.34), step=(0.6, z_step))
    lip = 5.0
    ledge = box(-w / 2 - 0.5, w / 2 + 0.5, cy - h / 2 - 0.5, cy + h / 2 + 0.5, DATUM, ledge_z) - box(
        -w / 2 + lip, w / 2 - lip, cy - h / 2 + lip, cy + h / 2 - lip, 0, 60
    )
    node(name, frame + ledge)


def build_panels() -> None:
    panel_bezel("upper_panel_bezel", UPPER["centerY"], UPPER["artWidth"], UPPER["artHeight"],
                UPPER_BORDER, UPPER_BORDER, UPPER["frontZ"] + 6, UPPER["frontZ"] - 1.5, UPPER["frontZ"] + 2.6)
    vz = ZONE["displayVisor"]
    v_by = vz["height"] / 2 - VISOR["height"] / 2 - 0.2
    panel_bezel("display_visor_bezel", VISOR["centerY"], VISOR["width"], VISOR["height"],
                9.0, v_by, VISOR["frontZ"] + 5, VISOR["frontZ"] - 2, VISOR["frontZ"] + 2.2)
    panel_bezel("lower_panel_bezel", LOWER["centerY"], LOWER["width"], LOWER["height"],
                LOWER_BORDER, LOWER_BORDER, LOWER["frontZ"] + 6, LOWER["frontZ"] - 2, LOWER["frontZ"] + 2.6)

    nw = REELZ["noticeWindow"]
    node("notice_lamp_bezel", ring(
        nw["x"], nw["y"], nw["width"], nw["height"], 3.2, 3.2, DATUM, nw["frontZ"] + 3.4,
        r_out=3.2, f_out=1.2, c_in=0.8))


def build_reel_window() -> None:
    ow, oh, oz = REELS["windowOuterHW"], REELS["windowOuterHH"], REELS["windowOuterZ"]
    iw, ih, iz = REELS["windowInnerHW"], REELS["windowInnerHH"], REELS["windowInnerZ"]
    shell = box(-ow - SHROUD_WALL, ow + SHROUD_WALL, -oh - SHROUD_WALL, oh + SHROUD_WALL, iz, oz)
    # 内面の漏斗。両端を延長して共面の削り残しを避ける
    e = 1.0 / (oz - iz)

    def rect(k):
        w, h, z = iw + (ow - iw) * k, ih + (oh - ih) * k, iz + (oz - iz) * k
        return Face(Wire(Polyline((-w, -h, z), (w, -h, z), (w, h, z), (-w, h, z), close=True).edges()))

    node("reel_window_shroud", shell - loft([rect(-e), rect(1 + e)], ruled=True))
    t = REELZ["bezelThickness"]
    node("reel_window_chrome_bezel", ring(
        0, 0, 2 * ow, 2 * oh, t, t, oz - 0.5, oz + 4.6, r_out=4.0, f_out=2.0, c_in=1.6))

    # リール間の仕切り。両端はシュラウドの壁の中で止める
    dw, zb, zf = REELS["dividerWidth"], REELS["dividerZBack"], REELS["dividerZFront"]
    end = oh + SHROUD_WALL * 0.5
    parts = []
    for s in (-1, 1):
        x = s * REELS["dividerX"]
        parts.append(prism_y(
            [(x - dw / 2, zb), (x + dw / 2, zb), (x + dw / 2, zf), (x - dw / 2, zf)], -end, end,
            [0.3, 0.3, 1.1, 1.1]))
    node("reel_dividers", *parts)


# ---------------------------------------------------------------------------
# 操作部


def build_deck():
    a, b, f, cb, ck = (DECK[k] for k in ("shelfA", "shelfB", "faceB", "chinBottom", "chinBack"))
    hw = DOOR["pillarOuterX"]
    reveal = ck[1] + 6.0  # 顎裏の影溝（下パネル額縁の上に暗い見切りを作る）
    prof = [(DATUM, a[1]), a, b, f, cb, ck, (ck[0], reveal), (DATUM, reveal)]
    radii = [0, 0, 14.0, 10.0, 5.0, 1.5, 0, 0]
    body = prism_x(prof, -hw, hw, radii)
    body = body & plan_block(hw, DATUM - 1, DECK["maxZ"] + 1, 14.0, cb[1] - 1, a[1] + 1)
    # 側端の稜線。平面形の丸みと断面の交線を面取りして手当たりを落とす
    side = [
        e for e in body.edges()
        if e.bounding_box().max.Z > ck[0] + 0.5 and e.bounding_box().min.Z > a[0] - 0.01
        and min(abs(abs(e.center().X) - hw), 1e9) < 15 and abs(e.tangent_at(0.5).X) < 0.95
        and e.bounding_box().size.X < 15
        and not (e.bounding_box().size.Z < 1e-3 and e.bounding_box().size.X < 1e-3)
    ]
    body = soften(body, side, (2.4, 1.6, 1.0), "control_deck_body sides")
    node("control_deck_body", body)

    # クロムの両端フープ + 顎のバンパー
    start = np.array(a, float) + (np.array(b, float) - a) * 0.16
    chain = [tuple(start), tuple(b), tuple(f), tuple(cb), (ck[0] + 20.0, cb[1])]
    hoop_x = hw - 19.0
    trims = []
    for s in (-1, 1):
        x0, x1 = sorted((s * hoop_x, s * (hoop_x + 4.4)))
        band = chain_band(chain, [0, 14.0, 10.0, 5.0, 0], 1.8, 1.0, x0, x1)
        trims.append(band)
    chin = deck_frame(f, cb, 0.5, 0)
    bar = rrect(0, 0, 2 * hoop_x - 6, 4.6, 2.2, -1.0, 2.4, None)
    bar = fillet(edges_at_z(bar, 2.4), 1.3)
    trims.append(chin.location * bar)
    node("control_deck_chrome_trim", *trims)

    # ストップボタンの段付きプレート（ボタン座は一段低い逃げだけ。ボタンは Three.js 側）
    sp, sb = DECK["stopPlate"], DECK["stopButtons"]
    fr = deck_frame(b, f, sp["s"], 0)
    w, d = sp["width"], sp["depth"]
    low = rrect(0, 0, w, d, 6.0, -1.0, STOP_SEAT)
    high = rrect(0, 0, w - 9, d - 7, 4.0, STOP_SEAT - 0.5, STOP_TOP)
    high = chamfer(edges_at_z(high, STOP_TOP), 0.6)
    plate = low + high
    for x in sb["xs"]:
        plate -= Pos(x, 0, STOP_SEAT) * Cylinder(
            sb["outerDiameter"] / 2 + 1.0, 5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    node("stop_console_plate", fr.location * plate)
    rim = ring(0, 0, w, d, 3.0, 3.0, -1.0, STOP_TOP + 0.7, r_in=6.0, r_out=9.0, f_out=1.4, c_in=0.6)
    node("stop_console_rim", fr.location * rim)

    build_coin_hardware(a, b, f)
    return body


def build_coin_hardware(a, b, f) -> None:
    cs = DECK["coinSlot"]
    fr = deck_frame(a, b, cs["s"], cs["x"])
    w, d, sl, sw = cs["width"], cs["depth"], cs["slitHeight"], cs["slitWidth"]
    top = 21.0
    flange = chamfer(edges_at_z(rrect(0, 0, w, d, 5.0, -1.0, 3.2), 3.2), 1.2)
    tower = Part(loft([
        Pos(0, 0, 3.0) * RectangleRounded(w - 7, d - 5, 5.0),
        Pos(0, 0, 9.0) * RectangleRounded(w - 11, d - 6, 5.0),
        Pos(0, 0, top) * RectangleRounded(w - 20, d - 8, 5.0),
    ], ruled=True).wrapped)
    tower = fillet(edges_at_z(tower, top), 1.8)
    liner_w, liner_l = sw + 3.2, sl + 3.0
    body = flange + tower - rrect(0, 0, liner_w, liner_l, 1.4, top - 15, top + 5)
    node("coin_slot_tower", fr.location * body)
    liner = rrect(0, 0, liner_w, liner_l, 1.4, top - 15, top + 0.7)
    liner -= box(-sw / 2, sw / 2, -sl / 2, sl / 2, top - 13, top + 5)
    lead = [e for e in edges_at_z(liner, top + 0.7)]
    liner = chamfer(lead, 0.45)
    node("coin_slot_slit", fr.location * liner)

    cr = DECK["coinReturn"]
    fr = deck_frame(a, b, cr["s"], cr["x"])
    w, d = cr["width"], cr["depth"]
    bw, bd = w - 7, d - 7
    bezel = ring(0, 0, bw, bd, 3.5, 3.5, -1.0, 3.4, r_in=3.0, r_out=5.0, f_out=1.4, c_in=0.7)
    bezel += rrect(0, 0, bw + 1, bd + 1, 3.0, -1.0, 0.6)
    node("coin_return_bezel", fr.location * bezel)
    btn = rrect(0, 0, bw - 0.9, bd - 0.9, 2.6, 0.6, 5.2)
    node("coin_return_btn", fr.location * fillet(edges_at_z(btn, 5.2), 1.3))

    dk = DECK["doorKey"]
    fr = deck_frame(b, f, dk["s"], dk["x"])
    r = dk["outerDiameter"] / 2
    up = (Align.CENTER, Align.CENTER, Align.MIN)
    bz = Pos(0, 0, -1) * Cylinder(r, 4.6, align=up)
    bz = fillet(edges_at_z(bz, 3.6), 1.6)
    bz -= Pos(0, 0, 0.8) * Cylinder(r - 4.6, 10, align=up)
    _, inn = top_loops(bz, 3.6)
    bz = chamfer(inn, 0.7)
    node("door_key_bezel", fr.location * bz)
    cyl = Pos(0, 0, 0.8) * Cylinder(r - 5.1, 3.6, align=up)
    cyl = chamfer(edges_at_z(cyl, 4.4), 0.7)
    cyl -= rrect(0, 0, 2.2, 9.4, 0.5, 1.6, 9) + rrect(0.9, 1.4, 2.6, 2.4, 0.4, 1.6, 9)
    node("door_key_cylinder", fr.location * cyl)


# ---------------------------------------------------------------------------
# 下皿


def build_tray() -> None:
    ow, iw = TRAY["outerWidth"] / 2, TRAY["innerWidth"] / 2
    zf, zi, zb = TRAY["maxZ"], TRAY["innerFrontZ"], TRAY["backZ"]
    yb, yf, rim = TRAY["floorOuterY"], TRAY["floorInnerY"], TRAY["frontRimTopY"]
    cheek = TRAY["yTop"] - 4.0  # 側壁の付け根の高さ
    corner = 26.0
    prof = [(DATUM, yb), (zf, yb), (zf, rim), (zi - 8, rim), (zb + 20, cheek), (DATUM, cheek)]
    body = prism_x(prof, -ow, ow, [0, 0, 0, 26.0, 20.0, 0]) & plan_block(ow, DATUM - 1, zf, corner, yb - 1, cheek + 1)
    bottom = [
        e for e in body.edges()
        if e.bounding_box().max.Y < yb + 1e-3 and e.bounding_box().max.Z > DATUM + 0.01
    ]
    body = soften(body, bottom, (9.0, 7.0, 4.0), "lower_tray_body bottom")

    # 本物のくり抜き。床で innerWidth を確保し、上へ 3° 開く
    depth = cheek - yf + 20
    plan = Plane((0, yf, 0), x_dir=(1, 0, 0), z_dir=(0, 1, 0))  # 局所 y = -Z
    r = corner - (ow - iw) + 4.0
    zc0 = DATUM - 40.0
    sketch = plan * Pos(0, -(zi + zc0) / 2, 0) * RectangleRounded(2 * iw, zi - zc0, r)
    cavity = Part(extrude(sketch, depth, dir=(0, 1, 0), taper=-3.0).wrapped)
    floor_loop = [e for e in cavity.edges() if e.bounding_box().max.Y < yf + 1e-3]
    cavity = soften(cavity, floor_loop, (7.0, 5.0, 3.0), "lower_tray cavity floor")
    body = body - cavity

    # リップ: 上面に接する外周・内周の稜線をまとめて丸める
    lip = []
    for fc in body.faces():
        n, c = fc.normal_at(), fc.center()
        if n.Y > 0.5 and c.Y > rim - 1.0:
            lip += [e for e in fc.edges() if e.bounding_box().max.Z > DATUM + 0.01]
    lip = [e for e in lip if not (e.geom_type == GeomType.LINE and abs(e.tangent_at(0.5).X) > 0.99
                                  and e.length < (ow - iw) + 6)]
    body = soften(body, lip, (4.0, 3.0, 2.0, 1.2), "lower_tray_body lip")

    # 背板（払い出し口付き）。リップの丸めと干渉しないよう後から足す
    ch = TRAY["payoutChute"]
    back = box(-iw - 5, iw + 5, yf - 5, cheek - 6, DATUM, zb)
    back -= rrect(ch["x"], ch["y"], ch["width"], ch["height"], 4.0, 0, 60)
    body = body + back

    # 滑り止め: 床面 yf を基準に溝だけを彫る（リブの頂点 = floorInnerY）
    n = 19
    for i in range(n):
        x = (i - (n - 1) / 2) * 12.0
        body -= box(x - 1.5, x + 1.5, yf - 0.8, yf + 0.5, zb + 40, zi - 14)
    node("lower_tray_body", body)

    # 前面〜両角を包むクロムの当て
    ry, rh, proud = (rim + yb) / 2 + 11.0, 10.0, 3.2
    rail = plan_block(ow + proud, 46, zf + proud, corner + proud, ry - rh / 2, ry + rh / 2)
    rail -= plan_block(ow - 2, 40, zf - 2, corner - 2, ry - rh, ry + rh)
    outer_edges = [
        e for e in rail.edges()
        if (abs(e.center().Y - ry) > rh / 2 - 0.01)
        and max(abs(e.position_at(0.5).X) - (ow + 0.5), e.position_at(0.5).Z - (zf + 0.5)) > 0
        or (e.geom_type == GeomType.CIRCLE and e.radius > corner)
    ]
    rail = soften(rail, outer_edges, (2.4, 1.8, 1.0), "lower_tray_chrome_rail")
    node("lower_tray_chrome_rail", rail)

    build_chute(ch, yf, zb)
    build_drain_lever(ow)
    speaker("lower", TRAY["speakerCenterX"], TRAY["speakerY"], TRAY["speakerWidth"], TRAY["speakerHeight"],
            DATUM, DATUM + 8.6, DATUM + 0.5, DATUM + 5.6, 5.0, LOW_SPK_R)


def build_chute(ch, floor_y, zb) -> None:
    x, y, w, h, zr = ch["x"], ch["y"], ch["width"], ch["height"], ch["recessBackZ"]
    t = CHUTE_WALL
    shell = box(x - w / 2 - t, x + w / 2 + t, y - h / 2 - t, y + h / 2 + t, zr - t, DATUM)
    flange = ring(x, y, w, h, 5.0, 5.0, zb, zb + 3.4, r_in=4.0, r_out=7.0, f_out=1.5, c_in=1.0)
    bore = rrect(x, y, w, h, 4.0, zr, 60)
    shell = (shell - bore) + flange
    node("payout_chute_housing", shell)

    # 斜めのステンレス樋: 口の中 → 曲げ → 皿の床へ接地
    lip_y = y - h / 2 + 1.4
    path = [(zr + 1.0, lip_y + 8.6), (zb + 7.0, lip_y), (zb + 25.0, floor_y + 0.9), (zb + 32.0, floor_y + 0.25)]
    radii = [0, 10.0, 8.0, 0]
    half = w / 2 - 4.0
    sheet = chain_band(path, radii, 0.0, 1.2, x - half, x + half)
    up = offset_chain(path, 3.2)
    skirt_pts = [*up, (path[-1][0], floor_y - 0.3), (zb + 4.4, floor_y - 0.3),
                 (zb + 4.4, lip_y - 0.8), (path[0][0], path[0][1] - 1.2)]
    skirt_r = [0, 13.2, 4.8, 0, 0, 0, 0, 0]
    ramp = sheet
    for s in (-1, 1):
        x0, x1 = sorted((x + s * (half - 0.2), x + s * (half + 1.2)))
        ramp += prism_x(skirt_pts, x0, x1, skirt_r)
    node("payout_chute_ramp", ramp)


def build_drain_lever(ow) -> None:
    d = TRAY["drainLever"]
    assert abs(d["x"] - ow) < 1e-6
    # 局所 x = +Z, 局所 y = +Y, 局所 z = +X（皿の右外側面から外向き）
    fr = Plane((d["x"], d["y"], d["z"]), x_dir=(0, 0, -1), z_dir=(1, 0, 0))
    plate = rrect(0, 0, 38, 11, 4.0, -1.0, 2.0)
    plate = chamfer(edges_at_z(plate, 2.0), 0.6)
    plate -= rrect(0, 0, 28, 4.4, 2.0, 0.6, 5)
    stem = rrect(-5, 0, 6, 4.0, 1.0, 0.3, 4.0)
    knob = fillet(edges_at_z(rrect(-5, 0, 11, 9.4, 2.0, 2.6, 9.0), 9.0), 1.4)
    for k in (-1, 0, 1):
        knob -= box(-5 + k * 2.6 - 0.5, -5 + k * 2.6 + 0.5, -10, 10, 8.3, 12)
    node("coin_drain_lever", fr.location * (plate + stem + knob))


# ---------------------------------------------------------------------------
# 複数部品で共有する意匠寸法

SHROUD_WALL = 3.5  # リール窓シュラウドの肉厚（化粧ベゼル 4.5 mm の下に隠れる）
CHUTE_WALL = 2.5
PILLAR_Z = 33.0  # 柱の主稜
PRISM_SEAT_Z = 28.5
LOW_SPK_R = 9.0
UPPER_BORDER = UPPER["centerY"] - UPPER["artHeight"] / 2 - ZONE["upperPanel"]["yBot"] - 0.4
LOWER_BORDER = ZONE["lowerPanel"]["height"] / 2 - LOWER["height"] / 2 - 0.5
STOP_SEAT, STOP_TOP = 2.2, 3.0  # 斜面からの法線方向の高さ
SOFTEN_LOG: list[str] = []


def soften(part, edges, radii, label):
    """与えた半径を大きい順に試し、妥当な単一ソリッドになった最初のものを採る"""
    for r in radii:
        try:
            out = fillet(edges, r)
            if out.is_valid and out.volume > 0 and len(out.solids()) == len(part.solids()):
                SOFTEN_LOG.append(f"{label}: R{r}")
                return out
        except Exception:  # OCC はフィレット不能を種々の例外で返す
            continue
    SOFTEN_LOG.append(f"{label}: FAILED (sharp)")
    return part


def drum_apothem() -> float:
    return MM / 2 / math.tan(math.pi / MAX_FRAMES)


def drum_radius() -> float:
    return MM / 2 / math.sin(math.pi / MAX_FRAMES)


def reel_drop() -> float:
    """cabinet-spec.ts reelSightDrop()（視差補正でリールを下げる量）と同じ式 [mm]"""
    c = S["camera"]
    return REELZ["frontZ"] * (c["viewCenterY"] + c["rise"]) / c["distance"]


def build_all() -> None:
    build_outer_box()
    build_chassis()
    deck = build_deck()
    build_pillars(deck)
    build_hinges()
    build_canopy()
    build_panels()
    build_reel_window()
    build_tray()
    missing, extra = set(REQUIRED_NODES) - NODES.keys(), NODES.keys() - set(REQUIRED_NODES)
    assert not missing and not extra, f"missing={missing} extra={extra}"


# ---------------------------------------------------------------------------
# B-rep → 三角形（解析法線 + 折り目分割 + ワールド寸法のボックス UV）


def mesh_solid(solid, lin, ang):
    BRepMesh_IncrementalMesh(solid.wrapped, lin, False, ang, True)
    pos, nrm, planar, tris = [], [], [], []
    off = 0
    for face in solid.faces():
        loc = TopLoc_Location()
        poly = BRep_Tool.Triangulation_s(face.wrapped, loc)
        if poly is None:
            raise RuntimeError("untriangulated face")
        trsf = loc.Transformation()
        cnt = poly.NbNodes()
        p = np.array([(q.X(), q.Y(), q.Z()) for q in (poly.Node(i).Transformed(trsf) for i in range(1, cnt + 1))])
        t = np.array(poly.InternalTriangles(), dtype=np.int64).reshape(-1, 3) - 1
        if face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
            t = t[:, [0, 2, 1]]
        g = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
        flat = face.geom_type == GeomType.PLANE
        if flat:
            m = g.sum(axis=0)
            n = np.tile(m / np.linalg.norm(m), (cnt, 1))
        else:
            acc = np.zeros_like(p)
            for k in range(3):
                np.add.at(acc, t[:, k], g)
            acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
            prop, pt, vec = BRepGProp_Face(face.wrapped), gp_Pnt(), gp_Vec()
            n = acc.copy()
            for i in range(cnt):
                uv = poly.UVNode(i + 1)
                prop.Normal(uv.X(), uv.Y(), pt, vec)
                v = np.array((vec.X(), vec.Y(), vec.Z()))
                L = np.linalg.norm(v)
                # 特異点では面積加重の幾何法線に倒す
                if L > 1e-9 and (v / L) @ acc[i] > 0.2:
                    n[i] = v / L
        pos.append(p); nrm.append(n); planar.append(np.full(cnt, flat)); tris.append(t + off)
        off += cnt
    pos, nrm, planar, tris = np.vstack(pos), np.vstack(nrm), np.concatenate(planar), np.vstack(tris)

    # 位置で溶接した番号
    _, weld = np.unique(np.round(pos / 1e-4).astype(np.int64), axis=0, return_inverse=True)
    weld = weld.ravel()
    w = weld[tris]
    tris = tris[(w[:, 0] != w[:, 1]) & (w[:, 1] != w[:, 2]) & (w[:, 0] != w[:, 2])]

    # 折り目角以内で出会う曲面どうしだけ法線を平均する。平面の法線は決して動かさない
    cos_c, cos_t = math.cos(math.radians(CREASE_DEG)), math.cos(math.radians(4.0))
    order = np.argsort(weld, kind="stable")
    bounds = np.flatnonzero(np.diff(weld[order])) + 1
    out = nrm.copy()
    for grp in np.split(order, bounds):
        if len(grp) < 2 or planar[grp].all():
            continue
        N = nrm[grp]
        for a, i in enumerate(grp):
            if planar[i]:
                continue
            dots = N @ N[a]
            snap = [j for j, g in enumerate(grp) if planar[g] and dots[j] > cos_t]
            if snap:
                out[i] = N[max(snap, key=lambda j: dots[j])]
                continue
            v = N[(dots > cos_c) & ~planar[grp]].sum(axis=0)
            out[i] = v / np.linalg.norm(v)
    return pos, out, tris, weld


def to_render_mesh(parts) -> trimesh.Trimesh:
    P, N, T, off = [], [], [], 0
    for pos, nrm, tris, _ in parts:
        P.append(pos); N.append(nrm); T.append(tris + off); off += len(pos)
    P, N, T = np.vstack(P) / MM, np.vstack(N), np.vstack(T)

    # 三角形ごとの主軸でボックス投影。UV は koma 単位のワールド座標
    c = N[T].mean(axis=1)
    pref = np.array([0.001, 0.0, 0.002])  # 45° 面の同点を安定に割る
    axis = np.argmax(np.round(np.abs(c), 3) + pref, axis=1)
    sign = np.where(c[np.arange(len(c)), axis] >= 0, 1.0, -1.0)
    corner_p, corner_n = P[T].reshape(-1, 3), N[T].reshape(-1, 3)
    ax, sg = np.repeat(axis, 3), np.repeat(sign, 3)
    x, y, z = corner_p.T
    u = np.select([ax == 0, ax == 1, ax == 2], [-sg * z, x, sg * x])
    v = np.select([ax == 0, ax == 1, ax == 2], [y, -sg * z, y])
    key = np.column_stack([
        np.round(corner_p * 1e5), np.round(corner_n * 2e3), np.round(u * 1e5), np.round(v * 1e5),
    ]).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    # trimesh は glTF 書き出しで v を反転する。GLB の生値が「上向き +v」になるよう先に反転しておく
    # （three.js の CanvasTexture 既定 flipY=true とそのまま噛み合う）
    uv = np.column_stack([u, 1.0 - v])[first]
    mat = trimesh.visual.material.PBRMaterial(baseColorFactor=[200, 202, 208, 255], metallicFactor=0.2,
                                              roughnessFactor=0.5, name="cad_neutral")
    return trimesh.Trimesh(
        vertices=corner_p[first], faces=inv.ravel().reshape(-1, 3), vertex_normals=corner_n[first],
        visual=trimesh.visual.TextureVisuals(uv=uv, material=mat), process=False, validate=False)


def compact_indices(glb: bytes) -> bytes:
    """trimesh が uint32 で書く三角形番号を uint16 に詰め直す（glTF コア仕様の範囲・無損失）"""
    json_len = struct.unpack_from("<I", glb, 12)[0]
    doc = json.loads(glb[20 : 20 + json_len])
    blob = glb[20 + json_len + 8 :]
    index_views = {}
    for m in doc["meshes"]:
        for prim in m["primitives"]:
            acc = doc["accessors"][prim["indices"]]
            if acc["componentType"] == 5125 and max(acc["max"]) < 65535 and not acc.get("byteOffset"):
                acc["componentType"] = 5123
                index_views[acc["bufferView"]] = acc["count"]
    out = bytearray()
    for i, view in enumerate(doc["bufferViews"]):
        start = view.get("byteOffset", 0)
        data = blob[start : start + view["byteLength"]]
        if i in index_views:
            data = np.frombuffer(data, "<u4", count=index_views[i]).astype("<u2").tobytes()
        view["byteOffset"], view["byteLength"] = len(out), len(data)
        out += data + b"\0" * (-len(data) % 4)
    doc["buffers"] = [{"byteLength": len(out)}]
    head = json.dumps(doc, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    return (struct.pack("<4sII", b"glTF", 2, 28 + len(head) + len(out))
            + struct.pack("<I4s", len(head), b"JSON") + head
            + struct.pack("<I4s", len(out), b"BIN\0") + bytes(out))


def closed_oriented(weld_tris: np.ndarray) -> bool:
    """全有向エッジが逆向きと釣り合う = 水密かつ向きが一貫"""
    e = np.vstack([weld_tris[:, [0, 1]], weld_tris[:, [1, 2]], weld_tris[:, [2, 0]]])
    n = int(weld_tris.max()) + 1
    fwd = np.sort(e[:, 0] * n + e[:, 1])
    rev = np.sort(e[:, 1] * n + e[:, 0])
    return bool(np.array_equal(fwd, rev))


# 曲面の分割 [mm, rad]。大物・小物で見えの密度が揃うように部品別に与える
FINE = (0.1, 0.62)
TOLERANCE = {
    "outer_cabinet_box": (0.15, 0.6),
    "door_chassis_body": (0.15, 0.9), "door_hinges": (0.12, 0.8),
    "speaker_grille_upper_L": (0.08, 0.24), "speaker_grille_upper_R": (0.08, 0.24),
    "speaker_grille_lower_L": (0.08, 0.24), "speaker_grille_lower_R": (0.08, 0.24),
    "lower_tray_body": (0.08, 0.4),
    "control_deck_body": (0.08, 0.27), "control_deck_chrome_trim": (0.08, 0.3),
    "top_canopy_housing": (0.08, 0.4),
    "door_side_pillar_L": (0.06, 0.4), "door_side_pillar_R": (0.06, 0.4),
}


# ---------------------------------------------------------------------------
# 監査


def common_volume(a, b) -> float:
    ba, bb = a.bounding_box(), b.bounding_box()
    if any(getattr(ba.min, k) >= getattr(bb.max, k) or getattr(bb.min, k) >= getattr(ba.max, k) for k in "XYZ"):
        return 0.0
    res = a & b
    return 0.0 if res is None else sum(s.volume for s in res.solids())


def audit_keepouts() -> list[str]:
    """Three.js が動的部品を置く空間に CAD が入り込んでいないか"""
    checks: list[tuple[str, object, list[str]]] = []
    allnodes = list(NODES)
    ap, R, drop = drum_apothem(), drum_radius(), reel_drop()
    pitch = REELS["widthMm"] + REELS["gapMm"]
    for i in range(REELS["count"]):
        x = (i - (REELS["count"] - 1) / 2) * pitch
        drum = Pos(x, -drop, -ap) * Rot(0, 90, 0) * Cylinder(R, REELS["widthMm"])
        checks.append((f"reel drum {i} (R{R:.1f}, {MAX_FRAMES} frames)", drum, allnodes))
    ow, oh = REELS["windowOuterHW"], REELS["windowOuterHH"]
    checks.append(("reel tunnel z -315..26", box(-ow, ow, -oh, oh, -315, REELS["windowOuterZ"]),
                   ["door_chassis_body", "outer_cabinet_box"]))
    checks.append(("reel window sight cone", box(-REELS["windowInnerHW"], REELS["windowInnerHW"],
                   -REELS["windowInnerHH"], REELS["windowInnerHH"], -20, 80),
                   [n for n in allnodes if n != "reel_dividers"]))
    fh = REELZ["faceHalfWidth"]
    checks.append(("faceplate region above z=24", box(-fh, fh, REELZ["yBot"], REELZ["yTop"], DATUM, 80),
                   ["door_chassis_body", "door_side_pillar_L", "door_side_pillar_R"]))

    def art(name, cy, w, h, z, z1=60):
        checks.append((name, box(-w / 2, w / 2, cy - h / 2, cy + h / 2, z, z1), allnodes))

    art("upper art/glass (z>24.5)", UPPER["centerY"], UPPER["artWidth"], UPPER["artHeight"], UPPER["frontZ"] - 1.5)
    art("visor plane (z 25..38)", VISOR["centerY"], VISOR["width"], VISOR["height"], VISOR["frontZ"] - 2, 38)
    lw = LOWER["width"] / 2
    checks.append(("lower art/glass (z 28..42)", box(-lw, lw, LOWER["centerY"] - LOWER["height"] / 2,
                   LOWER["centerY"] + LOWER["height"] / 2, LOWER["frontZ"] - 2, DECK["chinBack"][0]), allnodes))
    nw = REELZ["noticeWindow"]
    checks.append(("notice window", box(nw["x"] - nw["width"] / 2, nw["x"] + nw["width"] / 2,
                   nw["y"] - nw["height"] / 2, nw["y"] + nw["height"] / 2, DATUM, 60), allnodes))
    a, b, f = DECK["shelfA"], DECK["shelfB"], DECK["faceB"]
    up = (Align.CENTER, Align.CENTER, Align.MIN)
    sb = DECK["stopButtons"]
    for x in sb["xs"]:
        checks.append((f"stop button x={x:+.0f}", deck_frame(b, f, sb["s"], x).location * Pos(0, 0, STOP_SEAT)
                       * Cylinder(sb["outerDiameter"] / 2, 25, align=up), allnodes))
    lv, mb, ob, pb = DECK["lever"], DECK["maxBet"], DECK["oneBet"], DECK["payoutBtn"]
    checks.append(("start lever", deck_frame(b, f, lv["s"], lv["x"]).location
                   * Cylinder(lv["baseDiameter"] / 2, 60, align=up), allnodes))
    for nm, d in (("MAX BET", mb), ("1-BET", ob)):
        checks.append((nm, deck_frame(a, b, d["s"], d["x"]).location
                       * Box(d["width"], d["depth"], 20, align=up), allnodes))
    checks.append(("payout button", deck_frame(a, b, pb["s"], pb["x"]).location
                   * Cylinder(pb["diameter"] / 2, 20, align=up), allnodes))
    iw = TRAY["innerWidth"] / 2
    checks.append(("medal volume (front of ramp)", box(-iw + 10, iw - 10, TRAY["floorInnerY"], TRAY["frontRimTopY"],
                   TRAY["backZ"] + 33, TRAY["innerFrontZ"] - 10), allnodes))

    lines = []
    for name, vol, targets in checks:
        hits = []
        for t in targets:
            v = sum(common_volume(s, k) for s in NODES[t] for k in vol.solids())
            if v > 0.01:
                hits.append(f"{t}={v:.2f}mm3")
        lines.append(f"  {'OK  ' if not hits else 'FAIL'} {name}" + (f"  <- {', '.join(hits)}" if hits else ""))
    return lines


def audit_coplanar() -> list[str]:
    """別ノードの同じ向き・同じ高さの平面が重なる箇所（Z ファイティング源）を探す"""
    planes = []
    for name, solids in NODES.items():
        for s in solids:
            for fc in s.faces().filter_by(GeomType.PLANE):
                n = fc.normal_at()
                planes.append((name, fc, np.array((n.X, n.Y, n.Z)), n.dot(Vector(fc.center())), fc.bounding_box()))
    buckets: dict[tuple, list] = {}
    for i, (_, _, n, d, _) in enumerate(planes):
        base = tuple(np.round(n, 3) + 0.0)
        for dd in (math.floor(d / 0.05), math.floor(d / 0.05) + 1):
            buckets.setdefault((*base, dd), []).append(i)
    seen, lines = set(), []
    for ids in buckets.values():
        for ai, i in enumerate(ids):
            for j in ids[ai + 1:]:
                A, B = planes[i], planes[j]
                if A[0] == B[0] or (i, j) in seen or abs(A[3] - B[3]) > 0.02:
                    continue
                seen.add((i, j))
                if any(getattr(A[4].min, k) > getattr(B[4].max, k) + 1e-3
                       or getattr(B[4].min, k) > getattr(A[4].max, k) + 1e-3 for k in "XYZ"):
                    continue
                res = A[1] & B[1]
                area = 0.0 if res is None else sum(q.area for q in res.faces())
                if area > 0.05:
                    c = res.faces()[0].center()
                    lines.append(f"  FAIL {A[0]} / {B[0]}: {area:.2f} mm2 n={np.round(A[2], 2)} "
                                 f"at ({c.X:.1f},{c.Y:.1f},{c.Z:.1f})")
    return lines or ["  OK   no same-facing coplanar overlap between nodes"]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", type=Path, default=OUT_PATH)
    ap.add_argument("--no-audit", action="store_true", help="干渉・共面監査を省く")
    args = ap.parse_args()
    t0 = time.time()
    build_all()

    scene = trimesh.Scene()
    rows, ok = [], True
    for name in REQUIRED_NODES:
        lin, ang = TOLERANCE.get(name, FINE)
        parts, closed, valid = [], True, True
        for solid in NODES[name]:
            valid &= bool(solid.is_valid) and solid.volume > 0
            part = mesh_solid(solid, lin, ang)
            closed &= closed_oriented(part[3][part[2]])
            parts.append(part)
        mesh = to_render_mesh(parts)
        scene.add_geometry(mesh, node_name=name, geom_name=name)
        rows.append((name, len(NODES[name]), closed, valid))
        ok &= closed and valid
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(compact_indices(scene.export(file_type="glb", include_normals=True)))

    # 書き出した GLB を読み直して検証する
    loaded = trimesh.load(args.out, force="scene", process=False)
    print(f"CAD kernel : build123d {version('build123d')} / OpenCASCADE B-rep")
    print(f"spec       : {S['meta']['name']} v{S['meta']['version']}  ({MM} mm = 1 koma)")
    for line in SOFTEN_LOG:
        print(f"fillet     : {line}")
        ok &= "FAILED" not in line
    print(f"\n{'node':<26}{'sol':>4}{'tris':>7}{'verts':>7}  wtr brep  bbox mm  X | Y | Z")
    total = verts = 0
    for name, n_solid, closed, valid in rows:
        tf, geom = loaded.graph[name]
        m = loaded.geometry[geom]
        assert np.allclose(tf, np.eye(4))
        p = np.asarray(m.vertices) * MM
        _, weld = np.unique(np.round(p / 2e-3).astype(np.int64), axis=0, return_inverse=True)
        w = weld.ravel()[m.faces]
        w = w[(w[:, 0] != w[:, 1]) & (w[:, 1] != w[:, 2]) & (w[:, 0] != w[:, 2])]
        closed &= closed_oriented(w)
        ok &= closed
        # 面の巻き方向と頂点法線の整合
        fn = np.cross(p[m.faces[:, 1]] - p[m.faces[:, 0]], p[m.faces[:, 2]] - p[m.faces[:, 0]])
        L = np.linalg.norm(fn, axis=1)
        big = L > 1e-3
        vn = np.asarray(m.vertex_normals)[m.faces][big]
        agree = np.einsum("ijk,ik->ij", vn, fn[big] / L[big][:, None]).min()
        lo, hi = p.min(axis=0), p.max(axis=0)
        total += len(m.faces); verts += len(p)
        rng = " | ".join(f"{a:8.2f}..{b:8.2f}" for a, b in zip(lo, hi))
        print(f"{name:<26}{n_solid:>4}{len(m.faces):>7}{len(p):>7}  {'yes' if closed else 'NO '} "
              f"{'ok ' if valid else 'BAD'}  {rng}" + (f"  minN.F={agree:.2f}" if agree < 0.7 else ""))
    size = args.out.stat().st_size
    names = set(loaded.graph.nodes_geometry)
    checks = [
        (f"nodes {len(names)}/{len(REQUIRED_NODES)}", names == set(REQUIRED_NODES)),
        (f"total triangles {total:,} (20,000-55,000)", 20_000 <= total <= 55_000),
        (f"total vertices {verts:,}", True),
        (f"file size {size:,} bytes (<= 1.5 MB)", size <= 1_500_000),
    ]
    print()
    for label, good in checks:
        print(f"{'OK  ' if good else 'FAIL'} {label}")
        ok &= good
    if not args.no_audit:
        print("\nKeep-out audit (B-rep intersection volume):")
        keep = audit_keepouts()
        print("\n".join(keep))
        print("Coplanar (Z-fighting) audit:")
        cop = audit_coplanar()
        print("\n".join(cop))
        ok &= not any("FAIL" in line for line in keep + cop)
    print(f"\n{'PASS' if ok else 'FAIL'}  {args.out}  ({time.time() - t0:.1f}s)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
