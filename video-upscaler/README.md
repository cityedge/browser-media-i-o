# CPU Video 2× 0.4.0

ブラウザーのCPUで、不透明なSDRのRGBA8画像を縦横2倍に拡大します。ローカルHTMLやDedicated Workerで使えます。GPU、サーバー、実行時の追加ダウンロードは不要です。

| ダウンロード | 用途 |
| --- | --- |
| [組み込み用ZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.4.0/cpu-video-2x-0.4.0.zip) | 両方式のJavaScript、TypeScript型定義、組み込みガイド、MITライセンス |
| [画像・動画デモZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.4.0/cpu-video-2x-0.4.0-demo.zip) | 展開して `index.html` を直接開き、画像やMP4で両方式を比較して保存。動画入出力にBrowser Media I/O 0.8.1を同梱 |

## 方式の選択

`CpuVideo2x.createSession({width, height, model})` で方式を指定し、各フレームを `await session.upscale(rgba)` で処理します。[組み込み例とAPI](cpu/INTEGRATION.md)

- **従来方式**（`classic`、既定）は `cpu-video-2x.js` だけで動作します。シャープネスはオフ（既定）＝0、弱＝1、中＝2、強＝4で、0〜4の小数も指定できます。0.3.0の同期APIも使えます。
- **LiveActionSR**（`live-action`）を使う場合は `browser-sr.js` も読み込みます。圧縮ノイズを抑えますが、細部が滑らかになりすぎることがあります。シャープネスはオフ固定です。WebAssembly SIMDと、標準設定ではBlobからのWorker起動が必要です。

## ビルド

リポジトリのルートで `node video-upscaler/cpu/package.cjs --library-only` を実行すると、組み込み用ZIPを `output/video-upscaler/cpu/` に生成します。

デモも作る場合は、[Browser Media I/O v0.8.1](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.8.1) の `browser-media-io-browser-0.8.1.zip` を `output/releases/` に置いて、`node video-upscaler/cpu/package.cjs` を実行します。展開済みの配布物を使う場合は、環境変数 `CPU_DEMO_MEDIA_IO_DIR` にそのディレクトリを指定できます。

## 学習と検証

従来方式は実動画と合成画像から学習した1,536個の係数（6 KiB）を使用します。[従来方式の学習条件と検証](cpu/SAMPLE_VALIDATION.md)

LiveActionSRは [PianoNicのQualityモデル](https://github.com/PianoNic/LiveActionSR/blob/8321806803572f7672a50fa6c6e971587677dc8d/models/quality.json) を独自に量子化したものです。前半6層をINT8、最終層をFP32で処理します。[モデルの出典](cpu/live-action/MODELS.md)・[MITライセンス](cpu/live-action/LICENSE-LiveActionSR.txt)

パッケージ作成後、`node video-upscaler/cpu/check-models.cjs` で両方式の基本動作を検証できます。
