# CPU Video 2× 0.4.0

ブラウザーのCPUで不透明なSDRのRGBA8画像を縦横2倍に拡大します。通常のscriptをHTMLと同じフォルダーに置いて直接開けます。GPU、サーバー、追加ダウンロードは不要です。

| 方式 | 必要なJS | 特徴 |
| --- | --- | --- |
| `classic`（既定） | `cpu-video-2x.js` | 従来の学習済み係数表。細かな質感を残し、シャープネスを調整できます。WASM不要です。 |
| `live-action` | 上記と `browser-sr.js` | LiveActionSR Quality混合INT8。圧縮ノイズや輪郭のざらつきを抑えます。肌や細部が滑らかになりすぎる場合があります。シャープネスはオフ固定です。 |

## 方式を選択する

```html
<script src="cpu-video-2x.js"></script>
<script src="browser-sr.js"></script>
<script>
async function processFrames(width, height, frames, consume, useLiveAction, signal) {
  const options = useLiveAction
    ? {model: 'live-action'}
    : {model: 'classic', sharpness: 1};
  const session = await CpuVideo2x.createSession({width, height, signal, ...options});
  try {
    for await (const rgba of frames) {
      const pixels = await session.upscale(rgba);
      await consume(new ImageData(pixels, session.width, session.height));
    }
  } finally {
    session.close();
  }
}
</script>
```

- 1フレームずつ処理し、次の呼び出しまでに出力を使い終えてください。従来方式はバッファを再利用します。保持する場合は `.slice()` でコピーします。寸法・方式・強さを切り替えるときはセッションを作り直します。
- `signal` にはAbortSignalを渡せます。中止後はセッションを作り直します。従来方式の同期計算中はフレームの処理が終わるまで待ちます。
- LiveActionSRにはWebAssembly SIMDが必要です。並列数は既定で最大6、`workers` は0〜16です。標準ではBlobのWorkerを起動します。0では呼び出し元で計算します。利用環境の制限で起動できない場合はエラーを返します。LiveActionSRに0以外の `sharpness` を指定するとエラーになります。
- 自作部分はMIT（`LICENSE.md`）です。LiveActionSRを含む配布では、モデルのMIT表記（`LICENSE-LiveActionSR.txt`）と出典情報（`MODELS.md`）も同梱してください。WASMの演算コードとモデルは `browser-sr.js` に埋め込まれています。

## 従来方式だけを使う最小の組み込み例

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
