# CPU Video 2× 0.3.0

ブラウザーのCPUで、不透明なSDRのRGBA8画像を縦横2倍に拡大します。通常script 1本に学習済み係数を含み、ローカルHTMLやDedicated Workerで動作します。GPU、WASM、サーバーは不要です。

| ダウンロード | 用途 |
| --- | --- |
| [組み込み用ZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.3.0/cpu-video-2x-0.3.0.zip) | JavaScript、TypeScript型定義、組み込みガイド、MITライセンス |
| [画像・動画デモZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.3.0/cpu-video-2x-0.3.0-demo.zip) | 展開して `index.html` を直接開き、画像やMP4のシャープネスを比較して保存。動画入出力にBrowser Media I/O 0.8.1を同梱 |

`CpuVideo2x.create(width, height, {sharpness})` で処理器を作り、各フレームの画素配列を `scaler.scale(rgba)` に渡します。シャープネスはオフ（既定）＝0、弱＝1、中＝2、強＝4で、0〜4の小数も指定できます。動画では次のフレームで出力配列が再利用されます。[組み込み例とAPI](cpu/INTEGRATION.md)

## ビルド

リポジトリのルートで `node video-upscaler/cpu/package.cjs --library-only` を実行すると、組み込み用ZIPを `output/video-upscaler/cpu/` に生成します。

デモも作る場合は、[Browser Media I/O v0.8.1](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.8.1) の `browser-media-io-browser-0.8.1.zip` を `output/releases/` に置いて、`node video-upscaler/cpu/package.cjs` を実行します。展開済みの配布物を使う場合は、環境変数 `CPU_DEMO_MEDIA_IO_DIR` にそのディレクトリを指定できます。

## 学習と検証

実動画と合成画像から学習した1,536個の係数（6 KiB）を使用します。係数は同梱されているため、アプリへの組み込み時に学習を実行する必要はありません。[学習条件・実素材での画質と速度の検証](cpu/SAMPLE_VALIDATION.md)
