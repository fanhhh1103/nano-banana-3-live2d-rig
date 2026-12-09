#!/usr/bin/env python3
"""
B27 DeepSeek Live2D — Surgical 21-Part Live2D Asset Extractor & Rig Manifest Builder.
Processes the 10 Nano Banana 3 2K sheets in raw_flow/ into tight-cropped,
zero-fringe RGBA PNGs in assets/parts/ plus rig_manifest.json.
"""
import json
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

BASE_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = BASE_DIR / "raw_flow"
PARTS_DIR = BASE_DIR / "assets" / "parts"
REF_DIR = BASE_DIR / "docs" / "qa"


def chroma_key_green(img: Image.Image) -> np.ndarray:
    """High-precision green chroma key removal with zero green fringe & edge despill."""
    rgba = np.array(img.convert("RGBA"), dtype=np.float32)
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    rb_max = np.maximum(r, b)
    green_excess = g - rb_max

    # Tight but smooth transition for crisp anime ink lines
    low_t = 14.0
    high_t = 82.0
    alpha = 1.0 - np.clip((green_excess - low_t) / (high_t - low_t), 0.0, 1.0)
    alpha = np.where(alpha < 0.04, 0.0, alpha)
    alpha = np.where(alpha > 0.97, 1.0, alpha)

    # Remove green color spill cleanly on boundary pixels
    spill = np.maximum(0.0, g - rb_max)
    g_clean = g - spill

    edge = (alpha > 0.04) & (alpha < 0.97)
    safe_a = np.where(edge, np.maximum(alpha, 0.22), 1.0)
    # Un-premultiply green background (0, 255, 0) from edge pixels
    r_out = np.where(edge, np.clip(r / safe_a, 0, 255), r)
    b_out = np.where(edge, np.clip(b / safe_a, 0, 255), b)
    g_out = np.where(edge, np.minimum(g_clean / safe_a, np.maximum(r_out, b_out)), g_clean)

    # Zero RGB where fully transparent so linear texture filtering never bleeds green
    vis = alpha > 0.0
    out = np.zeros_like(rgba, dtype=np.uint8)
    out[..., 0] = np.where(vis, np.clip(r_out, 0, 255), 0).astype(np.uint8)
    out[..., 1] = np.where(vis, np.clip(g_out, 0, 255), 0).astype(np.uint8)
    out[..., 2] = np.where(vis, np.clip(b_out, 0, 255), 0).astype(np.uint8)
    out[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return out


def clean_alpha_specks(arr: np.ndarray, min_alpha: int = 12) -> np.ndarray:
    """Clean tiny JPEG ringing specks in transparent background."""
    out = arr.copy()
    out[out[..., 3] < min_alpha] = 0
    return out


def bleed_rgb_into_transparent(arr: np.ndarray, iters: int = 3) -> np.ndarray:
    """Dilate RGB into 0-alpha neighbor pixels to eliminate dark/green mipmap seams in WebGL."""
    out = arr.copy()
    rgb = out[..., :3].astype(np.float32)
    a = out[..., 3] > 20
    for _ in range(iters):
        # 4-neighbor average of valid pixels
        up_a = np.pad(a[:-1, :], ((1, 0), (0, 0)), constant_values=False)
        dn_a = np.pad(a[1:, :], ((0, 1), (0, 0)), constant_values=False)
        lt_a = np.pad(a[:, :-1], ((0, 0), (1, 0)), constant_values=False)
        rt_a = np.pad(a[:, 1:], ((0, 0), (0, 1)), constant_values=False)

        cnt = up_a.astype(np.float32) + dn_a + lt_a + rt_a
        fill = (~a) & (cnt > 0)
        if not np.any(fill):
            break
        acc = np.zeros_like(rgb)
        acc += np.pad(rgb[:-1, :], ((1, 0), (0, 0), (0, 0))) * up_a[..., None]
        acc += np.pad(rgb[1:, :], ((0, 1), (0, 0), (0, 0))) * dn_a[..., None]
        acc += np.pad(rgb[:, :-1], ((0, 0), (1, 0), (0, 0))) * lt_a[..., None]
        acc += np.pad(rgb[:, 1:], ((0, 0), (0, 1), (0, 0))) * rt_a[..., None]
        rgb[fill] = acc[fill] / cnt[fill, None]
        a = a | fill
    out[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    return out


def save_cropped_part(arr: np.ndarray, filename: str, pad: int = 12):
    """Crop tight RGBA box with padding, bleed transparent RGB, save PNG, return normalized bbox."""
    H, W = arr.shape[:2]
    ys, xs = np.where(arr[..., 3] > 10)
    if len(xs) == 0:
        raise RuntimeError(f"Empty alpha for {filename}")
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(W, int(xs.max()) + 1 + pad)
    y1 = min(H, int(ys.max()) + 1 + pad)
    crop = bleed_rgb_into_transparent(arr[y0:y1, x0:x1])
    Image.fromarray(crop, "RGBA").save(PARTS_DIR / filename)
    return [x0 / W, y0 / H, x1 / W, y1 / H], (x0, y0, x1, y1)


def keep_main_strokes(arr: np.ndarray, min_area: int = 16, max_dist_from_main: float = 42.0) -> np.ndarray:
    """Remove isolated temple/hairline specks using 8-connected components."""
    out = arr.copy()
    mask = out[..., 3] > 22
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return out
    H, W = mask.shape
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    visited = np.zeros((sh, sw), dtype=bool)
    comps = []
    for r in range(sh):
        for c in range(sw):
            if sub[r, c] and not visited[r, c]:
                stack = [(r, c)]
                visited[r, c] = True
                pts = []
                while stack:
                    cr, cc = stack.pop()
                    pts.append((cr, cc))
                    for dr in (-1, 0, 1):
                        for dc in (-1, 0, 1):
                            nr, nc = cr + dr, cc + dc
                            if 0 <= nr < sh and 0 <= nc < sw and sub[nr, nc] and not visited[nr, nc]:
                                visited[nr, nc] = True
                                stack.append((nr, nc))
                comps.append(pts)
    if not comps:
        return out
    comps.sort(key=len, reverse=True)
    main_pts = np.array(comps[0])
    m_cy, m_cx = main_pts[:, 0].mean(), main_pts[:, 1].mean()
    keep = np.zeros((sh, sw), dtype=bool)
    for idx, pts in enumerate(comps):
        if idx == 0:
            for r, c in pts:
                keep[r, c] = True
            continue
        if len(pts) < min_area:
            continue
        arr_p = np.array(pts)
        # Distance from component centroid to main stroke bounding box
        cy, cx = arr_p[:, 0].mean(), arr_p[:, 1].mean()
        d = math.hypot(cx - m_cx, cy - m_cy)
        # Also reject thin vertical slivers near outer box edges (hairline edges!)
        span_x = arr_p[:, 1].max() - arr_p[:, 1].min() + 1
        span_y = arr_p[:, 0].max() - arr_p[:, 0].min() + 1
        if d <= max_dist_from_main and not (span_y > span_x * 2.4 and len(pts) < 90):
            for r, c in pts:
                keep[r, c] = True
    # Dilate keep by 2px to preserve soft anti-aliased fringe around kept strokes
    keep_im = Image.fromarray((keep * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
    keep_dil = np.array(keep_im) > 128
    sub_out = out[y0:y1, x0:x1]
    sub_out[~keep_dil] = 0
    out[y0:y1, x0:x1] = sub_out
    return out


def extract_diff_feature(src_arr: np.ndarray, blank_arr: np.ndarray, box, interior_mask: np.ndarray, diff_lo=14.0, diff_hi=42.0):
    """Extract a facial feature by color difference between src_arr and blank_arr inside box=(x0,y0,x1,y1)."""
    x0, y0, x1, y1 = box
    H, W = src_arr.shape[:2]
    out = np.zeros((H, W, 4), dtype=np.uint8)
    s = src_arr[y0:y1, x0:x1].astype(np.float32)
    b = blank_arr[y0:y1, x0:x1].astype(np.float32)
    valid = interior_mask[y0:y1, x0:x1]
    # RGB Euclidean distance
    dist = np.sqrt(np.sum((s[..., :3] - b[..., :3]) ** 2, axis=-1))
    alpha = np.clip((dist - diff_lo) / (diff_hi - diff_lo), 0.0, 1.0) * valid.astype(np.float32)
    # Soft feather near box border so nothing clips harshly
    bh, bw = y1 - y0, x1 - x0
    yy, xx = np.mgrid[0:bh, 0:bw]
    edge_fade = np.minimum(
        np.minimum(xx / 6.0, (bw - 1 - xx) / 6.0),
        np.minimum(yy / 6.0, (bh - 1 - yy) / 6.0)
    )
    alpha *= np.clip(edge_fade, 0.0, 1.0)
    alpha = np.where(alpha < 0.08, 0.0, alpha)

    sub = np.zeros((bh, bw, 4), dtype=np.uint8)
    sub[..., :3] = s[..., :3].astype(np.uint8)
    sub[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    out[y0:y1, x0:x1] = sub
    return out


def split_eye_components(head_arr: np.ndarray, blank_arr: np.ndarray, eye_box, interior_mask: np.ndarray):
    """
    Surgically split ONE open anime eye inside eye_box into 4 clean Live2D layers:
      1. sclera (full clean white/pale-blue eye interior shape -> acts as WebGL2 stencil mask!)
      2. iris   (glossy sapphire-blue iris + interior catchlights -> glides smoothly on Gaze X/Y!)
      3. lid    (smooth curved peach-skin upper eyelid cover right above upper lash arch!)
      4. lash   (pure dark-navy upper eyelash + outer wing + crease, ZERO iris shadow or iris rim!)
    """
    x0, y0, x1, y1 = eye_box
    H, W = head_arr.shape[:2]
    s = head_arr[y0:y1, x0:x1].astype(np.float32)
    b = blank_arr[y0:y1, x0:x1].astype(np.float32)
    valid = interior_mask[y0:y1, x0:x1]
    bh, bw = y1 - y0, x1 - x0

    r, g, bl = s[..., 0], s[..., 1], s[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * bl
    dist = np.sqrt(np.sum((s[..., :3] - b[..., :3]) ** 2, axis=-1)) * valid.astype(np.float32)

    # Full eye pixel mask strictly inside face interior
    eye_a = np.clip((dist - 15.0) / 36.0, 0.0, 1.0) * valid.astype(np.float32)
    eye_mask = eye_a > 0.25

    # 1. Detect IRIS pixels: distinctly blue (bl - r > 16) and not super dark lash
    blue_chroma = bl - r
    iris_seed = eye_mask & (blue_chroma > 16.0) & (lum > 32.0)

    iy, ix = np.where(iris_seed)
    if len(ix) < 20:
        raise RuntimeError(f"Could not detect iris inside {eye_box}")
    icx = float(np.median(ix))
    icy = float(np.median(iy))
    rx = max(14.0, (np.percentile(ix, 97) - np.percentile(ix, 3)) * 0.56)
    ry = max(14.0, (np.percentile(iy, 97) - np.percentile(iy, 3)) * 0.57)

    yy, xx = np.mgrid[0:bh, 0:bw]
    iris_r = np.sqrt(((xx - icx) / (rx * 1.02)) ** 2 + ((yy - icy) / (ry * 1.04)) ** 2)

    # 2. Pure Eyelash mask: ONLY the dark charcoal/plum upper lash arch + outer wing + delicate crease!
    # Strictly exclude ALL cool-blue iris top shadow (B - R > 9) AND the dark circular rim of the iris!
    is_iris_blue = (blue_chroma > 9.0) & (yy > icy - ry * 0.95)
    # Inside horizontal span of iris, keep ONLY pixels genuinely above the top of the iris
    inside_iris_rim = (iris_r < 1.08) & (yy > icy - ry * 0.80)
    # Keep true warm-dark lash ink (lum < 64, not cool navy iris top)
    lash_ink = np.clip((64.0 - lum) / 28.0, 0.0, 1.0) * eye_a * (~is_iris_blue).astype(np.float32) * (~inside_iris_rim).astype(np.float32)
    upper_lash_zone = (yy < icy - ry * 0.30) | ((np.abs(xx - icx) > rx * 1.16) & (yy < icy + ry * 0.14))
    lash_alpha = np.where(upper_lash_zone, lash_ink, 0.0)
    # Delicate upper eyelid crease strictly above upper lash arch
    crease_zone = (yy < icy - ry * 0.82) & (yy > icy - ry * 1.38) & (dist > 16.0) & (lum < 180.0) & (np.abs(xx - icx) < rx * 1.52)
    lash_alpha = np.maximum(lash_alpha, np.where(crease_zone, eye_a * 0.72, 0.0))
    lash_alpha = np.where(lash_alpha < 0.12, 0.0, lash_alpha)

    # Clean stray specks from lash using connected components
    lash_tmp = np.zeros((bh, bw, 4), dtype=np.uint8)
    lash_tmp[..., :3] = s[..., :3].astype(np.uint8)
    lash_tmp[..., 3] = np.clip(lash_alpha * 255.0, 0, 255).astype(np.uint8)
    lash_tmp = keep_main_strokes(lash_tmp, min_area=12, max_dist_from_main=46.0)
    lash_alpha = lash_tmp[..., 3].astype(np.float32) / 255.0

    # 3. Iris alpha: clean circular/oval sapphire iris (including dark pupil & white catchlights!)
    iris_disk = np.clip(1.0 - (iris_r - 0.86) / 0.16, 0.0, 1.0)
    iris_alpha = iris_disk * np.maximum(eye_a, (iris_r < 0.82).astype(np.float32))
    iris_rgb = s[..., :3].copy()
    top_dark = (iris_r < 0.96) & (yy < icy - ry * 0.35) & (lum < 58.0) & (blue_chroma < 14.0)
    if np.any(top_dark):
        sapphire_px = iris_rgb[(iris_r < 0.85) & (yy < icy) & (blue_chroma > 22.0)]
        fill_col = np.median(sapphire_px, axis=0) if len(sapphire_px) > 10 else np.array([34.0, 58.0, 118.0])
        iris_rgb[top_dark] = fill_col
    iris_alpha = np.where(iris_alpha < 0.06, 0.0, iris_alpha)

    # 4. Sclera mask: smooth full almond eye aperture extending cleanly behind upper lash
    sclera_region = (eye_mask & (yy >= icy - ry * 1.10) & (yy <= icy + ry * 1.08)) | (iris_r < 0.96)
    sclera_region = sclera_region & valid
    sm_img = Image.fromarray((sclera_region * 255).astype(np.uint8))
    sm_img = sm_img.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.MinFilter(7))
    sm_img = sm_img.filter(ImageFilter.GaussianBlur(1.0))
    sclera_alpha = (np.array(sm_img, dtype=np.float32) / 255.0) * valid.astype(np.float32)
    sclera_alpha = np.where(sclera_alpha < 0.16, 0.0, np.clip((sclera_alpha - 0.16) / 0.64, 0.0, 1.0))

    # Clean anime sclera texture (pure crisp white with soft cool shadow right under upper lash)
    sclera_rgb = np.zeros((bh, bw, 3), dtype=np.float32)
    top_shade = np.clip((icy - ry * 0.16 - yy) / (ry * 0.85), 0.0, 1.0)
    sclera_rgb[..., 0] = 252.0 - top_shade * 26.0
    sclera_rgb[..., 1] = 252.0 - top_shade * 20.0
    sclera_rgb[..., 2] = 255.0 - top_shade * 8.0

    # 5. Smooth curved Upper Eyelid Skin Cover fitted to the upper lash arch spine (ZERO jagged fangs!)
    lid_skin_full = np.zeros((H, W, 4), dtype=np.uint8)
    arch_xs, arch_ys = [], []
    for col in range(bw):
        ys_col = np.where((lash_alpha[:, col] > 0.35) & (yy[:, col] < icy))[0]
        if len(ys_col) > 0:
            # Take center-lower edge of main thick lash (never stray outer wing tips below arch!)
            y_mid = float(np.percentile(ys_col, 72))
            arch_xs.append(float(col))
            arch_ys.append(y_mid)
    lid_alpha = np.zeros((bh, bw), dtype=np.float32)
    if len(arch_xs) >= 12:
        ax_arr = np.array(arch_xs)
        ay_arr = np.array(arch_ys)
        # Fit smooth quadratic arch curve y = a*x^2 + b*x + c across the eye span
        coeffs = np.polyfit(ax_arr, ay_arr, 2)
        x_lo, x_hi = ax_arr.min() - 3.0, ax_arr.max() + 3.0
        for col in range(bw):
            if x_lo <= col <= x_hi:
                y_curve = float(np.polyval(coeffs, col))
                # Horizontal soft feather at left/right corners of lid
                h_fade = min(1.0, (col - x_lo) / 6.0, (x_hi - col) / 6.0)
                # Vertical band extending from smooth lash curve upward by 32px, softly feathered at top
                v_bot = np.clip((y_curve + 1.5 - yy[:, col]) / 2.2, 0.0, 1.0)
                v_top = np.clip((yy[:, col] - (y_curve - 32.0)) / 13.0, 0.0, 1.0)
                lid_alpha[:, col] = v_bot * v_top * h_fade
        lid_alpha *= valid.astype(np.float32)
        lid_alpha = np.where(lid_alpha < 0.03, 0.0, lid_alpha)

    lid_skin_full[y0:y1, x0:x1, :3] = b[..., :3].astype(np.uint8)
    lid_skin_full[y0:y1, x0:x1, 3] = np.clip(lid_alpha * 255.0, 0, 255).astype(np.uint8)

    sclera_full = np.zeros((H, W, 4), dtype=np.uint8)
    sclera_full[y0:y1, x0:x1, :3] = sclera_rgb.astype(np.uint8)
    sclera_full[y0:y1, x0:x1, 3] = np.clip(sclera_alpha * 255.0, 0, 255).astype(np.uint8)

    iris_full = np.zeros((H, W, 4), dtype=np.uint8)
    iris_full[y0:y1, x0:x1, :3] = iris_rgb.astype(np.uint8)
    iris_full[y0:y1, x0:x1, 3] = np.clip(iris_alpha * 255.0, 0, 255).astype(np.uint8)

    lash_full = np.zeros((H, W, 4), dtype=np.uint8)
    lash_full[y0:y1, x0:x1] = lash_tmp

    # Compute exact upper lash center Y (in full canvas coords) for exact blink landing calibration!
    ly_px, lx_px = np.where(lash_alpha > 0.35)
    lash_cy = (y0 + float(np.mean(ly_px))) / H if len(ly_px) else (y0 + icy - ry * 0.5) / H

    return sclera_full, iris_full, lid_skin_full, lash_full, ((x0 + icx) / W, (y0 + icy) / H), lash_cy


def make_anime_pout_and_surprised_mouths(W: int, H: int, mouth_cx: float, mouth_cy: float):
    """
    Paint 2 ultra-crisp 4x-supersampled anime mouths matching DeepSeek's exact ink/coral palette:
      1. mouth_pout.png: cute tsundere downturned pout arch ('へ' / '︿') + soft lip tint!
      2. mouth_surprised.png: cute round anime surprised 'o' mouth with soft coral interior + highlight!
    """
    bw, bh = 96, 72
    s = 4  # 4x supersampling for razor-sharp anti-aliasing
    x0 = int(round(mouth_cx - bw / 2))
    y0 = int(round(mouth_cy - bh / 2))

    # 1. Pout mouth (cute anime downturned '︿' + subtle soft peach-pink lower lip shadow)
    p_im = Image.new("RGBA", (bw * s, bh * s), (0, 0, 0, 0))
    pd = ImageDraw.Draw(p_im)
    cx, cy = (bw * s) / 2.0, (bh * s) / 2.0
    # Soft subtle lower-lip blush shadow under pout
    pd.ellipse([cx - 26, cy + 4, cx + 26, cy + 28], fill=(238, 168, 166, 90))
    # Crisp curved tsundere pout arc (curved gently DOWN at corners, slightly tucked center!)
    pts = []
    for i in range(41):
        u = (i / 40.0) * 2.0 - 1.0  # -1..+1
        px = cx + u * 54.0
        # Classic anime pout: slight upward bump in middle, corners curl softly down!
        py = cy - 6.0 + (u * u) * 22.0 - math.exp(-u * u * 6.0) * 5.0
        pts.append((px, py))
    pd.line(pts, fill=(92, 56, 62, 245), width=9, joint="curve")
    # Crisp dark center accent
    pd.line(pts[10:31], fill=(74, 42, 48, 255), width=10, joint="curve")
    p_small = p_im.resize((bw, bh), Image.Resampling.LANCZOS)
    pout_full = np.zeros((H, W, 4), dtype=np.uint8)
    pout_full[y0:y0 + bh, x0:x0 + bw] = np.array(p_small)

    # 2. Surprised 'o' mouth (vertical soft oval, coral-pink upper shade -> bright salmon lower tongue -> crisp dark outline!)
    o_im = Image.new("RGBA", (bw * s, bh * s), (0, 0, 0, 0))
    od = ImageDraw.Draw(o_im)
    rx, ry = 40.0, 50.0
    oy = cy + 8.0
    # Dark anime outline
    od.ellipse([cx - rx - 7, oy - ry - 7, cx + rx + 7, oy + ry + 7], fill=(82, 48, 56, 255))
    # Deep coral upper mouth interior
    od.ellipse([cx - rx, oy - ry, cx + rx, oy + ry], fill=(196, 92, 102, 255))
    # Soft warm coral-pink lower tongue highlight
    od.ellipse([cx - rx * 0.78, oy - ry * 0.12, cx + rx * 0.78, oy + ry * 0.92], fill=(246, 152, 158, 255))
    # Tiny bright specular gleam on lower tongue
    od.ellipse([cx - rx * 0.40, oy + ry * 0.15, cx + rx * 0.40, oy + ry * 0.65], fill=(255, 190, 192, 175))
    # Subtle soft white upper tooth hint right inside top rim
    od.pieslice([cx - rx * 0.68, oy - ry * 0.96, cx + rx * 0.68, oy - ry * 0.25], start=195, end=345, fill=(255, 250, 248, 210))
    o_small = o_im.resize((bw, bh), Image.Resampling.LANCZOS)
    surp_full = np.zeros((H, W, 4), dtype=np.uint8)
    surp_full[y0:y0 + bh, x0:x0 + bw] = np.array(o_small)

    return pout_full, surp_full


def main():
    PARTS_DIR.mkdir(parents=True, exist_ok=True)
    REF_DIR.mkdir(parents=True, exist_ok=True)

    # Load and chroma-key all base sheets
    raw_names = [
        "00_master_portrait",
        "01_body_clean",
        "02_back_hair",
        "03_whale_tail",
        "04_front_hair",
        "05_headdress_ears",
        "06_head_clean",
        "07_face_closed_eyes",
        "08_face_open_mouth",
        "09_face_blank_skin",
    ]
    sheets = {}
    for name in raw_names:
        im = Image.open(RAW_DIR / f"{name}.png")
        sheets[name] = clean_alpha_specks(chroma_key_green(im))
        print(f"Keyed {name}: {im.size}")

    H, W = sheets["00_master_portrait"].shape[:2]

    # 1. Split 04_front_hair into `front_hair` + `ahoge`!
    # Look at 04_front_hair: ahoge is the curved blue strand strictly above the crown dome!
    fh = sheets["04_front_hair"]
    ys_fh, xs_fh = np.where(fh[..., 3] > 20)
    print(f"04_front_hair bbox: ({xs_fh.min()},{ys_fh.min()})-({xs_fh.max()},{ys_fh.max()})")
    # Find the narrowest horizontal neck between the ahoge top loop and the main hair dome!
    # Scan row widths from y_min + 20 down to y_min + 160
    y_top = int(ys_fh.min())
    row_widths = []
    for y in range(y_top + 40, y_top + 170):
        xs_row = np.where(fh[y, :, 3] > 30)[0]
        w_row = int(xs_row.max() - xs_row.min()) if len(xs_row) > 0 else 9999
        row_widths.append((y, w_row, len(xs_row)))
    # The ahoge root pinch is the row with smallest pixel count right before the crown widens!
    pinch_y, _, pinch_cnt = min(row_widths, key=lambda t: t[2])
    # Also find the x center of the ahoge root at pinch_y
    xs_pinch = np.where(fh[pinch_y, :, 3] > 30)[0]
    ahoge_root_x = float(np.mean(xs_pinch)) if len(xs_pinch) else W * 0.46
    print(f"Detected ahoge root pinch at y={pinch_y}, x={ahoge_root_x:.1f}, px={pinch_cnt}")

    # Soft 6px feather cut between ahoge (above pinch_y) and front_hair (below pinch_y)
    yy_full = np.arange(H)[:, None]
    ahoge_mask = np.clip((pinch_y + 4 - yy_full) / 6.0, 0.0, 1.0)
    ahoge_arr = fh.copy()
    ahoge_arr[..., 3] = np.clip(ahoge_arr[..., 3].astype(np.float32) * ahoge_mask, 0, 255).astype(np.uint8)
    front_hair_arr = fh.copy()
    front_hair_arr[..., 3] = np.clip(front_hair_arr[..., 3].astype(np.float32) * (1.0 - ahoge_mask), 0, 255).astype(np.uint8)

    # 2. Split 05_headdress_ears into `maid_headdress`, `ear_left`, `ear_right`!
    # Look visually at 05_headdress_ears.png:
    # - White maid headband + light-blue bow sit along the top arch (bright white & sky-blue bow)
    # - Left whale-fin ear is bottom-left (x < center_x - 80, dark navy + pale underside)
    # - Right whale-fin ear is bottom-right (x > center_x + 80, below the sky-blue bow!)
    he = sheets["05_headdress_ears"]
    ys_he, xs_he = np.where(he[..., 3] > 20)
    he_cx = 0.5 * (xs_he.min() + xs_he.max())
    he_y0, he_y1 = int(ys_he.min()), int(ys_he.max())
    print(f"05_headdress_ears bbox: ({xs_he.min()},{he_y0})-({xs_he.max()},{he_y1}), cx={he_cx:.1f}")

    # Detect exact sky-blue bow vs dark-navy whale ear vs white lace headband using color + geometry!
    hr, hg, hb, ha = he[..., 0].astype(np.float32), he[..., 1].astype(np.float32), he[..., 2].astype(np.float32), he[..., 3]
    hlum = 0.299 * hr + 0.587 * hg + 0.114 * hb
    yy, xx = np.mgrid[0:H, 0:W]

    # Left whale ear sits cleanly in lower-left below y = he_y0 + 0.55*(he_y1-he_y0) & x < he_cx - 40
    # Right whale ear sits in lower-right below the light-blue bow:
    # Let's check exact row where white lace ends on left & where sky-blue bow ends on right!
    white_lace = (ha > 30) & (hlum > 200) & (np.abs(hr - hb) < 28)
    sky_bow = (ha > 30) & (hb > 165) & (hg > 130) & (hr < 145)  # sky-blue ribbon bow
    wy, wx = np.where(white_lace)
    by_bow, bx_bow = np.where(sky_bow)
    bow_y_max = int(np.percentile(by_bow, 94)) if len(by_bow) > 50 else int(he_y0 + 0.62 * (he_y1 - he_y0))
    print(f"White lace y_max={wy.max()}, sky-blue bow y=[{by_bow.min() if len(by_bow) else 0}..{bow_y_max}]")

    # Clean surgical separation of left whale ear, right whale ear, and maid headband + sky-blue bow!
    # Look at exact colors in 05_headdress_ears:
    # - White maid lace: high lum (>205) & neutral (|R-B| < 32), dilated 4px to include its dark ink border!
    # - Sky-blue ribbon bow (viewer right, near y=275..360): bright sky cyan-blue (B > 185, G > 140, R < 140), dilated 4px!
    # - Left & right whale-fin ears: everything left of x=712 & y>345 (below lace), and right of x=992 & y>340 (below sky-blue bow)!
    white_lace_raw = (ha > 30) & (hlum > 195) & (np.abs(hr - hb) < 35) & (yy < 365)
    sky_bow_raw = (ha > 30) & (xx > 965) & (xx < 1105) & (yy > 265) & (yy < 365) & (hb > 165) & (hg > 128) & (hr < 145)
    # Dilate headband + bow by 5px so their dark outlines stay with maid_headdress (not bleeding into ears!)
    hd_protect = np.array(
        Image.fromarray(((white_lace_raw | sky_bow_raw) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(11))
    ) > 128

    is_left_ear = (ha > 15) & (xx < he_cx - 125) & (yy > 335) & (~hd_protect)
    is_right_ear = (ha > 15) & (xx > he_cx + 125) & (yy > 330) & (~hd_protect)

    def refine_mask(m):
        im_m = Image.fromarray((m * 255).astype(np.uint8))
        im_m = im_m.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
        return (np.array(im_m) > 128)

    m_ear_l = refine_mask(is_left_ear)
    m_ear_r = refine_mask(is_right_ear)
    m_headdress = (ha > 15) & (~m_ear_l) & (~m_ear_r)

    ear_l_arr = he.copy(); ear_l_arr[~m_ear_l] = 0
    ear_r_arr = he.copy(); ear_r_arr[~m_ear_r] = 0
    headdress_arr = he.copy(); headdress_arr[~m_headdress] = 0

    # 3. Extract precise facial anatomy from 06_head_clean, 07_face_closed_eyes, 08_face_open_mouth, 09_face_blank_skin!
    head_open = sheets["06_head_clean"]
    head_closed = sheets["07_face_closed_eyes"]
    head_mouth = sheets["08_face_open_mouth"]
    head_blank = sheets["09_face_blank_skin"]

    # Erode head_blank interior by 12px so outer jaw/cheek outline differences NEVER leak into eyes/brows/mouth!
    head_solid = Image.fromarray(((head_blank[..., 3] > 200) * 255).astype(np.uint8))
    interior_mask = np.array(head_solid.filter(ImageFilter.MinFilter(25))) > 128

    hy, hx = np.where(head_blank[..., 3] > 30)
    hx0, hy0, hx1, hy1 = int(hx.min()), int(hy.min()), int(hx.max()), int(hy.max())
    hcx = 0.5 * (hx0 + hx1)
    hcy = 0.5 * (hy0 + hy1)
    hw, hh = hx1 - hx0, hy1 - hy0
    print(f"Head bbox: ({hx0},{hy0})-({hx1},{hy1}), center=({hcx:.1f},{hcy:.1f}), size=({hw}x{hh})")

    mid_x = int(round(hcx))
    # Exact anatomical bands (slightly lower eye_l_box top to 344 so left brow outer tail stays strictly in brow_left!)
    brow_l_box = (hx0 + 4, 296, mid_x - 4, 344)
    brow_r_box = (mid_x + 4, 296, hx1 - 4, 336)
    eye_l_box  = (hx0 + 2, 344, mid_x - 2, 424)
    eye_r_box  = (mid_x + 2, 334, hx1 - 2, 424)
    mouth_box  = (int(hcx - 0.28 * hw), 428, int(hcx + 0.28 * hw), 484)

    def clean_brow_ink(brow_arr: np.ndarray) -> np.ndarray:
        """Remove stray temple specks & replace skin-blended halo RGB with soft dark-navy anime brow ink."""
        out = keep_main_strokes(brow_arr, min_area=20, max_dist_from_main=28.0)
        a = out[..., 3].astype(np.float32) / 255.0
        # Subtle soft readability boost without harsh sticker thickness
        a_boost = np.clip(a * 1.15, 0.0, 1.0)
        vis = a_boost > 0.04
        out[..., 0] = np.where(vis, 42, 0).astype(np.uint8)
        out[..., 1] = np.where(vis, 62, 0).astype(np.uint8)
        out[..., 2] = np.where(vis, 108, 0).astype(np.uint8)
        out[..., 3] = np.clip(a_boost * 255.0, 0, 255).astype(np.uint8)
        return out

    brow_l_arr = clean_brow_ink(extract_diff_feature(head_open, head_blank, brow_l_box, interior_mask, 14, 34))
    brow_r_arr = clean_brow_ink(extract_diff_feature(head_open, head_blank, brow_r_box, interior_mask, 14, 34))

    eye_l_sclera, eye_l_iris, eye_l_lid, eye_l_lash, eye_l_ctr, eye_l_lash_cy = split_eye_components(head_open, head_blank, eye_l_box, interior_mask)
    eye_r_sclera, eye_r_iris, eye_r_lid, eye_r_lash, eye_r_ctr, eye_r_lash_cy = split_eye_components(head_open, head_blank, eye_r_box, interior_mask)

    eye_l_closed = keep_main_strokes(extract_diff_feature(head_closed, head_blank, eye_l_box, interior_mask, 16, 40), min_area=12, max_dist_from_main=46.0)
    eye_r_closed = keep_main_strokes(extract_diff_feature(head_closed, head_blank, eye_r_box, interior_mask, 16, 40), min_area=12, max_dist_from_main=46.0)

    # Exact centroids for eyebrows & closed eye landing height!
    bl_ys, bl_xs = np.where(brow_l_arr[..., 3] > 30)
    br_ys, br_xs = np.where(brow_r_arr[..., 3] > 30)
    brow_l_ctr = (float(np.mean(bl_xs)) / W, float(np.mean(bl_ys)) / H)
    brow_r_ctr = (float(np.mean(br_xs)) / W, float(np.mean(br_ys)) / H)

    elc_ys, _ = np.where(eye_l_closed[..., 3] > 35)
    erc_ys, _ = np.where(eye_r_closed[..., 3] > 35)
    eye_l_closed_cy = float(np.mean(elc_ys)) / H
    eye_r_closed_cy = float(np.mean(erc_ys)) / H
    print(f"Exact lash->closed Y drop (norm): L={eye_l_closed_cy - eye_l_lash_cy:.5f}, R={eye_r_closed_cy - eye_r_lash_cy:.5f}")

    mouth_closed = extract_diff_feature(head_open, head_blank, mouth_box, interior_mask, 12, 34)
    mouth_open = extract_diff_feature(head_mouth, head_blank, mouth_box, interior_mask, 14, 36)

    mc_ys_tmp, mc_xs_tmp = np.where(mouth_closed[..., 3] > 20)
    mouth_pout, mouth_surprised = make_anime_pout_and_surprised_mouths(W, H, float(np.mean(mc_xs_tmp)), float(np.mean(mc_ys_tmp)))

    # Save all 25 tight-cropped RGBA parts & record manifest!
    layer_specs = [
        ("whale_tail",      "Whale Tail",        "whale_tail.png",      sheets["03_whale_tail"], 24, 24, -3.4, [0.30, 0.72, 1.0, 0.45], False, None),
        ("back_hair",       "Back Wavy Hair",    "back_hair.png",       sheets["02_back_hair"],  28, 32, -2.3, [0.38, 0.78, 1.0, 0.40], False, None),
        ("body",            "Maid Dress & Body", "body.png",            sheets["01_body_clean"], 30, 36, -1.2, [0.60, 0.85, 1.0, 0.36], False, None),
        ("ear_left",        "Left Whale Ear",    "ear_left.png",        ear_l_arr,               14, 14, -0.4, [0.35, 0.90, 0.95, 0.50], False, None),
        ("ear_right",       "Right Whale Ear",   "ear_right.png",       ear_r_arr,               14, 14, -0.4, [0.35, 0.90, 0.95, 0.50], False, None),
        ("maid_headdress",  "Maid Headdress",    "maid_headdress.png",  headdress_arr,           22, 16,  0.2, [0.92, 0.94, 1.0, 0.45], False, None),
        ("face_base",       "Face Skin Base",    "face_base.png",       head_blank,              32, 32,  0.8, [1.0, 0.65, 0.78, 0.45], False, None),
        ("eye_left_sclera", "Left Eye",          "eye_left_sclera.png", eye_l_sclera,            14, 14,  1.45, [0.95, 0.50, 0.80, 0.50], False, ["eye_left_iris", "eye_left_lid", "eye_left_lash", "eye_left_closed"]),
        ("eye_left_iris",   "Left Iris",         "eye_left_iris.png",   eye_l_iris,              12, 12,  1.50, [0.25, 0.85, 1.0, 0.65], True,  None),
        ("eye_left_lid",    "Left Eyelid Skin",  "eye_left_lid.png",    eye_l_lid,               14, 12,  1.53, [1.0, 0.70, 0.80, 0.40], True,  None),
        ("eye_left_lash",   "Left Lashes",       "eye_left_lash.png",   eye_l_lash,              14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_left_closed", "Left Eye Closed",   "eye_left_closed.png", eye_l_closed,            14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_right_sclera","Right Eye",         "eye_right_sclera.png",eye_r_sclera,            14, 14,  1.45, [0.95, 0.50, 0.80, 0.50], False, ["eye_right_iris", "eye_right_lid", "eye_right_lash", "eye_right_closed"]),
        ("eye_right_iris",  "Right Iris",        "eye_right_iris.png",  eye_r_iris,              12, 12,  1.50, [0.25, 0.85, 1.0, 0.65], True,  None),
        ("eye_right_lid",   "Right Eyelid Skin", "eye_right_lid.png",   eye_r_lid,               14, 12,  1.53, [1.0, 0.70, 0.80, 0.40], True,  None),
        ("eye_right_lash",  "Right Lashes",      "eye_right_lash.png",  eye_r_lash,              14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("eye_right_closed","Right Eye Closed",  "eye_right_closed.png",eye_r_closed,            14, 12,  1.55, [0.95, 0.50, 0.80, 0.50], True,  None),
        ("brow_left",       "Left Eyebrow",      "brow_left.png",       brow_l_arr,              12,  8,  2.55, [0.75, 0.85, 1.0, 0.50], True,  None),
        ("brow_right",      "Right Eyebrow",     "brow_right.png",      brow_r_arr,              12,  8,  2.55, [0.75, 0.85, 1.0, 0.50], True,  None),
        ("mouth_closed",    "Mouth",             "mouth_closed.png",    mouth_closed,            12,  8,  1.60, [1.0, 0.55, 0.72, 0.55], False, ["mouth_open", "mouth_pout", "mouth_surprised"]),
        ("mouth_open",      "Mouth Open",        "mouth_open.png",      mouth_open,              12, 10,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("mouth_pout",      "Mouth Pout",        "mouth_pout.png",      mouth_pout,              12,  8,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("mouth_surprised", "Mouth Surprised",   "mouth_surprised.png", mouth_surprised,         12, 10,  1.60, [1.0, 0.55, 0.72, 0.55], True,  None),
        ("front_hair",      "Front Hair & Bangs","front_hair.png",      front_hair_arr,          30, 30,  2.4, [0.25, 0.90, 1.0, 0.48], False, None),
        ("ahoge",           "Ahoge (Cowlick)",   "ahoge.png",           ahoge_arr,               16, 16,  3.1, [0.40, 0.95, 1.0, 0.55], False, None),
    ]

    manifest_layers = []
    bboxes = {}
    for (lid, label, fname, arr, cols, rows, explodeZ, wcol, hide_list, linked) in layer_specs:
        norm_bbox, px_box = save_cropped_part(arr, fname, pad=10)
        bboxes[lid] = px_box
        entry = {
            "id": lid,
            "label": label,
            "file": fname,
            "cols": cols,
            "rows": rows,
            "explodeZ": explodeZ,
            "wireColor": wcol,
            "bbox": norm_bbox,
            "hideInList": hide_list,
        }
        if linked:
            entry["linkedIds"] = linked
        manifest_layers.append(entry)
        print(f"  Saved {fname:22s} px={px_box}")

    # Compute precise anatomical pivots from extracted part boxes!
    # Mouth center
    mc_ys, mc_xs = np.where(mouth_closed[..., 3] > 20)
    mouth_ctr = (float(np.mean(mc_xs)) / W, float(np.mean(mc_ys)) / H)

    # Ear pivots (innermost edge of each ear!)
    el_box = bboxes["ear_left"]
    er_box = bboxes["ear_right"]
    ear_l_pivot = ((el_box[2] - 18) / W, (el_box[1] + 0.35 * (el_box[3] - el_box[1])) / H)
    ear_r_pivot = ((er_box[0] + 18) / W, (er_box[1] + 0.35 * (er_box[3] - er_box[1])) / H)

    # Tail root pivot (leftmost inner root of whale tail!)
    wt_box = bboxes["whale_tail"]
    tail_pivot = ((wt_box[0] + 65) / W, (wt_box[1] + 0.72 * (wt_box[3] - wt_box[1])) / H)

    # Neck pivot (bottom of chin / top of collar)
    neck_pivot = (hcx / W, (hy1 + 12) / H)

    # Waist pivot (center of waist corset)
    body_box = bboxes["body"]
    waist_pivot = (hcx / W, (body_box[1] + 0.25 * (body_box[3] - body_box[1])) / H)

    # Blush UVs inside face_base cropped UV space (0..1)
    fb = bboxes["face_base"]
    fb_w, fb_h = fb[2] - fb[0], fb[3] - fb[1]
    blush_l_uv = [((eye_l_ctr[0] * W - 6) - fb[0]) / fb_w, ((eye_l_ctr[1] * H + 42) - fb[1]) / fb_h]
    blush_r_uv = [((eye_r_ctr[0] * W + 6) - fb[0]) / fb_w, ((eye_r_ctr[1] * H + 42) - fb[1]) / fb_h]

    manifest = {
        "canvasW": W,
        "canvasH": H,
        "anchors": {
            "neck": list(neck_pivot),
            "headCenter": [hcx / W, hcy / H],
            "faceRadius": [(hw * 0.5) / W, (hh * 0.5) / H],
            "eyeL": list(eye_l_ctr),
            "eyeR": list(eye_r_ctr),
            "browL": list(brow_l_ctr),
            "browR": list(brow_r_ctr),
            "eyeLLashDrop": float((eye_l_closed_cy - eye_l_lash_cy) * 2.0),
            "eyeRLashDrop": float((eye_r_closed_cy - eye_r_lash_cy) * 2.0),
            "mouth": list(mouth_ctr),
            "earL": list(ear_l_pivot),
            "earR": list(ear_r_pivot),
            "ahoge": [ahoge_root_x / W, pinch_y / H],
            "tailRoot": list(tail_pivot),
            "waist": list(waist_pivot),
        },
        "blushUV": {
            "left": blush_l_uv,
            "right": blush_r_uv,
            "radius": [0.16, 0.085]
        },
        "layers": manifest_layers
    }

    (PARTS_DIR / "rig_manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    print("Wrote rig_manifest.json successfully!")

    # Generate visual verification sheets:
    # A) 25-part contact sheet on dark checker grid
    cell = 240
    cols_g = 5
    rows_g = 5
    sheet = Image.new("RGB", (cell * cols_g, cell * rows_g), (18, 24, 38))
    draw = ImageDraw.Draw(sheet)
    for idx, entry in enumerate(manifest_layers):
        im = Image.open(PARTS_DIR / entry["file"]).convert("RGBA")
        im.thumbnail((cell - 24, cell - 40), Image.Resampling.LANCZOS)
        gx = (idx % cols_g) * cell
        gy = (idx // cols_g) * cell
        # subtle card bg
        draw.rectangle([gx + 4, gy + 4, gx + cell - 5, gy + cell - 5], fill=(28, 38, 58), outline=(65, 95, 145))
        px = gx + (cell - im.width) // 2
        py = gy + 26 + (cell - 32 - im.height) // 2
        sheet.paste(im, (px, py), im)
        draw.text((gx + 10, gy + 8), f"{idx+1}. {entry['id']}", fill=(180, 225, 255))
    sheet.save(REF_DIR / "parts_21_contact_sheet.png")

    # B) Reassembled 3-state face verification: [Normal Open] [Wink + Open Mouth] [Sleepy Closed]
    bg = Image.new("RGBA", (W, H), (14, 22, 38, 255))
    def compose_layers(ids):
        c = bg.copy()
        for lid in ids:
            entry = next(x for x in manifest_layers if x["id"] == lid)
            im = Image.open(PARTS_DIR / entry["file"]).convert("RGBA")
            x0, y0, _, _ = bboxes[lid]
            tmp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            tmp.paste(im, (x0, y0))
            c = Image.alpha_composite(c, tmp)
        return c

    base_stack = ["whale_tail", "back_hair", "body", "ear_left", "ear_right", "maid_headdress", "face_base"]
    top_stack = ["brow_left", "brow_right", "front_hair", "ahoge"]

    c_norm = compose_layers(base_stack + ["eye_left_sclera", "eye_left_iris", "eye_left_lash", "eye_right_sclera", "eye_right_iris", "eye_right_lash", "mouth_closed"] + top_stack)
    c_wink = compose_layers(base_stack + ["eye_left_sclera", "eye_left_iris", "eye_left_lash", "eye_right_closed", "mouth_open"] + top_stack)
    c_sleep = compose_layers(base_stack + ["eye_left_closed", "eye_right_closed", "mouth_closed"] + top_stack)

    crop_box = (int(W * 0.24), int(H * 0.02), int(W * 0.76), int(H * 0.36))
    cw, ch = crop_box[2] - crop_box[0], crop_box[3] - crop_box[1]
    trio = Image.new("RGB", (cw * 3, ch))
    trio.paste(c_norm.crop(crop_box).convert("RGB"), (0, 0))
    trio.paste(c_wink.crop(crop_box).convert("RGB"), (cw, 0))
    trio.paste(c_sleep.crop(crop_box).convert("RGB"), (cw * 2, 0))
    trio.save(REF_DIR / "reassembled_trio_qa.png")
    print("Saved parts_21_contact_sheet.png and reassembled_trio_qa.png")


if __name__ == "__main__":
    main()
