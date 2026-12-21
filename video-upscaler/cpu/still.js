(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const screen = $('screen');
  const labels = Array.from(document.querySelectorAll('[data-en]'), el => [el, el.textContent]);
  let english = false, notice = ['', ''], classicStrength = '0';
  let preview, imageTask, image;

  function message(ja, en) {
    notice = [ja, en];
    $('note').textContent = notice[Number(english)];
  }
  $('lang').onclick = () => {
    english = !english;
    document.documentElement.lang = english ? 'en' : 'ja';
    $('lang').textContent = english ? '日本語' : 'English';
    for (const [el, ja] of labels) el.textContent = english ? el.dataset.en : ja;
    message(...notice);
  };

  function settings() {
    return {model: $('model').value, sharpness: Number($('sharpness').value)};
  }
  function zoom() {
    const value = $('zoom').value;
    screen.style.width = value === 'fit' ? '100%' : Number(value) * screen.width + 'px';
    $('player').style.width = screen.style.width;
    screen.style.imageRendering = value === '2' ? 'pixelated' : 'auto';
  }
  function draw(target, selected, base, mode, cut) {
    const {width, height} = target;
    const ctx = target.getContext('2d', {alpha:false});
    ctx.putImageData(new ImageData(mode === 'base' ? base : selected, width, height), 0, 0);
    if (mode !== 'split') return;
    const x = Math.round(width * cut / 100);
    if (x) ctx.putImageData(new ImageData(base, width, height), 0, 0, 0, 0, x, height);
    if (x && x < width) {
      ctx.fillStyle = '#45ecdb';
      ctx.fillRect(x, 0, 1, height);
    }
  }
  function render() {
    const mode = $('mode').value;
    $('wipe').hidden = mode !== 'split';
    if (!preview) return;
    if (mode !== 'adjusted' && !preview.base) {
      preview.base = CpuVideo2x.create(screen.width / 2, screen.height / 2).scale(preview.rgba);
      preview.rgba = null;
    }
    draw(screen, preview.selected, preview.base, mode, Number($('cut').value));
    zoom();
  }

  // One session per export. Only compute both models when the divider is visible.
  async function createProcessor({width, height, signal}) {
    const mode = $('mode').value, cut = Number($('cut').value);
    const options = mode === 'base' ? {model:'classic'} : settings();
    const source = new OffscreenCanvas(width, height);
    const target = new OffscreenCanvas(width * 2, height * 2);
    const input = source.getContext('2d', {alpha:false, willReadFrequently:true});
    const compare = mode === 'split';
    const classicSplit = compare && options.model === 'classic';
    const base = compare && !classicSplit ? CpuVideo2x.create(width, height) : null;
    const session = await CpuVideo2x.createSession({width, height, signal, ...options,
      sharpness: classicSplit ? 0 : options.sharpness});
    return {
      width: target.width, height: target.height,
      async render(frame) {
        frame.draw(input, 0, 0, width, height);
        const rgba = input.getImageData(0, 0, width, height).data;
        const pixels = await session.upscale(rgba);
        const selected = classicSplit
          ? CpuVideo2x.sharpen(pixels, target.width, target.height, options.sharpness)
          : pixels;
        draw(target, selected, base ? base.scale(rgba) : pixels, mode, cut);
        return target;
      },
      close() {
        session.close();
        source.width = source.height = target.width = target.height = 1;
      }
    };
  }

  async function showFrame(frame, width, height, signal) {
    const start = performance.now();
    const source = new OffscreenCanvas(width, height);
    const ctx = source.getContext('2d', {willReadFrequently:true});
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    if (typeof frame.draw === 'function') frame.draw(ctx, 0, 0, width, height);
    else ctx.drawImage(frame, 0, 0);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const options = settings();
    let selected, base;
    if (options.model === 'classic') {
      base = CpuVideo2x.create(width, height).scale(rgba);
      selected = CpuVideo2x.sharpen(base, 2 * width, 2 * height, options.sharpness);
    } else {
      message('LiveActionSR で処理中…', 'Processing with LiveActionSR…');
      const session = await CpuVideo2x.createSession({width, height, signal, ...options});
      try {
        selected = await session.upscale(rgba);
      } finally {
        session.close();
      }
    }
    signal.throwIfAborted();
    screen.width = 2 * width;
    screen.height = 2 * height;
    preview = {base, selected, rgba: base ? null : rgba};
    render();
    $('view').hidden = false;
    $('save').disabled = false;
    const dims = width+' × '+height+' → '+screen.width+' × '+screen.height;
    const ms = Math.round(performance.now() - start);
    message(dims+' · プレビュー '+ms+' ms', dims+' · Preview '+ms+' ms');
  }
  const motion = AnimeMotionDemo.create({showFrame, message, createProcessor});
  function clearPreview() {
    imageTask?.abort();
    preview = undefined;
    $('save').disabled = true;
    $('view').hidden = true;
  }
  async function loadImage(file) {
    imageTask = new AbortController();
    const {signal} = imageTask;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      signal.throwIfAborted();
      await showFrame(bitmap, bitmap.width, bitmap.height, signal);
    } catch (error) {
      if (!signal.aborted) message('画像処理に失敗しました。'+error.message, 'Image processing failed. '+error.message);
    } finally {
      bitmap?.close();
    }
  }
  $('file').onchange = () => {
    const file = $('file').files[0];
    if (!file) return;
    motion.reset();
    clearPreview();
    const video = file.type.startsWith('video/') || /\.(mp4|m4v)$/i.test(file.name);
    image = video ? undefined : file;
    if (video) void motion.open(file);
    else void loadImage(file);
  };
  $('model').onchange = () => {
    const live = $('model').value === 'live-action';
    if (live) classicStrength = $('sharpness').value;
    $('sharpness').disabled = live;
    $('sharpness').value = live ? '0' : classicStrength;
    if ($('mode').value === 'base') $('mode').value = 'adjusted';
    clearPreview();
    if (image) void loadImage(image);
    else motion.viewChanged(true);
  };
  $('sharpness').onchange = () => {
    if (motion.viewChanged() || !preview) return;
    preview.selected = CpuVideo2x.sharpen(preview.base, screen.width, screen.height, Number($('sharpness').value));
    render();
  };
  $('mode').onchange = $('cut').oninput = () => {
    motion.viewChanged();
    render();
  };
  $('zoom').onchange = zoom;
  $('save').onclick = () => {
    if (!preview) return;
    const canvas = document.createElement('canvas');
    canvas.width = screen.width;
    canvas.height = screen.height;
    draw(canvas, preview.selected, null, 'adjusted', 0);
    canvas.toBlob(blob => {
      if (!blob) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'cpu-2x.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
  };
  clearPreview();
})();
