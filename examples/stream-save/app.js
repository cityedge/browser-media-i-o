const el = id => document.getElementById(id);
const handles = {};
let worker, busy = false, finishing = false, message = ['', ''];
const tr = (ja, en) => el('lang').value === 'ja' ? ja : en;
const supported = () => isSecureContext && typeof showSaveFilePicker === 'function' && typeof Worker === 'function'
  && typeof OffscreenCanvas === 'function' && typeof VideoEncoder === 'function';
function refresh() {
  document.documentElement.lang = el('lang').value;
  for (const item of document.querySelectorAll('[data-ja]')) item.textContent = tr(item.dataset.ja, item.dataset.en);
  const pair = el('pair').checked;
  el('matte').hidden = !pair;
  for (const id of ['file','pair','size','front','matte']) el(id).disabled = busy;
  el('front').disabled = el('matte').disabled = busy || !supported();
  el('start').disabled = busy || !supported() || !handles.front || !el('file').files[0] || (pair && !handles.matte);
  el('stop').disabled = el('cancel').disabled = !worker || finishing;
  el('paths').textContent = [handles.front?.name, pair && handles.matte?.name].filter(Boolean).join(' / ');
  el('status').textContent = supported() ? tr(...message) : tr('この環境では直接保存できません。','Direct file saving is unavailable here.');
}
function say(ja, en = ja) { message = [ja, en]; refresh(); }
for (const id of ['lang','file','size','pair']) el(id).onchange = refresh;
for (const id of ['front','matte']) el(id).onclick = async () => {
  try {
    const handle = await showSaveFilePicker({ suggestedName: id + '.mp4', types: [{ description: 'MP4', accept: { 'video/mp4': ['.mp4'] } }] });
    if (handles[id === 'front' ? 'matte' : 'front'] && await handle.isSameEntry(handles[id === 'front' ? 'matte' : 'front'])) {
      say('映像とマットには別のファイルを選んでください。','Choose different files for video and matte.');
    } else { handles[id] = handle; say(''); }
  } catch (e) { if (e.name === 'AbortError') say('保存先の選択を取り消しました。','File selection cancelled.'); else say(e.message); }
};
el('stop').onclick = () => { worker?.postMessage({type:'stop'}); };
el('cancel').onclick = () => { worker?.postMessage({type:'cancel'}); };

// Await a reply from the actual destination before the worker reuses its write slot.
async function runExport({ file, destinations, width, height, end }, notify) {
  const relays = [], ports = [];
  const url = URL.createObjectURL(new Blob([el('worker-source').textContent], { type:'text/javascript' }));
  try {
    for (const handle of destinations) {
      const writable = await handle.createWritable();
      const {port1,port2} = new MessageChannel();
      const relay = { writable, port:port1, ended:false };
      relays.push(relay); ports.push(port2);
      port1.onmessage = async ({data}) => {
        try {
          if (data.type === 'write') await writable.write({ type:'write', position:data.position, data:data.bytes });
          else { if (data.type === 'close') await writable.close(); else await writable.abort(); relay.ended = true; }
          port1.postMessage({});
        } catch (e) { port1.postMessage({error:{name:e.name, message:e.message}}); }
      };
    }
    worker = new Worker(url);
    return await new Promise((resolve,reject) => {
      worker.onerror = e => reject(Error(e.message));
      worker.onmessageerror = () => reject(Error('Worker message could not be read.'));
      worker.onmessage = ({data}) => {
        if (data.type === 'done') resolve(data);
        else if (data.type === 'fatal') reject(Error(data.message));
        else notify(data);
      };
      worker.postMessage({type:'start', file, ports, width, height, end}, ports);
      refresh();
    });
  } finally {
    worker?.terminate(); worker = undefined; URL.revokeObjectURL(url);
    await Promise.allSettled(relays.map(async r => {
      r.port.close();
      if (!r.ended) await r.writable.abort();
    }));
  }
}
el('start').onclick = async () => {
  busy = true; finishing = false; say('準備中','Preparing');
  try {
    const [width,height] = el('size').value.split('×').map(Number);
    const result = await runExport({file:el('file').files[0], width, height,
      destinations:el('pair').checked ? [handles.front, handles.matte] : [handles.front]}, data => {
      finishing = data.type === 'finalizing';
      const counts = data.outputs.map(o => o.bytes + ' B').join(' / ');
      say((finishing ? '保存を確定中' : '生成中') + ' · ' + data.frames + ' f · ' + counts,
        (finishing ? 'Finalizing' : 'Generating') + ' · ' + data.frames + ' f · ' + counts);
    });
    const states = {saved:'保存済み', failed:'失敗', discarded:'破棄'};
    const details = (ja) => result.outputs.map((o,i) => {
      const label = ja ? ['映像','マット'][i] : ['Video','Matte'][i];
      return label + ' · ' + (ja ? states[o.state] : o.state) + ' · ' + o.frames + ' f · ' + o.bytes + ' B';
    }).join('\n');
    const reason = {complete:'完了', stopped:'途中停止', cancelled:'中止', failed:'失敗'}[result.reason];
    const note = result.error ? '\n' + result.error.operation + ' · ' + result.error.message : '';
    say(reason + '\n' + details(true) + note, result.reason + '\n' + details(false) + note);
  } catch (e) { say(e.message); } finally { busy = false; finishing = false; refresh(); }
};
refresh();
