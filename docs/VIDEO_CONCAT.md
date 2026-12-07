# 複数MP4の無再圧縮結合

通常scriptの `BrowserMediaIO.openVideoConcat`、`BrowserMediaIOPublic.openVideoConcat`、npmのルートと `/public` で使用できます。通常版ZIPの `examples/video-concat/index.html` を直接開くと、クリップの追加、音声モードの変更、WAV／MP3による差し替え、進捗、中止、保存を試せます。

```js
const session = await BrowserMediaIO.openVideoConcat([
  { sourceId: 'A', placementId: 'opening', file: first },
  { sourceId: 'B', placementId: 'middle', file: second },
  { sourceId: 'A', placementId: 'ending', file: first },
]);
try {
  const info = await session.inspect({ signal }); // 映像の解析結果、配置順
  const plan = await session.plan({ audioMode: 'copy', signal }); // 元音声の可否も検査
  const result = await session.exportMp4({ plan, signal, onProgress });
  // result.blob を保存。直接保存は target: { kind: 'stream', stream } を指定。
} finally { await session.close(); }
```

1本以上の非空Blob/Fileを渡します。配列順をそのまま使用し、同じBlobは一度だけ映像を解析します。素材IDは同じBlobに、配置IDは配列内で一意にします。全長クリップの連続配置に対応します。planのplacementsには要求・採用した素材内の開始終了、出力上の開始終了（秒）、調整量（現版は0）が入ります。計画は作成セッション内でのみ有効です。

映像は既存の厳格な[映像コピー条件](VIDEO_COPY.md)を満たす単一avc1/H.264トラックです。IDR、閉じたGOP、Bフレームの復号順・表示時刻、各ファイルのeditを検査し、SPS/PPSを含むAVC設定、寸法、回転・変換、SAR、色情報が一致する場合に結合します。入力timebaseが違う場合は正確な共通時間単位（最大100万tick/s）を使います。表示fpsの固定やキーフレームへの自動スナップはありません。映像索引・出力は各最大400万映像パケットです。 出力の合計時間は共通時間単位で4,294,967,295 tickまでです。

| planのaudioMode | 条件 |
|---|---|
| `copy`（既定） | 全素材が音声なし、または全素材が同一設定のAAC-LCモノ／ステレオ各1トラック。MP4で公開される音声の時間軸が0始まりで、1024サンプルの完全なパケットだけで各映像の有効区間と厳密に一致する場合に対応。圧縮ペイロードをそのままコピー |
| `none` | 元音声を使用せず映像のみ出力。元音声の形式・有無は検査条件に含めない |
| `pcm` | planにaudioSampleRateを指定し、exportMp4のaudioに既存のVideoCopyAudioを供給。サンプル数は各累積境界を整数で丸めて算出。映像全体の必要数はplan.audioSamples（チャンネル当たり）。元音声は使用しない |

copyの同期基準はMP4の有効再生区間です。AACのプリロール、先頭遅延を除くedit、末尾パディング、サンプルグループ、オフセット、独自のギャップレス情報、未対応のAAC拡張は拒否します。各素材単独で再生可能でも、独立したエンコーダーの補正が結合境界ごとに必要な場合があります。途中でPCMや音声なしへ自動切替することはありません。同じセッションで利用者が明示的に別モードを選び再計画できます。

Mediabunny 1.64.0のMP4出力には、AACの復号時に先行パケットを必要とすることを示す `roll` サンプルグループが付く場合があります。この出力を再度 `copy` の入力に使う場合も同じ検査を行います。先頭遅延など他の不一致がなく、サンプルグループだけが理由の場合は `AAC_SAMPLE_GROUP` と対象の `clipIndex` が返ります。

素材に起因する失敗は `VideoConcatError` の `code`, `reason`, `clipIndex`（0始まり）, `placementId`, `sourceId` で判別します。主なreasonは VIDEO_TRACK_COUNT、VIDEO_DIMENSIONS、AVC_CONFIG、DISPLAY_METADATA、TIME_RESOLUTION、AUDIO_PRESENCE、AUDIO_TRACK_COUNT、AUDIO_CODEC、AAC_CONFIG、AAC_PRIMING、AAC_SAMPLE_GROUP、AAC_TIMELINE、AAC_ALIGNMENT と既存映像検査の診断コードです。

Window／Dedicated Worker対応。進捗のstageはinspecting、copying、finalizing、completeで、clipIndexとplacementIdを伴います。保存先は位置指定writeに対応するWritableStream。書き込みとcloseを待った後にcompleteを通知します。Blob出力は既定256 MiB上限で、出力サイズ分のメモリが必要です。直接保存時は入力を配置ごとに開き、読み終えたら破棄し、圧縮データを一括保持しません。中止にはAbortSignalを渡し、再操作は前のPromiseの終了を待ちます。
