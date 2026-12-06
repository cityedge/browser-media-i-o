const el = id => document.getElementById(id);
const files = [];
let session, media, plan, audioInfo, controller, url;
const label = (ja, en) => el('lang').value === 'ja' ? ja : en;
function translate() {
  document.documentElement.lang = el('lang').value;
  document.querySelectorAll('[data-ja]').forEach(node => { node.textContent = node.dataset[el('lang').value]; });
}
function refresh() {
  const busy = !!controller;
  for (const id of ['files','clear','music','mode']) el(id).disabled = busy;
  el('musicLabel').hidden = el('mode').value !== 'pcm';
  el('plan').disabled = busy || !files.length || (el('mode').value === 'pcm' && !el('music').files.length);
  el('blob').disabled = el('stream').disabled = busy || !plan;
  el('stream').disabled ||= !window.showSaveFilePicker;
  el('cancel').disabled = !busy;
}
function invalidate() {
  plan = undefined;
  void session?.close(); session = undefined;
  media?.close(); media = undefined;
  if (url) URL.revokeObjectURL(url);
  el('download').hidden = true; el('status').textContent = '';
  refresh();
}
el('lang').onchange = translate;
el('files').onchange = () => {
  for (const file of el('files').files) {
    files.push(file); const li = document.createElement('li'); li.textContent = file.name; el('clips').append(li);
  }
  el('files').value = ''; invalidate();
};
el('clear').onclick = () => { files.length = 0; el('clips').replaceChildren(); invalidate(); };
el('mode').onchange = el('music').onchange = invalidate;
el('cancel').onclick = () => controller?.abort();
function progress(p) {
  el('status').textContent = '#' + (p.clipIndex + 1) + ' ' + p.stage + ' ' + (p.fraction === null ? '' : Math.round(100 * p.fraction) + '%');
}
async function run(action) {
  controller = new AbortController(); refresh();
  try { await action(controller.signal); }
  catch (e) {
    el('status').textContent = (e.clipIndex === undefined ? '' : '#' + (e.clipIndex + 1) + ' ') + (e.reason || e.code || '') + ' ' +
      (e.reason === 'AAC_PRIMING' ? label('元音声の先頭遅延を結合境界で保持できません。', 'Cannot preserve the AAC priming edit at clip boundaries.') : e.message);
  } finally { controller = undefined; refresh(); }
}
el('plan').onclick = () => {
  invalidate();
  return run(async signal => {
    session = await BrowserMediaIO.openVideoConcat(files.map((file, i) => ({ sourceId: 'source-' + i, placementId: 'clip-' + i, file })), { signal });
    let rate;
    if (el('mode').value === 'pcm') {
      media = await BrowserMediaIO.openMedia(el('music').files[0]);
      audioInfo = (await media.probe()).tracks.find(t => t.audio)?.audio;
      if (!audioInfo) throw Error(label('音声がありません。', 'Missing audio track.'));
      rate = audioInfo.sampleRate;
    }
    plan = await session.plan({ audioMode: el('mode').value, audioSampleRate: rate, signal, onProgress: progress });
    el('status').textContent = JSON.stringify(plan, null, 2);
  });
};
function save(direct) {
  return run(async signal => {
    const handle = direct ? await showSaveFilePicker({ suggestedName: 'music-video.mp4' }) : undefined;
    let audio, stream;
    if (plan.audioMode === 'pcm') {
      const { sampleRate, channels } = audioInfo, bitrate = 192000;
      await BrowserMediaIO.enableAacFallback({ sampleRate, channels, audioBitrate: bitrate });
      // One continuous source window: the helper pads missing samples and cuts at the planned end.
      const continuous = { audioSampleRate: sampleRate, ranges: [{ sourceStart: 0, sourceEnd: plan.duration,
        audioStartSample: 0, audioSamples: plan.audioSamples }] };
      audio = { mode: 'pcm', sampleRate, channels, bitrate,
        blocks: readSignal => VideoCopyExample.pcm(media, continuous, channels, readSignal) };
    }
    try {
      stream = await handle?.createWritable();
      const out = await session.exportMp4({ plan, audio, signal, onProgress: progress, target: stream && { kind: 'stream', stream } });
      if (out.blob) {
        if (url) URL.revokeObjectURL(url);
        el('download').href = url = URL.createObjectURL(out.blob); el('download').hidden = false;
      }
      el('status').textContent = label('保存用MP4が完成しました。', 'MP4 ready.') + ' ' + out.duration + ' s / ' + out.bytes + ' B';
    } catch (error) { if (stream && !stream.locked) await stream.abort().catch(() => {}); throw error; }
  });
}
el('blob').onclick = () => save(false); el('stream').onclick = () => save(true);
translate(); refresh();
