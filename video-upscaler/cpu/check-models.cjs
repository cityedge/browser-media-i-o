// Run after package.cjs. Exercise the classic script with and without the optional engine.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function test() {
  const folder = path.resolve(process.argv[2] ?? 'output/video-upscaler/cpu/library');
  const context = vm.createContext({atob, DOMException, WebAssembly:undefined});
  function load(file) {
    vm.runInContext(fs.readFileSync(path.join(folder, file), 'utf8'), context, {filename:file});
  }
  load('cpu-video-2x.js');
  const api = context.CpuVideo2x;
  const size = {width:17, height:11};
  const live = {...size, model:'live-action', workers:0};
  const input = Uint8ClampedArray.from({length:17*11*4}, (_,i) => i%4 === 3 ? 255 : i*23%256);
  await assert.rejects(api.createSession(live), /browser-sr.js/);
  await assert.rejects(api.createSession({...size, model:'other'}), /Unknown/);
  await assert.rejects(api.createSession({...live, sharpness:1}), /sharpness/);
  for (const sharpness of [0, 0.5, 1, 2, 4]) {
    const expected = api.create(size.width, size.height, {sharpness}).scale(input);
    const session = await api.createSession({...size, sharpness});
    assert.deepEqual(await session.upscale(input), expected);
    session.close();
    await assert.rejects(session.upscale(input), /closed/);
  }
  load('browser-sr.js');
  await assert.rejects(api.createSession(live), /WebAssembly SIMD/);
  context.WebAssembly = WebAssembly;
  const reference = await context.BrowserSR.create({...live, simd:'strict'});
  try {
    const expected = await reference.upscale(input);
    const session = await api.createSession(live);
    assert.equal(session.width, 34);
    assert.equal(session.height, 22);
    assert.deepEqual(await session.upscale(input), expected);
    session.close();
    await assert.rejects(session.upscale(input), /closed/);
  } finally {
    reference.close();
  }
  for (const options of [size, live]) {
    const controller = new AbortController();
    const session = await api.createSession({...options, signal:controller.signal});
    controller.abort();
    await assert.rejects(session.upscale(input));
    session.close();
    await assert.rejects(api.createSession({...options, signal:controller.signal}), {name:'AbortError'});
  }
  console.log('Classic and LiveActionSR sessions passed');
}
test().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
