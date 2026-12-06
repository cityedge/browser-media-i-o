import { checkAbort } from './errors.js';
import { copyFail } from './video-copy-errors.js';

type Box = { type: string; start: number; body: number; end: number };
const ascii = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));
/** Validate structures the demuxer's public API cannot report without silently normalizing them. */
async function trackTable(file: Blob, trackId: number, signal: AbortSignal) {
  const read = async (at: number, size: number) => {
    checkAbort(signal);
    if (size < 0 || size > 64 * 1024 * 1024 || at + size > file.size) copyFail('LIMIT', 'Invalid or oversized MP4 metadata.', 'RESOURCE_LIMIT');
    const b = new Uint8Array(await file.slice(at, at + size).arrayBuffer()); checkAbort(signal); return b;
  };
  const boxes = async (start: number, end: number): Promise<Box[]> => {
    const result: Box[] = [];
    for (let at = start; at < end;) {
      if (at + 8 > end) copyFail('CONTAINER', 'Truncated MP4 box.');
      const h = await read(at, Math.min(16, end - at)), v = new DataView(h.buffer);
      let size = v.getUint32(0), header = 8;
      if (size === 1) { if (h.length < 16) copyFail('CONTAINER', 'Truncated extended box.'); size = Number(v.getBigUint64(8)); header = 16; }
      else if (size === 0) size = end - at;
      if (!Number.isSafeInteger(size) || size < header || at + size > end) copyFail('CONTAINER', 'Invalid MP4 box size.');
      result.push({ type: ascii(h, 4), start: at, body: at + header, end: at + size });
      if (result.length > 100000) copyFail('LIMIT', 'Too many MP4 boxes.', 'RESOURCE_LIMIT');
      at += size;
    }
    return result;
  };
  const one = (list: Box[], type: string) => {
    const found = list.filter(x => x.type === type);
    if (found.length !== 1) copyFail('CONTAINER', `Expected one ${type} box.`);
    return found[0];
  };
  const top = await boxes(0, file.size);
  if (top.some(x => ['moof', 'sidx'].includes(x.type))) copyFail('CONTAINER', 'Fragmented MP4 is not supported for video copy.');
  one(top, 'ftyp'); const moov = one(top, 'moov'), movie = await boxes(moov.body, moov.end);
  if (movie.some(x => x.type === 'mvex')) copyFail('CONTAINER', 'Fragmented MP4 is not supported.');
  const mvhd = one(movie, 'mvhd'), mh = await read(mvhd.body, Math.min(32, mvhd.end - mvhd.body));
  const movieScale = new DataView(mh.buffer).getUint32(mh[0] === 1 ? 20 : 12);
  let selected: Box[] | undefined;
  for (const trak of movie.filter(x => x.type === 'trak')) {
    const children = await boxes(trak.body, trak.end), tkhd = one(children, 'tkhd');
    const h = await read(tkhd.body, Math.min(32, tkhd.end - tkhd.body));
    if (new DataView(h.buffer).getUint32(h[0] === 1 ? 20 : 12) === trackId) selected = children;
  }
  if (!selected || !movieScale) copyFail('CONTAINER', 'Invalid track or movie timescale.');
  let editDuration: number | null = null, editTime = 0, emptyEdit = false;
  if (selected.filter(b => b.type === 'edts').length > 1) copyFail('TIMELINE', 'Multiple edit lists.');
  const edts = selected.find(x => x.type === 'edts');
  if (edts) {
    const elst = one(await boxes(edts.body, edts.end), 'elst'), b = await read(elst.body, elst.end - elst.body), v = new DataView(b.buffer);
    const count = v.getUint32(4), stride = b[0] === 1 ? 20 : 12;
    if (b[0] > 1 || count < 1 || count > 2 || b.length !== 8 + count * stride) copyFail('TIMELINE', 'Multiple/invalid MP4 edits are unsupported.');
    for (let i = 0; i < count; i++) {
      const at = 8 + i * stride, duration = b[0] === 1 ? Number(v.getBigUint64(at)) : v.getUint32(at);
      const time = b[0] === 1 ? Number(v.getBigInt64(at + 8)) : v.getInt32(at + 4);
      if (v.getInt16(at + stride - 4) !== 1 || v.getInt16(at + stride - 2) !== 0
        || time < -1 || (time === -1 ? i !== 0 || count !== 2 : i !== count - 1)) copyFail('TIMELINE', 'Only one unit-rate media edit with optional initial empty edit is supported.');
      if (time === -1) emptyEdit = true;
      else { editTime = time; editDuration = duration / movieScale; }
    }
  }
  const mdia = one(selected, 'mdia'), media = await boxes(mdia.body, mdia.end), minf = one(media, 'minf');
  const stbl = one(await boxes(minf.body, minf.end), 'stbl'), table = await boxes(stbl.body, stbl.end);
  if (table.some(x => ['senc', 'saiz', 'saio'].includes(x.type))) copyFail('CONTAINER', 'Encrypted samples are unsupported.');
  const stsd = one(table, 'stsd'), sh = await read(stsd.body, 8);
  if (new DataView(sh.buffer).getUint32(4) !== 1) copyFail('CONFIGURATION_CHANGE', 'Multiple sample descriptions are unsupported.');
  const entries = await boxes(stsd.body + 8, stsd.end);
  const stsc = one(table, 'stsc'), sc = await read(stsc.body, stsc.end - stsc.body), sv = new DataView(sc.buffer);
  const count = sv.getUint32(4);
  if (sc.length !== 8 + count * 12) copyFail('CONTAINER', 'Invalid sample-to-chunk table.');
  for (let i = 0; i < count; i++) if (sv.getUint32(16 + i * 12) !== 1) copyFail('CONFIGURATION_CHANGE', 'Sample description changes are unsupported.');
  return { boxes, one, read, entries, editTime, emptyEdit, editDuration, movieScale, movie, selected, table, media };
}

export async function inspectCopyContainer(file: Blob, trackId: number, signal: AbortSignal) {
  const { boxes, one, read, entries, editDuration, movieScale, table } = await trackTable(file, trackId, signal);
  if (table.some(x => x.type === 'sgpd' || x.type === 'sbgp')) copyFail('CONTAINER', 'Video sample groups are unsupported.');
  const entry = one(entries, 'avc1');
  const fields = await boxes(entry.body + 78, entry.end);
  let pixelAspectRatio: { num: number; den: number } | undefined;
  let colorTag = '';
  for (const field of fields) {
    if (!['avcC', 'pasp', 'colr', 'btrt', 'fiel'].includes(field.type)) copyFail('DISPLAY_METADATA', `Unsupported video sample metadata: ${field.type}.`);
    if (field.type === 'colr') {
      const c = await read(field.body, field.end - field.body), v = new DataView(c.buffer);
      if (!['nclx', 'nclc'].includes(ascii(c, 0)) || c.length < 10) copyFail('DISPLAY_METADATA', 'ICC color profiles are unsupported.');
      // Absent colr and an all-unspecified nclx use the same SPS/default interpretation.
      if (v.getUint16(4) !== 2 || v.getUint16(6) !== 2 || v.getUint16(8) !== 2 || (c[10] & 128))
        colorTag = [v.getUint16(4), v.getUint16(6), v.getUint16(8), c[10] & 128].join(',');
      if (![1, 2, 5, 6, 9].includes(v.getUint16(4)) || ![1, 2, 6, 13, 14, 15, 16, 18].includes(v.getUint16(6))
        || ![0, 1, 2, 5, 6, 9].includes(v.getUint16(8))) copyFail('DISPLAY_METADATA', 'Unsupported color interpretation.');
    }
    if (field.type === 'fiel') { const f = await read(field.body, 2); if (f[0] !== 1) copyFail('DISPLAY_METADATA', 'Interlaced display metadata is unsupported.'); }
    if (field.type === 'pasp') {
      const p = await read(field.body, 8), v = new DataView(p.buffer);
      pixelAspectRatio = { num: v.getUint32(0), den: v.getUint32(4) };
      if (!pixelAspectRatio.num || !pixelAspectRatio.den) copyFail('DISPLAY_METADATA', 'Invalid pixel aspect ratio.');
    }
  }
  one(fields, 'avcC');
  return { editDuration, movieScale, pixelAspectRatio, colorTag };
}

/** Certify only complete AAC access units on an identity presentation timeline. */
export async function inspectAacTable(file: Blob, trackId: number, signal: AbortSignal) {
  const { boxes, one, read, entries, editTime, emptyEdit, editDuration, movie, movieScale, selected, table, media } =
    await trackTable(file, trackId, signal);
  if (editTime > 0) copyFail('AAC_PRIMING', 'The AAC edit skips leading samples (encoder priming or a source trim).');
  if (emptyEdit || table.some(b => b.type === 'ctts')) copyFail('TIMELINE', 'AAC requires an offset or composition offsets.');
  if (table.some(b => b.type === 'sgpd' || b.type === 'sbgp')) copyFail('AAC_SAMPLE_GROUP', 'AAC sample groups may require decoder preroll.');
  for (const box of [...movie, ...selected].filter(b => b.type === 'udta' || b.type === 'meta')) {
    if (new TextDecoder('latin1').decode(await read(box.body, box.end - box.body)).includes('iTunSMPB')) copyFail('TIMELINE', 'Private gapless audio metadata is unsupported.');
  }
  const entry = one(entries, 'mp4a'), head = new DataView((await read(entry.body, 28)).buffer);
  if (head.getUint16(8) !== 0) copyFail('CODEC', 'Unsupported AAC sample entry version.');
  const fields = await boxes(entry.body + 28, entry.end);
  one(fields, 'esds');
  if (fields.some(b => !['esds', 'btrt'].includes(b.type))) copyFail('CODEC', 'Unsupported AAC sample entry extensions.');
  const mdhd = one(media, 'mdhd'), md = new DataView((await read(mdhd.body, mdhd.end - mdhd.body)).buffer);
  const v1 = md.getUint8(0) === 1, rate = md.getUint32(v1 ? 20 : 12);
  const duration = v1 ? Number(md.getBigUint64(24)) : md.getUint32(16);
  const tkhd = one(selected, 'tkhd'), tk = new DataView((await read(tkhd.body, tkhd.end - tkhd.body)).buffer);
  const trackTicks = tk.getUint8(0) === 1 ? Number(tk.getBigUint64(28)) : tk.getUint32(20);
  if (tk.getInt16(tk.getUint8(0) === 1 ? 48 : 36) !== 0x100) copyFail('TIMELINE', 'Non-unity source audio volume is unsupported.');
  if (!Number.isSafeInteger(duration) || !rate || trackTicks !== Math.round(duration / rate * movieScale))
    copyFail('TIMELINE', 'The track presentation duration differs from the AAC media duration.');
  const stts = one(table, 'stts'), times = new DataView((await read(stts.body, stts.end - stts.body)).buffer);
  if (times.byteLength !== 8 + 8 * times.getUint32(4)) copyFail('TIMELINE', 'Invalid AAC time table.');
  let packets = 0;
  for (let at = 8; at < times.byteLength; at += 8) {
    if (times.getUint32(at + 4) !== 1024) copyFail('TIMELINE', 'AAC packet has padding or a partial duration.');
    packets += times.getUint32(at);
  }
  const stsz = one(table, 'stsz'), sizes = new DataView((await read(stsz.body, stsz.end - stsz.body)).buffer);
  const fixedSize = sizes.getUint32(4), sizeCount = sizes.getUint32(8);
  if (sizes.byteLength !== 12 + (fixedSize ? 0 : 4 * sizeCount)) copyFail('CONTAINER', 'Invalid AAC sample sizes.');
  if (fixedSize > 32 * 1024 * 1024) copyFail('LIMIT', 'AAC packet exceeds size limit.', 'RESOURCE_LIMIT');
  for (let at = 12; at < sizes.byteLength; at += 4) {
    const size = sizes.getUint32(at);
    if (!size || size > 32 * 1024 * 1024) copyFail('LIMIT', 'Invalid or oversized AAC packet.', 'RESOURCE_LIMIT');
  }
  if (!packets || packets !== sizes.getUint32(8) || packets * 1024 !== duration ||
      (editDuration !== null && duration / rate !== editDuration)) copyFail('TIMELINE', 'AAC presentation does not cover every complete packet.');
  return { rate, samples: duration, packets };
}
