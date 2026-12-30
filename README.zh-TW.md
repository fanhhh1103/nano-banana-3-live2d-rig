# Nano Banana 3 × WebGL2 Live2D 風格模型檢視器

[English／简体中文](README.md)

以 DeepSeek 的鯨魚女僕「大肥魚」為例，看看一張立繪如何拆成 25 個透明部件，再用 WebGL2 即時驅動三角網格。想先看效果，直接使用專案隨附的部件即可，無須安裝前端套件或建置。

## 在本機開啟

準備 Git、Python 3 和支援 WebGL2 的瀏覽器。在終端機執行下列指令。

```bash
git clone https://github.com/fanhhh1103/nano-banana-3-live2d-rig.git
cd nano-banana-3-live2d-rig
python3 -m http.server 8000
```

保持終端機開啟，在 Chrome、Safari 或 Edge 前往 [檢視器](http://localhost:8000/viewer/index.html)。請從專案根目錄啟動伺服器，讓瀏覽器能讀取同層的 assets 目錄。結束時按 Ctrl+C。

## 操作方式

| 操作 | 效果 |
| --- | --- |
| 按住滑鼠左鍵拖曳 | 讓視線與頭部跟著游標移動 |
| 點一下角色 | 讓角色彈跳 |
| 按住右鍵拖曳／滾動滾輪 | 平移／縮放畫面 |
| M（Show Mesh） | 顯示或隱藏沿部件輪廓裁切的網格 |
| E（Layer Split） | 沿深度方向展開或收合圖層 |
| R（Reset View） | 重設視角 |

左側可選擇平常、嘟嘴、臉紅、眨單眼、驚訝、睏倦與思考（487 秒）七種表情。動作有點頭、歪頭、說話、海風、彈跳與擺尾。試著展開圖層，再到右側逐一取消勾選部件，觀察眼白、虹膜和眼皮如何疊合。

## 從立繪到模型

1. **準備原圖**。原作者用 Google Flow 的 Nano Banana 3 產生 2K 正面立繪，以純綠色 `#00FF00` 為背景，方便去背。
2. **原位拆圖與補繪**。在相同畫布上分出身體、後髮、鯨尾、前髮、頭飾與耳朵，以及露出額頭的臉部底圖。從底圖製作閉眼、張嘴與空白膚色版本。補齊瀏海下的額頭、頭髮後的肩膀與尾根，保持各圖位置一致。
3. **擷取部件**。[擷取腳本](scripts/build_rig_assets.py) 使用 Pillow 和 NumPy，讀取 `raw_flow/*.png`，去除綠邊、向外延伸邊緣色彩，再裁切出透明 PNG 並建立 [部件清單](assets/parts/rig_manifest.json)。原始分層圖未隨附。重新產生部件前，請先備份輸出目錄，並依腳本核對檔名與座標。

[網格引擎](viewer/engine.js) 用 WebGL2 樣板緩衝區限制虹膜的顯示範圍。[模型控制程式](viewer/rig.js) 模擬圓柱曲面上的轉頭視差，讓五官隨頭部轉動。眉毛可調整高度、傾角與弧度，嘴型則在閉嘴、張嘴、嘟嘴與驚訝之間切換。頭髮、鯨鰭耳、尾鰭與身體的回彈由彈簧阻尼模型控制。

另見[拆圖流程圖](docs/breakdown.png)與 [MIT 授權條款](LICENSE)。
