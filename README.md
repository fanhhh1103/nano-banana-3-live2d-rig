# Nano Banana 3 × WebGL2 Live2D Rig Viewer

Zero-dependency real-time WebGL2 Live2D-style deformable mesh viewer & 25-part RGBA extraction pipeline, built end-to-end with **Nano Banana 3** (Google Flow, 2K, 0 credits) and **Antigravity** — featuring DeepSeek's whale-maid character (**大肥鱼**).

用 **Nano Banana 3**（Google Flow 2K 零点数原位拆层与自动补全）配合 **Antigravity** 打造的零依赖 WebGL2 实时 Live2D 骨骼查看器与 25 部件透明提取脚本。

![Layer Breakdown & WebGL2 Live2D Viewer](docs/breakdown.png)

## Quick Start / 本地运行

No build step, no npm install, zero external JS frameworks required. Just serve the repository root over any static HTTP server:

无需安装前端依赖或打包，直接在仓库根目录起一个静态服务即可浏览器体验：

```bash
git clone https://github.com/fanhhh1103/nano-banana-3-live2d-rig.git
cd nano-banana-3-live2d-rig
python3 -m http.server 8000
```

Then open `http://localhost:8000/viewer/index.html` in Chrome / Safari / Edge (WebGL2 enabled).

> **Compatible External Player / 外部播放器兼容**: `assets/parts/rig_manifest.json` + the 25 RGBA PNGs can also be dropped straight into [LivLiv Player](https://github.com/livliv-dev/player)'s [browser importer](https://livliv-dev.github.io/player/example/import.html) (`@livliv-dev/player/import`, Apache-2.0) for audio/text lip sync, MediaPipe webcam face tracking, cheek-pinch physics, and `.livliv` export.

## Features / 核心特性

- **25 Pixel-Locked Transparent RGBA Parts**: Whale tail, wavy back hair, maid dress & body, left/right whale-fin ears, maid headdress + bow, clean skin face base, per-eye sclera/iris/eyelid-skin/upper-lash/closed-eye layers, organic curved eyebrows, 4 mouth states (`closed` / `open` / `pout` / `surprised`), front bangs, and bouncy ahoge.
- **Pure WebGL2 Deformable Triangle Mesh Engine** (`viewer/engine.js`, ~500 LOC, zero libraries):
  - **Hardware WebGL2 Stencil Buffer** sclera clipping for crisp pupil gaze tracking.
  - **2.5D Cylindrical Face Turn** with skull-locked eye/brow/mouth depth parallax.
  - **3-Parameter Organic Eyebrow Rig** (height, restrained tilt angle, quadratic arch curvature, and blink coupling).
  - **2nd-Order Spring-Damper Physics** (`Spring1D`) for bangs, side locks, back hair, ahoge, whale-fin ears, two-fluke whale tail, and chest/hop bounce.
  - **Silhouette-Hugging Wireframe Overlay (`Show Mesh`)** trimmed to each part's real alpha silhouette.
  - **2.5D Exploded View (`Layer Split`)** to inspect all depth layers in real time.
- **7 Expressions & 6 Motions**:
  - Expressions: `Normal`, `Pout`, `Blush`, `Wink`, `Surprised`, `Sleepy`, and the DeepSeek Easter egg **`Thinking (487s)`**.
  - Motions: `Nod`, `Head Tilt`, `Talk`, `Ocean Breeze`, `Bounce`, `Tail Wag`.

## 3-Step Workflow / 三步制作路径

1. **Generate 2K Master Portrait (Google Flow · Nano Banana 3 · 0 Credits)**  
   Generate a crisp front-facing character sheet on a pure `#00FF00` green-screen background for clean chroma keying.
2. **In-Place Layer Splitting & Auto-Inpainting**  
   In the Flow editor on the exact same 2K image, split out `body`, `back_hair`, `whale_tail`, `front_hair`, `headdress_ears`, and `head_clean` (bare forehead), then derive `closed_eyes`, `open_mouth`, and `blank_skin` from `head_clean`. Hidden regions (forehead under bangs, shoulders behind hair, tail root) are automatically inpainted while staying pixel-locked.
3. **Surgical Sub-Part Extraction + WebGL2 Rigging**  
   Run `scripts/build_rig_assets.py` (PIL + NumPy) on `raw_flow/*.png` to extract all 25 tight-cropped, despilled, RGB-edge-bled PNGs + `assets/parts/rig_manifest.json`, and drive them in real time via `viewer/engine.js` & `viewer/rig.js`.

## Interactive Controls / 交互操作

- **Left-drag**: Gaze tracking & 2.5D head rotation
- **Click**: Playful hop / bounce reaction
- **Right-drag / Scroll wheel**: Pan & zoom camera
- **Hotkeys**: `R` Reset View · `M` Toggle Mesh Wireframe · `E` Toggle 2.5D Layer Split

## Project Layout / 目录结构

```text
.
├── index.html                  # Instant redirect to viewer/index.html
├── viewer/
│   ├── index.html              # Live2D Rig Viewer UI
│   ├── style.css               # Dark studio UI styling
│   ├── engine.js               # Zero-dependency WebGL2 deformable mesh & stencil engine
│   └── rig.js                  # 2.5D head/face kinematics, spring physics, expressions & motions
├── assets/parts/               # 25 ready-to-run transparent RGBA parts + rig_manifest.json
├── scripts/
│   ├── build_rig_assets.py     # Chroma-key + facial-diff 25-part extractor & manifest builder
│   └── compose_audio.py        # Procedural aquatic studio soundtrack & UI SFX synth
└── docs/breakdown.png          # Pipeline & layer breakdown overview
```

## License

MIT License — free to learn from, remix, and adapt for your own characters.
