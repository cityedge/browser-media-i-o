# Browser Media I/O

WebアプリにMP4・MP3・WAVの読み取り、映像フレーム／PCMの取得、MP4・MP3の出力を追加するJavaScript / TypeScriptライブラリです。
変換はブラウザ内で行います。編集UI、描画、音声ミックス、再生同期は利用アプリが担当します。

**[通常HTMLに組み込む](docs/LOCAL_DISTRIBUTION.md)** · [npm版の導入](docs/GETTING_STARTED.md) · [API](docs/API.md) · [変更履歴](CHANGELOG.md)

0.8.1では、エンコーダー遅延を記録したMP3を開いたとき、PCMの開始位置にその情報を反映します。末尾のパディングは残る場合があります。[MP3の実測結果と利用上の注意](docs/VALIDATION_0.8.1.md)

0.8.0では、複数のH.264 MP4を指定順に結合し、元AACの保持・音楽への差し替え・音声なしを選べます。[複数MP4の結合と対応条件](docs/VIDEO_CONCAT.md)

0.7.1は、MP4の書き込み済みバイト数と失敗した操作を取得できます。ローカルHTMLから保存先を選び、Workerで映像とマットを途中保存するサンプルも配布しています。[0.7.1の改修・検証報告](docs/VALIDATION_0.7.1.md) · [直接保存の実装例](docs/STREAM_SAVE.md) · [リリース](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.7.1)

0.7.0では、明示的な`validation:'container'`で警告があっても映像コピーを出力できます。
同期サンプル境界、警告、省略・時間調整件数を返します。既定は従来の厳格検査です。[設定と制約](docs/VIDEO_COPY.md)。
Zoom録画をSPSのgap許可フラグだけで拒否する問題も修正しました。
81分26秒の実録画で全映像コピーと音声加工付き出力を確認しています。[0.6.1の検証記録](docs/VALIDATION_0.6.1.md)。
[0.7.0の検証記録](docs/VALIDATION_0.7.0.md)と[Release](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.7.0)を参照してください。

0.6.0では、[H.264映像の無再圧縮カット・連結と加工済みPCMのAAC出力](docs/VIDEO_COPY.md)を追加しました。
動作範囲と測定条件は[0.6.0の検証記録](docs/VALIDATION_0.6.0.md)を参照してください。

## ローカルサーバーなしで使う

画像や動画フレームをCPUで縦横2倍に拡大する場合は、別配布の [CPU Video 2×](video-upscaler/README.md) を利用できます。

0.3.0以降の通常script版は、**このライブラリを使うアプリ自身のindex.htmlを直接開く**構成に対応します。
利用アプリのフォルダーにJSを置き、通常のscriptタグで読み込みます。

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

| 導入方法 | 利用するもの |
|---|---|
| 通常HTML・file://起動 | `browser-media-io-browser-0.8.1.zip` のJS。ビルド時は `dist/browser/` |
| npm / バンドラー | `browser-media-io-0.8.1.tgz`。ES Modules・型定義を含む |
| MP3出力だけを追加 | `browser-mp3-0.8.1.zip` の `browser-mp3.js` |
| 直接保存を試す | `browser-media-io-stream-save-0.8.1.zip` を展開して `index.html` を開く |
| 変更・再ビルド | このリポジトリ、または対応する `browser-media-io-sources-0.8.1.zip` |

[公開済み配布物はGitHub Releases](https://github.com/cityedge/browser-media-i-o/releases)にあります。
ソースからの生成には下記コマンドを使用してください。

MP4映像はVBR・CBR・CQPとエンコーダー優先を指定でき、出力結果から実測平均映像ビットレートを取得できます。
設定例と制約は[映像のレート制御](docs/API.md#映像のレート制御040以降)を参照してください。
0.5.0から[MP3のCBR・VBR・ABR出力](docs/MP3.md)にも対応します。MP3用WASMの追加はありません。
従来の[0.2.1](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.2.1)と
[0.2.0](https://github.com/cityedge/browser-media-i-o/releases/tag/v0.2.0)の配布物は各Releaseから取得できます。
npmレジストリには公開していません。

## 主なAPI

| API | 用途 |
|---|---|
| `probe(file)` | トラック、コーデック、サイズ、時刻・長さの情報 |
| `openMedia(file)` | シーク、連続フレーム、時刻付きPCM、キャンセル |
| `decodeAudio(file)` | 音声の全デコードと実サンプル数の取得 |
| `renderMp4(options)` | Canvas描画と音声から固定fpsのMP4を生成 |
| `createMp4Writer(options)` | 映像・PCMを逐次渡してMP4を生成 |
| `openVideoCopy(file)` | 安全な区間を計画し、映像コピー＋加工済みPCMでMP4を生成（0.6.0） |
| `enableAacFallback(options)` | 必要時に同梱／追加インストールしたAAC拡張を有効化 |
| `wavToMp3(wav)` / `encodeMp3(audio)` | 完成済み音声をMP3に変換 |

通常script版の `BrowserMediaIO` は従来の終了保証を使います。
内部デコーダーへの接続コードを読み込まない場合は、別JSの `BrowserMediaIOPublic` を選んでください。
npm版ではそれぞれ `browser-media-io` と `browser-media-io/public` です。
両方とも同じ入力機能を提供しますが、キャンセル後の終了保証が異なります。[API契約](docs/API.md)を参照してください。

## ビルド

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

テストにはPlaywrightとFFmpeg/ffprobeが必要です。[環境設定](docs/BUILDING.md) /
[0.5.0の検証範囲](docs/VALIDATION_0.5.0.md) /
[0.4.0の検証範囲](docs/VALIDATION_0.4.0.md) /
[0.3.0の検証範囲](docs/VALIDATION_0.3.0.md) /
[0.2.1のAPI検証](docs/VALIDATION_0.2.1.md) /
[長尺・性能検証](docs/VALIDATION_0.2.md)。

## 対応範囲

デスクトップChrome / Edgeを中心に検証しています。Safari・Firefox・モバイルは未検証です。
利用可能なコーデックはOS・ブラウザ・設定に依存します。
file://でのBlob保存、2時間合成素材の映像コピーと位置指定ストリーム出力、HTTPSでの実FileSystemWritableFileStreamを検証しています。
0.7.1ではWindowsのChrome・Edgeで、file://とHTTPSからOSの保存ダイアログを開き、実ファイルへの保存と取り消しを確認しました。[直接保存の測定条件](docs/STREAM_SAVE.md)
サンプル画面の60秒・128 MiBという上限はサンプル固有で、ライブラリ全体の固定上限ではありません。

本体はMIT。依存はMPL-2.0やLGPLなどの別ライセンスです。
[第三者通知](THIRD_PARTY_NOTICES.md)と[対応ソース・再ビルド方法](docs/SOURCES.md)を確認してください。
