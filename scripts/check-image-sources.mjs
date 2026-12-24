#!/usr/bin/env node
// Image data comes from data: URLs only: nothing a scene names may be read from disk or fetched.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deflateSync, gzipSync } from 'node:zlib';
import { freePort } from './lib/free-port.mjs';
import { renderScene } from '../dist/core/render/index.js';
import { embedPngScene } from '../dist/core/png-scene.js';
import { localImagesOnly } from '../dist/core/render/svg-images.js';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const { Resvg } = createRequire(import.meta.url)('@resvg/resvg-js');

function solidPng() {
  const crc = buffer => {
    let c = ~0;
    for (const byte of buffer) { c ^= byte; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0);
  header.writeUInt32BE(4, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.from([0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat([row, row, row, row]))), chunk('IEND', Buffer.alloc(0))]);
}

// A red picture on disk stands for any image the process can read: red in an export means it was read.
const dir = mkdtempSync(join(tmpdir(), 'daigram-sources-'));
const secret = join(dir, 'secret.png');
writeFileSync(secret, solidPng());

function hasRed(base64Png) {
  const png = Buffer.from(base64Png, 'base64');
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const pixels = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image href="data:image/png;base64,${base64Png}" width="${width}" height="${height}"/></svg>`).render().pixels;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 240 && pixels[i + 1] < 15 && pixels[i + 2] < 15) return true;
  }
  return false;
}

const image = { id: 'img', type: 'image', x: 0, y: 0, width: 80, height: 80, fileId: 'f', status: 'saved', scale: [1, 1] };
const file = (dataURL, mimeType = 'image/png') => ({ id: 'f', mimeType, created: 1, dataURL });
const png = dataURL => renderScene({ elements: [image], files: { f: dataURL } }, { format: 'png' });

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4" height="4">${body}</svg>`;
const imageOf = href => svg(`<image href="${href}" width="4" height="4"/>`);
const filterOf = href => svg(`<filter id="x" x="0" y="0" width="1" height="1"><feImage href="${href}"/></filter><rect width="4" height="4" filter="url(#x)"/>`);
const base64 = text => `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
const percent = text => `data:image/svg+xml,${encodeURIComponent(text)}`;

const notData = {
  'a file path': secret,
  'a relative path': `${'../'.repeat(30)}${secret.slice(1)}`,
  'a file: URL': `file://${secret}`,
  'an http URL': 'http://127.0.0.1:1/x.png',
  'a string that only starts like a data URL': 'data:#,x'
};

await check('the renderer draws nothing from a source that is not a data: URL, and says so', async () => {
  for (const [name, dataURL] of Object.entries({ ...notData, 'a list': [secret] })) {
    const drawn = await png(file(dataURL));
    assert.equal(hasRed(drawn.data), false, name);
    assert.ok(drawn.warnings.some(w => /data: URL/.test(w)), `${name}: ${drawn.warnings}`);
    const vector = await renderScene({ elements: [image], files: { f: file(dataURL) } }, { format: 'svg', embedFonts: false });
    assert.equal(vector.data.includes(Array.isArray(dataURL) ? secret : dataURL), false, name);
    const embedded = await renderScene({ elements: [image], files: { f: file(dataURL) } }, { format: 'png', embedScene: true });
    assert.equal(hasRed(embedded.data), false, name);
  }
});

await check('an SVG image cannot pull a file into the picture', async () => {
  const symbol = `<!-- <symbol id="s"><image href="${secret}" width="100%" height="100%"/></symbol> --><use href="#s" width="4" height="4"/>`;
  // A template's children are no child nodes of it, yet they are serialized with it and <use> finds them.
  const template = body => `<template xmlns="http://www.w3.org/1999/xhtml">${body}</template><use href="#t"/>`;
  const hidden = `<g xmlns="http://www.w3.org/2000/svg" id="t"><image href="${secret}" width="4" height="4"/></g>`;
  const cases = {
    'image in a base64 SVG': base64(imageOf(secret)),
    'filter image in a base64 SVG': base64(filterOf(secret)),
    'filter image in a percent-encoded SVG': percent(filterOf(secret)),
    'filter image in a gzipped SVG': `data:image/svg+xml;base64,${gzipSync(filterOf(secret)).toString('base64')}`,
    'filter image in an SVG labelled text/plain': percent(filterOf(secret)).replace('image/svg+xml', 'text/plain'),
    'xlink filter image in a percent-encoded SVG': percent(filterOf(secret).replace('<feImage href', '<feImage xlink:href')),
    'filter image two SVGs deep': percent(imageOf(base64(filterOf(secret)))),
    'filter image in a filter image': base64(filterOf(percent(filterOf(secret)))),
    'a symbol written inside a comment': base64(svg(symbol)),
    'an image kept in an XHTML template': base64(svg(template(hidden))),
    'an image two templates deep': base64(svg(template(template(hidden)))),
    'a template in a percent-encoded SVG': percent(svg(template(hidden)))
  };
  for (const [name, dataURL] of Object.entries(cases)) {
    assert.equal(hasRed((await png(file(dataURL, 'image/svg+xml'))).data), false, name);
  }
});

await check('a drawing of many elements is checked in time that grows with its size', async () => {
  const many = svg('<g transform="translate(1 1)"><path d="M0 0" stroke="red"></path></g>'.repeat(10000));
  const started = performance.now();
  localImagesOnly(many);
  const took = performance.now() - started;
  assert.ok(took < 10000, `${Math.round(took)} ms`);
});

await check('pictures carried as data: URLs are still drawn, also inside SVG images', async () => {
  const red = `data:image/png;base64,${solidPng().toString('base64')}`;
  assert.equal(hasRed((await png(file(red))).data), true, 'png');
  for (const [name, dataURL] of Object.entries({
    shape: base64(svg('<rect width="4" height="4" fill="#ff0000"/>')),
    'png in svg': base64(imageOf(red)),
    'png in a filter': percent(filterOf(red)),
    'svg in svg': base64(imageOf(base64(svg('<rect width="4" height="4" fill="#ff0000"/>'))))
  })) {
    assert.equal(hasRed((await png(file(dataURL, 'image/svg+xml'))).data), true, name);
  }
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// A listener that counts requests: a source naming it must never be fetched.
let fetched = 0;
const remote = createServer((_req, res) => { fetched += 1; res.end(solidPng()); });
await new Promise(r => remote.listen(0, '127.0.0.1', r));
const remoteUrl = `http://127.0.0.1:${remote.address().port}/x.png`;

await check('a remote address is not fetched by the renderer', async () => {
  for (const dataURL of [remoteUrl, base64(imageOf(remoteUrl)), base64(filterOf(remoteUrl))]) await png(file(dataURL));
  assert.equal(fetched, 0);
});

async function serve(env, run) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, DAIGRAM_TUTORIAL: 'off', ...env }, stdio: 'ignore' });
  try {
    const deadline = Date.now() + 20000;
    for (;;) {
      try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
      if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
      await new Promise(r => setTimeout(r, 100));
    }
    await run(base);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => child.exitCode !== null ? r() : child.once('exit', r));
  }
}

const sceneWith = dataURL => ({ type: 'excalidraw', elements: [image], files: { f: file(dataURL) } });
const post = async (url, body, type = 'application/json') => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': type }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const stored = async base => Object.keys((await (await fetch(`${base}/api/files`)).json()).files);
const count = async base => (await (await fetch(`${base}/api/elements`)).json()).elements.length;

for (const [mode, env] of [['in memory', { DAIGRAM_DATA_DIR: '' }], ['durable', { DAIGRAM_DATA_DIR: join(dir, 'data') }]]) {
  await serve(env, async base => {
    await check(`${mode}: /api/files refuses anything but a data: URL, and stores nothing of that request`, async () => {
      for (const [name, dataURL] of Object.entries({ ...notData, 'a list': [secret], 'an object': { href: secret } })) {
        const done = await post(`${base}/api/files`, [file(`data:image/png;base64,${solidPng().toString('base64')}`), { ...file(dataURL), id: 'g' }]);
        assert.equal(done.status, 400, name);
        assert.match(done.body.error, /data: URL/, name);
        assert.equal((await post(`${base}/api/files`, [{ dataURL }])).status, 400, `${name}, without an id`);
      }
      assert.deepEqual(await stored(base), []);
    });

    await check(`${mode}: importing a scene or a picture that names a file is refused whole`, async () => {
      const carrier = (await renderScene({ elements: [image], files: {} }, { format: 'png' })).data;
      const picture = embedPngScene(Buffer.from(carrier, 'base64'), JSON.stringify(sceneWith(secret)));
      for (const [body, type] of [[sceneWith(secret), 'application/json'], [sceneWith(remoteUrl), 'application/json'], [picture, 'image/png']]) {
        for (const query of ['', '?mode=replace']) {
          const done = await post(`${base}/api/import${query}`, body, type);
          assert.equal(done.status, 400);
          assert.match(done.body.error, /data: URL/);
        }
      }
      assert.deepEqual([await count(base), await stored(base)], [0, []]);
      assert.equal(fetched, 0);
    });

    if (mode === 'in memory') {
      await check('the CLI import is refused the same way', async () => {
        const scene = join(dir, 'scene.excalidraw');
        writeFileSync(scene, JSON.stringify(sceneWith(secret)));
        await assert.rejects(
          promisify(execFile)('node', [join(root, 'dist', 'bin.js'), 'import', scene], { env: { ...process.env, EXPRESS_SERVER_URL: base } }),
          error => /data: URL/.test(`${error.stdout}${error.stderr}`));
        assert.deepEqual([await count(base), await stored(base)], [0, []]);
      });
    }
  });
}

remote.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
