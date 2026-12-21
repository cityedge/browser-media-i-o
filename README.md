# Browser Media I/O

ブラウザーで動画・音声を扱うためのJavaScript / TypeScriptライブラリを2つ公開しています。どちらもローカルサーバーなしで、アプリの `index.html` を直接開いて使えます。

| ライブラリ | できること | ダウンロード |
|---|---|---|
| **[Browser Media I/O 0.8.1](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.8.1)** | MP4・MP3・WAVの読み取り、映像フレーム・PCMの取得、MP4・MP3の出力、H.264映像の無再圧縮カット・結合 | [ブラウザー用ZIP](https://github.com/cityedge/browser-media-i-o/releases/download/v0.8.1/browser-media-io-browser-0.8.1.zip) |
| **[CPU Video 2× 0.4.0](https://github.com/cityedge/browser-media-i-o/releases/tag/cpu-video-2x-v0.4.0)** | GPUを使わずに画像・動画フレームを縦横2倍に拡大。従来方式とLiveActionSRを選択可能 | [組み込み用ZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.4.0/cpu-video-2x-0.4.0.zip) · [デモZIP](https://github.com/cityedge/browser-media-i-o/releases/download/cpu-video-2x-v0.4.0/cpu-video-2x-0.4.0-demo.zip) |

## CPU Video 2× で画像・動画をアップスケールする

画質を比べるには、デモZIPを展開して `index.html` を開き、画像またはMP4を選びます。左右の比較表示で仕上がりを確認し、PNGやMP4を保存できます。動画の読み書きに使うBrowser Media I/Oもデモに同梱しています。

アプリに拡大処理だけを追加する場合は、CPU Video 2×の組み込み用ZIPを使います。従来方式はシャープネスを調整できます。圧縮ノイズを抑えて滑らかに仕上げるLiveActionSRは、WebAssembly SIMDを使用し、シャープネスはオフ固定です。[方式の違いと動作条件](video-upscaler/README.md) · [組み込み例](video-upscaler/cpu/INTEGRATION.md)

## Browser Media I/O をローカルサーバーなしで使う

[通常HTMLに組み込む](docs/LOCAL_DISTRIBUTION.md) · [npm版の導入](docs/GETTING_STARTED.md) · [API](docs/API.md) · [変更履歴](CHANGELOG.md) · [0.8.1のMP3入力に関する注意点](docs/VALIDATION_0.8.1.md)

ブラウザー用ZIPを展開し、`examples/local/index.html` を直接開くと動作を試せます。自作アプリに組み込むには、`browser-media-io.js` をアプリのフォルダーに置き、通常のscriptタグで読み込みます。

```html
<script src="./lib/browser-media-io.js"></script>
<script>
  async function inspect(file) {
    const input = await BrowserMediaIO.openMedia(file);
    try { return await input.probe(); }
    finally { input.close(); }
  }
</script>
```

AACのWASMとMP3 Workerも同梱済みです。利用時にNode.js・ローカルサーバー・CDNは不要です。
素材はファイル選択で得たFile/Blobを渡します。
アプリ自身に外部ES Modulesやローカルファイルへのfetchがある場合は、その部分にもfile://対応が必要です。

### 用途別の配布物

| 用途 | ダウンロードと使い方 |
|---|---|
| npm / バンドラーで使う | [ES Modules・型定義入りのtgz](https://github.com/cityedge/browser-media-i-o/releases/download/v0.8.1/browser-media-io-0.8.1.tgz) をローカルからインストールします。npmレジストリには未公開です。 |
| MP3出力だけを追加する | [MP3専用ZIP](https://github.com/cityedge/browser-media-i-o/releases/download/v0.8.1/browser-mp3-0.8.1.zip) の `browser-mp3.js` を使います。 |
| MP4の直接保存を試す | [直接保存サンプルZIP](https://github.com/cityedge/browser-media-i-o/releases/download/v0.8.1/browser-media-io-stream-save-0.8.1.zip) を展開して `index.html` を開きます。[実装例](docs/STREAM_SAVE.md) |
| 本体を変更・再ビルドする | このリポジトリ、または [0.8.1の対応ソースZIP](https://github.com/cityedge/browser-media-i-o/releases/download/v0.8.1/browser-media-io-sources-0.8.1.zip) を使います。 |

過去の配布物は [GitHub Releases](https://github.com/cityedge/browser-media-i-o/releases) から取得できます。

## Browser Media I/O の主なAPI

変換はブラウザー内で行います。編集UI、描画、音声ミックス、再生同期は利用アプリが担当します。

| API | 用途 |
|---|---|
| `probe(file)` | トラック、コーデック、サイズ、時刻・長さの情報 |
| `openMedia(file)` | シーク、連続フレーム、時刻付きPCM、キャンセル |
| `decodeAudio(file)` | 音声の全デコードと実サンプル数の取得 |
| `renderMp4(options)` | Canvas描画と音声から固定fpsのMP4を生成 |
| `createMp4Writer(options)` | 映像・PCMを逐次渡してMP4を生成 |
| `openVideoCopy(file)` | 単一MP4内の区間を無再圧縮でカット・連結。[設定と制約](docs/VIDEO_COPY.md) |
| `openVideoConcat(placements)` | 複数のH.264 MP4を無再圧縮で結合し、元AACの保持・音楽への差し替え・音声なしを選択。[結合条件](docs/VIDEO_CONCAT.md) |
| `enableAacFallback(options)` | 必要時に同梱／追加インストールしたAAC拡張を有効化 |
| `wavToMp3(wav)` / `encodeMp3(audio)` | 完成済み音声をMP3に変換 |

MP4映像はVBR・CBR・CQPとエンコーダー優先を指定でき、出力結果から実測平均映像ビットレートを取得できます。MP3はCBR・VBR・ABRに対応します。[映像のレート制御](docs/API.md#映像のレート制御040以降) · [MP3の設定](docs/MP3.md)

通常script版の `BrowserMediaIO` は従来の終了保証を使います。
内部デコーダーへの接続コードを読み込まない場合は、別JSの `BrowserMediaIOPublic` を選んでください。
npm版ではそれぞれ `browser-media-io` と `browser-media-io/public` です。
両方とも同じ入力機能を提供しますが、キャンセル後の終了保証が異なります。[API契約](docs/API.md)を参照してください。

## Browser Media I/O のビルド

開発者はNode.js 22.12以降を使います。利用アプリのエンドユーザーには不要です。

```sh
npm ci
npm run build
npm run package:browser   # 通常script版の軽量ZIP
npm run package:release   # npm・MP3・対応ソースを含むRelease用ファイル一式
```

生成物は `dist/` と `output/releases/` に出力します。
大きな依存ソースは対応ソースZIPだけに含め、組み込み用ZIPやGitの通常ツリーには含めません。
[詳しいビルド・配布手順](docs/BUILDING.md)を参照してください。

## 利用例とテスト

- [通常script版の例](examples/local/)：ビルド後の `dist/browser/examples/local/index.html` を直接開けます。
- [Canvas＋音声](examples/canvas-with-audio.ts)、[動画の再出力](examples/video-roundtrip.ts)、[公開APIの読込](examples/public-input.ts)。
- [Worker＋PCM](examples/worker-export.ts)、[WebGL](examples/webgl-frame.ts)、[WAV保存にMP3を追加](docs/MP3.md)。
- [Framecraft](docs/FRAMECRAFT.md)：画像・動画・音声・字幕を組み合わせるアプリ実装例。Viteで動作します。

```sh
npm test                 # 型検査・入出力91件・アプリ6件・映像コピー
npm run test:local       # 実際の軽量ZIPを展開し、file://・オフラインで検証
npm run check:distribution # 公開ファイル・文書リンク・npm収録範囲を検査
```

テストにはPlaywrightとFFmpeg/ffprobeが必要です。[環境設定](docs/BUILDING.md) · [バージョン別の変更履歴と検証結果](CHANGELOG.md)

## 対応範囲

デスクトップChrome / Edgeを中心に検証しています。Safari・Firefox・モバイルは未検証です。
利用可能なコーデックはOS・ブラウザ・設定に依存します。
file://でのBlob保存、2時間合成素材の映像コピーと位置指定ストリーム出力、HTTPSでの実FileSystemWritableFileStreamを検証しています。
0.7.1ではWindowsのChrome・Edgeで、file://とHTTPSからOSの保存ダイアログを開き、実ファイルへの保存と取り消しを確認しました。[直接保存の測定条件](docs/STREAM_SAVE.md)
サンプル画面の60秒・128 MiBという上限はサンプル固有で、ライブラリ全体の固定上限ではありません。

本体はMIT。依存はMPL-2.0やLGPLなどの別ライセンスです。
[第三者通知](THIRD_PARTY_NOTICES.md)と[対応ソース・再ビルド方法](docs/SOURCES.md)を確認してください。
