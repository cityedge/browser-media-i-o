# CPU Video 2× 0.3.0

ブラウザー上で不透明なSDRのRGBA8画像を縦横2倍に拡大します。学習済み係数と処理は通常scriptの `cpu-video-2x.js` に同梱されています。HTMLと同じフォルダーに置いて直接開けます。実行にGPU、WASM、通信は不要です。ライセンスは同梱のMITライセンスです。

## 最小の組み込み例

```html
<input type="file" accept="image/*" id="source">
<canvas id="output"></canvas>
<script src="cpu-video-2x.js"></script>
<script>
document.querySelector('#source').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  const image = await createImageBitmap(file);
  try {
    const {width, height} = image;
    const input = new OffscreenCanvas(width, height).getContext('2d');
    input.fillStyle = 'white';
    input.fillRect(0, 0, width, height);
    input.drawImage(image, 0, 0);
    const scaler = CpuVideo2x.create(width, height, {sharpness: 1});
    const pixels = scaler.scale(input.getImageData(0, 0, width, height).data);
    const output = document.querySelector('#output');
    output.width = width * 2;
    output.height = height * 2;
    output.getContext('2d').putImageData(new ImageData(pixels, output.width, output.height), 0, 0);
  } finally {
    image.close();
  }
};
</script>
```

## フレーム処理

- `CpuVideo2x.version` で読み込んだアップスケーラーの版を確認できます。
- `CpuVideo2x.create(width, height, {sharpness})` は正の整数の入力寸法に対して処理器を作ります。シャープネスは0～4の有限数で、オフ（既定）は0、弱は1、中は2、強は4です。以前の数値0.5も使用できます。
- `scaler.scale(rgba)` に左上始まり、行パディングなしのRGBA8配列を渡します。長さは `width * height * 4` で、出力アルファは255です。透過画像は先に背景と合成してください。
- 動画では同じ入力寸法・設定の間は処理器を使い回せます。戻り値は次の呼び出しで上書きされるため、非同期の受け取り側が読み終わるまで待つか、保持するフレームだけ `.slice()` でコピーしてください。映像の読み込みと保存はアプリが担当します。
- 拡大済みの画像で強さを比較するには `CpuVideo2x.sharpen(pixels, outputWidth, outputHeight, strength)` を使用できます。0では入力配列そのものを返し、正の値では新しい配列を返します。

TypeScriptのグローバル宣言は `cpu-video-2x.d.ts` です。DOMに依存しないため、通常scriptを読み込めるDedicated Workerでも同じ画素APIを使用できます。
