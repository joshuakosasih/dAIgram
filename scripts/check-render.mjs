#!/usr/bin/env node
// Headless renderer checks — pure Node, no browser, no canvas server.
// Run after `npm run build:server`: node scripts/check-render.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { mixedScene, pixelFile } from '../tests/browser/fixtures.mjs';
import { renderScene, RenderError } from '../dist/core/render/index.js';
import { expandElementsForExport } from '../dist/core/expand-elements.js';
import { prepareScene } from '../dist/core/render/excalidraw-node/index.js';
import { embedPngScene, extractPngScene } from '../dist/core/png-scene.js';
import { generateKeyBetween } from 'fractional-indexing';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.message}\n`); }
}

function pngDimensions(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const serverElements = [
  ...mixedScene(),
  { id: 'virgil', type: 'text', x: 600, y: 320, text: 'Virgil here', fontSize: 20, fontFamily: 1 }
];
const scene = {
  elements: serverElements,
  files: { [pixelFile.id]: pixelFile }
};
const outDir = path.join(os.tmpdir(), 'excalidraw-check-render');
fs.mkdirSync(outDir, { recursive: true });

await check('svg: renders every element type in the fixture', async () => {
  const result = await renderScene(scene, { format: 'svg' });
  assert.ok(result.data.startsWith('<svg'), 'starts with <svg');
  assert.ok(!/<svg[^>]*xmlns="[^"]*"[^>]*xmlns=/.test(result.data), 'no duplicate xmlns attribute');
  for (const label of ['Bound label', 'Agent label', 'Hello inside frame', 'repro-frame', 'Virgil here']) {
    assert.ok(result.data.includes(label), `contains ${label}`);
  }
  assert.ok(result.data.includes('<image'), 'image element');
  assert.ok(result.data.includes('clip-path'), 'frame clip');
  assert.ok(result.data.includes('@font-face'), 'fonts embedded');
  assert.ok(result.data.includes('font-family: "Excalifont"'), 'Excalifont face');
  assert.ok(result.data.includes('font-family: "Virgil"'), 'Virgil face');
  assert.ok(result.width > 0 && result.height > 0, 'dimensions reported');
  fs.writeFileSync(path.join(outDir, 'scene.svg'), result.data);
});

await check('svg: deterministic for an unchanged scene', async () => {
  const a = await renderScene(scene, { format: 'svg' });
  const b = await renderScene(scene, { format: 'svg' });
  assert.equal(a.data, b.data);
});

await check('svg: embedFonts=false leaves the style block empty', async () => {
  const result = await renderScene(scene, { format: 'svg', embedFonts: false });
  assert.ok(!result.data.includes('@font-face'));
});

let base;
await check('png: valid file with the SVG dimensions', async () => {
  base = await renderScene(scene, { format: 'png' });
  const buffer = Buffer.from(base.data, 'base64');
  const dims = pngDimensions(buffer);
  const svg = await renderScene(scene, { format: 'svg' });
  assert.equal(dims.width, Math.round(svg.width));
  assert.equal(dims.height, Math.round(svg.height));
  assert.equal(base.width, dims.width);
  fs.writeFileSync(path.join(outDir, 'scene.png'), buffer);
});

await check('png: deterministic', async () => {
  const again = await renderScene(scene, { format: 'png' });
  assert.equal(again.data, base.data);
});

await check('png: embedded scene preserves editable labels, bindings and image files', async () => {
  const input = { ...scene, files: { ...scene.files, unused: { ...pixelFile, id: 'unused' } } };
  const result = await renderScene(input, { format: 'png', embedScene: true });
  const bytes = Buffer.from(result.data, 'base64');
  const saved = JSON.parse(extractPngScene(bytes));
  assert.equal(saved.type, 'excalidraw');
  assert.equal(saved.elements.find(el => el.id === 'label').containerId, 'shape');
  assert.equal(saved.elements.find(el => el.id === 'arrow').startBinding.elementId, 'shape');
  assert.equal(saved.elements.find(el => el.id === 'shorthand-label').text, 'Agent label');
  assert.deepEqual(saved.files, scene.files, 'only referenced image files included');
  const restored = await renderScene(saved, { format: 'png' });
  assert.equal(restored.data, base.data, 'saved scene recreates the same image');
  const again = await renderScene(input, { format: 'png', embedScene: true });
  assert.equal(again.data, result.data, 'unchanged scene produces identical committed bytes');
  assert.throws(() => extractPngScene(Buffer.from(base.data, 'base64')), /no embedded Excalidraw scene/i);
});

await check('png: selection metadata excludes unrelated elements and files', async () => {
  const result = await renderScene(scene, { format: 'png', embedScene: true, elementIds: ['shape'] });
  const saved = JSON.parse(extractPngScene(Buffer.from(result.data, 'base64')));
  assert.deepEqual(saved.elements.map(el => el.id).sort(), ['label', 'shape']);
  assert.deepEqual(saved.files, {});
});

await check('png: selected frame children reopen without their omitted frame', async () => {
  const result = await renderScene(scene, { format: 'png', embedScene: true, elementIds: ['text-repro-1'] });
  const saved = JSON.parse(extractPngScene(Buffer.from(result.data, 'base64')));
  assert.deepEqual(saved.elements.map(el => el.id), ['text-repro-1']);
  assert.equal(saved.elements[0].frameId, null);
  const reopened = await renderScene(saved, { format: 'svg' });
  assert.ok(reopened.data.includes('Hello inside frame'));
});

await check('png: elbow arrows retain endpoint editing state and fixed segments', async () => {
  const elbow = {
    id: 'native-elbow', type: 'arrow', x: 100, y: 100, width: 100, height: 60,
    elbowed: true, points: [[0, 0], [30, 0], [30, 30], [70, 30], [70, 60], [100, 60]],
    fixedSegments: [{ start: [30, 30], end: [70, 30], index: 3 }],
    startIsSpecial: true, endIsSpecial: true, startBinding: null, endBinding: null, endArrowhead: 'arrow'
  };
  const result = await renderScene({ elements: [elbow], files: {} }, { format: 'png', embedScene: true });
  const saved = JSON.parse(extractPngScene(Buffer.from(result.data, 'base64')));
  for (const element of [saved.elements[0], (await prepareScene(saved.elements))[0]]) {
    assert.equal(element.startIsSpecial, true);
    assert.equal(element.endIsSpecial, true);
    assert.deepEqual(element.fixedSegments, elbow.fixedSegments);
    assert.deepEqual(element.points, elbow.points);
    assert.deepEqual([element.x, element.y, element.width, element.height], [100, 100, 100, 60]);
  }
});

await check('png: frame metadata includes the frame and visible contents only', async () => {
  const result = await renderScene(scene, { format: 'png', embedScene: true, frameId: 'frame-repro-1' });
  const saved = JSON.parse(extractPngScene(Buffer.from(result.data, 'base64')));
  assert.deepEqual(saved.elements.map(el => el.id).sort(), ['frame-repro-1', 'text-repro-1', 'text-repro-2']);
  assert.deepEqual(saved.files, {});
});

await check('png: metadata replacement preserves Unicode and rejects damaged PNGs', async () => {
  const original = Buffer.from(base.data, 'base64');
  const oldScene = JSON.stringify({ type: 'excalidraw', elements: [], appState: {} });
  const newScene = JSON.stringify({ type: 'excalidraw', elements: [{ type: 'text', text: '流程 café → done' }] });
  const bytes = embedPngScene(embedPngScene(original, oldScene), newScene);
  assert.equal(extractPngScene(bytes), newScene);
  assert.throws(() => extractPngScene(bytes.subarray(0, bytes.length - 5)), /PNG/i);
  const damaged = Buffer.from(bytes);
  damaged[29] ^= 1; // Corrupt the IHDR checksum.
  assert.throws(() => extractPngScene(damaged), /PNG|checksum|CRC/i);
});

await check('png: scale 2 doubles the dimensions', async () => {
  const result = await renderScene(scene, { format: 'png', scale: 2 });
  const dims = pngDimensions(Buffer.from(result.data, 'base64'));
  // Scene sizes can end in .5px, so allow one pixel of rounding.
  assert.ok(Math.abs(dims.width - base.width * 2) <= 1, `width ${dims.width} vs ${base.width * 2}`);
  assert.ok(Math.abs(dims.height - base.height * 2) <= 1, `height ${dims.height} vs ${base.height * 2}`);
});

// Solid red 8x8 PNG, built here so the check needs no fixture file.
function solidPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(8).fill([255, 0, 0]).flat()])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

await check('png: image elements are drawn (symbol/use inlined for resvg)', async () => {
  const image = { id: 'pic', type: 'image', x: 0, y: 0, width: 60, height: 60, fileId: 'red', status: 'saved', scale: [1, 1] };
  const red = { id: 'red', mimeType: 'image/png', created: 1, dataURL: `data:image/png;base64,${solidPng().toString('base64')}` };
  const withFile = await renderScene({ elements: [image], files: { red } }, { format: 'png' });
  const withoutFile = await renderScene({ elements: [image], files: {} }, { format: 'png' });
  assert.notEqual(withFile.data, withoutFile.data, 'image pixels missing from the PNG');
});

await check('png: dark mode and transparent background change the output', async () => {
  const dark = await renderScene(scene, { format: 'png', dark: true });
  const transparent = await renderScene(scene, { format: 'png', background: false });
  assert.notEqual(dark.data, base.data);
  assert.notEqual(transparent.data, base.data);
  fs.writeFileSync(path.join(outDir, 'scene-dark.png'), Buffer.from(dark.data, 'base64'));
});

await check('png: scale is clamped to the max dimension with a warning', async () => {
  process.env.DAIGRAM_RENDER_MAX_DIM = '600';
  try {
    const result = await renderScene(scene, { format: 'png', scale: 4 });
    const dims = pngDimensions(Buffer.from(result.data, 'base64'));
    assert.ok(Math.max(dims.width, dims.height) <= 600, `max dim ${Math.max(dims.width, dims.height)}`);
    assert.ok(result.warnings.some(w => w.includes('scale reduced')));
  } finally {
    delete process.env.DAIGRAM_RENDER_MAX_DIM;
  }
});

const corner = (id, x, y, extra = {}) => ({ id, type: 'rectangle', x, y, width: 100, height: 60, ...extra });

await check('png: the max dimension holds however far the scene spreads', async () => {
  for (const far of [1e7, 1e10]) {
    const result = await renderScene({ elements: [corner('a', 0, 0), corner('b', far, far)], files: {} }, { format: 'png', scale: 2 });
    const dims = pngDimensions(Buffer.from(result.data, 'base64'));
    assert.ok(Math.max(dims.width, dims.height) <= 8192 && dims.width > 8000, `${dims.width}x${dims.height}`);
  }
});

await check('png: a scene that no scale can draw is refused', async () => {
  for (const b of [corner('b', 1e7, 0), corner('b', 1e300, 1e300)]) {
    await assert.rejects(renderScene({ elements: [corner('a', 0, 0), b], files: {} }, { format: 'png' }), RenderError);
  }
});

await check('hatched fills too large to draw are refused', async () => {
  const huge = corner('a', 0, 0, { width: 1e7, height: 1e7, backgroundColor: '#ffc9c9', fillStyle: 'hachure' });
  await assert.rejects(renderScene({ elements: [huge], files: {} }, { format: 'svg' }), RenderError);
  await renderScene({ elements: [{ ...huge, fillStyle: 'solid' }], files: {} }, { format: 'svg' });
});

await check('many hatched shapes of an ordinary size still render', async () => {
  const boxes = Array.from({ length: 4000 }, (_, i) => corner(`h${i}`, (i % 60) * 250, Math.floor(i / 60) * 120, { width: 200, height: 80, backgroundColor: '#ffc9c9', fillStyle: 'hachure' }));
  await renderScene({ elements: boxes, files: {} }, { format: 'svg' });
});

await check('hatching is measured by its strokes: a thin or very thick pen, points larger than the declared size', async () => {
  const fill = { backgroundColor: '#ffc9c9', fillStyle: 'hachure' };
  const points = [[0, 0], [3e6, 0], [3e6, 3e6], [0, 3e6], [0, 0]];
  for (const shape of [
    corner('thin', 0, 0, { ...fill, width: 200000, height: 200000, strokeWidth: 0.01 }),
    corner('pen', 0, 0, { ...fill, type: 'freedraw', width: 1, height: 1, points }),
    corner('thick', 0, 0, { ...fill, width: 1e9, height: 1e9, strokeWidth: 1e5, roughness: 0 })
  ]) {
    await assert.rejects(renderScene({ elements: [shape], files: {} }, { format: 'svg' }), RenderError, shape.id);
  }
});

await check('a fill style the editor does not offer is drawn as hachure, and counted', async () => {
  for (const fillStyle of ['dashed', 'zigzag-line', 'dots']) {
    const box = (size, strokeWidth) => ({ elements: [corner('a', 0, 0, { width: size, height: size, strokeWidth, backgroundColor: '#ffc9c9', fillStyle })], files: {} });
    assert.equal((await prepareScene(box(60, 2).elements))[0].fillStyle, 'hachure', fillStyle);
    await renderScene(box(60, 0.00001), { format: 'svg' });
    await renderScene(box(5600, 2), { format: 'svg' });
    await assert.rejects(renderScene(box(3e6, 2), { format: 'svg' }), RenderError, fillStyle);
  }
});

await check('a frame export counts only the hatching on the frame', async () => {
  const fill = { backgroundColor: '#ffc9c9', fillStyle: 'hachure' };
  const elements = [{ id: 'f', type: 'frame', x: 0, y: 0, width: 300, height: 200 }, corner('in', 20, 20, { ...fill, frameId: 'f' }), corner('out', 5000, 5000, { ...fill, width: 3e6, height: 3e6 })];
  await renderScene({ elements, files: {} }, { format: 'png', frameId: 'f' });
});

await check('what Excalidraw discards on opening a scene does not fail a render', async () => {
  const unseen = [
    { id: 'arrow', type: 'arrow', x: 5, y: 5, points: [[0, 0]], label: { text: 'dot' } },
    { id: 'line', type: 'line', x: 5, y: 5, points: [] },
    { id: 'stroke', type: 'freedraw', x: 5, y: 5, points: [[0, 0]] },
    { id: 'frame', type: 'frame', x: 5, y: 5, width: 0, height: 0 },
    { id: 'empty', type: 'text', x: 5, y: 5, width: 0, height: 0, text: '' }
  ];
  const result = await renderScene({ elements: [corner('a', 0, 0, { frameId: 'frame' }), ...unseen], files: {} }, { format: 'png' });
  assert.equal(result.width, 120);
});

await check('elementIds: renders only the subset plus bound text', async () => {
  const result = await renderScene(scene, { format: 'svg', elementIds: ['shape'] });
  assert.ok(result.data.includes('Bound label'));
  assert.ok(!result.data.includes('Agent label'));
  assert.ok(!result.data.includes('<image'));
});

await check('frameId: clips to the frame and drops outside elements', async () => {
  const result = await renderScene(scene, { format: 'svg', frameId: 'frame-repro-1' });
  assert.ok(result.data.includes('Hello inside frame'));
  assert.ok(!result.data.includes('Bound label'));
});

await check('non-Latin text switches to system fonts with a warning', async () => {
  const cjk = {
    elements: [{ id: 'cjk', type: 'text', x: 0, y: 0, text: '中文標籤', fontSize: 20 }],
    files: {}
  };
  const result = await renderScene(cjk, { format: 'png' });
  assert.ok(result.warnings.some(w => w.includes('system fonts')));
});

await check('validation: bad scale, format, exclusive selectors, unknown ids', async () => {
  await assert.rejects(renderScene(scene, { format: 'png', scale: 9 }), RenderError);
  await assert.rejects(renderScene(scene, { format: 'gif' }), RenderError);
  await assert.rejects(renderScene(scene, { format: 'svg', elementIds: ['shape'], frameId: 'frame-repro-1' }), RenderError);
  await assert.rejects(renderScene(scene, { format: 'svg', elementIds: ['nope'] }), e => e instanceof RenderError && e.status === 404);
  await assert.rejects(renderScene(scene, { format: 'svg', frameId: 'shape' }), RenderError);
});

// More than 62 elements, so order keys must grow past one base-62 digit;
// the labels add bound text elements appended after every shape.
const exportSource = [
  ...Array.from({ length: 70 }, (_, i) => ({
    id: `box-${i}`, type: 'rectangle', x: (i % 10) * 200, y: Math.floor(i / 10) * 120,
    width: 160, height: 60, text: `Box ${i}`
  })),
  { id: 'note', type: 'text', x: 0, y: 900, text: 'free text\nsecond line', fontSize: 20 }
];

await check('export: order keys are valid and ascending in array order', async () => {
  const elements = expandElementsForExport(exportSource, { deterministic: true });
  const keys = elements.map(e => e.index);
  for (const key of keys) generateKeyBetween(key, null);  // throws "invalid order key"
  assert.deepEqual(keys, [...keys].sort(), 'keys sort as strings in array order');
  assert.equal(new Set(keys).size, keys.length, 'keys are unique');
});

await check('export: free text is left/top aligned, shape labels stay centred', async () => {
  const elements = expandElementsForExport(exportSource, { deterministic: true });
  const note = elements.find(e => e.id === 'note');
  assert.equal(note.textAlign, 'left');
  assert.equal(note.verticalAlign, 'top');
  const label = elements.find(e => e.id === 'box-0-label');
  assert.equal(label.textAlign, 'center');
});

await check('export: a re-exported scene renders from its file', async () => {
  const elements = expandElementsForExport(exportSource, { deterministic: true });
  const result = await renderScene({ elements, files: {} }, { format: 'svg' });
  assert.ok(result.data.includes('Box 69'));
});

// The canvas tab runs every server scene through prepareServerScene and syncs
// the result back, so repeated passes must not move anything (#116).
await check('scene prep: repeated passes keep text and arrow geometry', async () => {
  const source = [
    { id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, label: { text: 'A' } },
    { id: 'b', type: 'rectangle', x: 300, y: 0, width: 100, height: 50 },
    { id: 'centre', type: 'text', x: 910, y: 100, text: 'Hello', textAlign: 'center', fontSize: 20 },
    { id: 'right', type: 'text', x: 910, y: 300, text: 'Mid', textAlign: 'right', verticalAlign: 'middle', fontSize: 20 },
    { id: 'up', type: 'arrow', x: 300, y: 300, width: 0, height: 40, points: [[0, 0], [0, -40]] },
    { id: 'link', type: 'arrow', x: 100, y: 25, width: 200, height: 0, points: [[0, 0], [200, 0]],
      start: { id: 'a' }, end: { id: 'b' }, label: { text: 'calls' } }
  ];
  const geometry = els => Object.fromEntries(els.map(e =>
    [e.containerId ? `label:${e.containerId}` : e.id, [e.x, e.y, e.width, e.height, JSON.stringify(e.points ?? null)]]));
  let elements = await prepareScene(source);
  const first = geometry(elements);
  for (const id of ['centre', 'right', 'up', 'link']) {
    const src = source.find(e => e.id === id);
    assert.deepEqual(first[id].slice(0, 2), [src.x, src.y], `${id} keeps the caller's x/y`);
  }
  assert.equal(first.up[3], 40, 'vertical arrow keeps its length');
  for (let i = 0; i < 3; i++) elements = await prepareScene(elements);
  assert.deepEqual(geometry(elements), first);
});

// A server update merged onto the tab's element carries the label shorthand
// and the bound text from the last conversion. Converting it again must
// replace that label, not add another one beside it.
await check('scene prep: merged label updates keep one bound label', async () => {
  const box = (x, text) => ({ id: 'box', type: 'rectangle', x, y: 0, width: 160, height: 70, label: { text } });
  let elements = await prepareScene([
    box(0, 'Hello'),
    { id: 'other', type: 'rectangle', x: 400, y: 0, width: 100, height: 70 },
    { id: 'edge', type: 'arrow', x: 160, y: 35, width: 240, height: 0, points: [[0, 0], [240, 0]],
      start: { id: 'box' }, end: { id: 'other' } }
  ]);
  for (const incoming of [box(10, 'Hello'), box(20, 'Hello'), box(30, 'Renamed')]) {
    // The tab's incremental merge (App.tsx): { ...local, ...incoming }
    elements = await prepareScene(elements.map(e => e.id === incoming.id ? { ...e, ...incoming } : e));
  }
  const labels = elements.filter(e => e.type === 'text');
  assert.deepEqual(labels.map(e => [e.id, e.containerId, e.text]), [['box-label', 'box', 'Renamed']]);
  const bindings = elements.find(e => e.id === 'box').boundElements.map(b => `${b.type}:${b.id}`).sort();
  assert.deepEqual(bindings, ['arrow:edge', 'text:box-label']);
});

await check('watermark: none unless asked for or configured; a strip under the picture, in SVG and PNG', async () => {
  delete process.env.DAIGRAM_WATERMARK;
  const box = { elements: [{ id: 'b', type: 'rectangle', x: 0, y: 0, width: 300, height: 100 }], files: {} };
  const plain = await renderScene(box, { format: 'svg' });
  assert.ok(!plain.data.includes('text-anchor="end"'));
  const marked = await renderScene(box, { format: 'svg', watermark: '  Draft <1> &\n two\u0000 ' });
  assert.ok(marked.data.includes('>Draft &lt;1&gt; &amp; two</text>'), 'one escaped line');
  assert.ok(marked.data.includes('font-family: "Liberation Sans"'), 'its font is embedded');
  assert.equal(marked.width, plain.width);
  assert.equal(marked.height, plain.height + 24);
  const png = async (options) => pngDimensions(Buffer.from((await renderScene(box, { format: 'png', scale: 2, ...options })).data, 'base64'));
  const before = await png({});
  assert.deepEqual(await png({ watermark: 'Draft' }), { width: before.width, height: before.height + 48 });
  assert.ok((await png({ watermark: 'W'.repeat(60) })).width > before.width, 'a narrow picture is widened, not cut');
  process.env.DAIGRAM_WATERMARK = 'From the host';
  try {
    assert.ok((await renderScene(box, { format: 'svg' })).data.includes('>From the host</text>'));
    assert.equal((await renderScene(box, { format: 'svg', watermark: '' })).data, plain.data);
    const embedded = Buffer.from((await renderScene(box, { format: 'png', embedScene: true })).data, 'base64');
    assert.equal(JSON.parse(extractPngScene(embedded)).daigram.picture.watermark, 'From the host');
  } finally {
    delete process.env.DAIGRAM_WATERMARK;
  }
  fs.writeFileSync(path.join(outDir, 'watermark.svg'), marked.data);
});

await check('watermark: a family that is not registered keeps the default font', async () => {
  const odd = { elements: [{ id: 't', type: 'text', x: 0, y: 0, text: 'Odd family', fontSize: 20, fontFamily: 4 }], files: {} };
  const { data } = await renderScene(odd, { format: 'svg', watermark: 'Draft' });
  for (const face of ['Excalifont', 'Liberation Sans']) assert.ok(data.includes(`font-family: "${face}"`), face);
});

await check('watermark: a see-through background is painted once, over the strip and the added width too', async () => {
  const box = { elements: [{ id: 'b', type: 'rectangle', x: 0, y: 0, width: 40.5, height: 30.5 }], files: {} };
  const { data } = await renderScene(box, { format: 'svg', embedFonts: false, viewBackgroundColor: '#ff000080', watermark: 'A line wider than the picture' });
  const [, width, height] = data.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  assert.deepEqual(data.match(/<rect[^>]*#ff000080[^>]*>/g), [`<rect x="0" y="0" width="${width}" height="${height}" fill="#ff000080"/>`]);
});

await check('render time: warm render under 500 ms', async () => {
  const t0 = performance.now();
  await renderScene(scene, { format: 'png' });
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
});

process.stdout.write(`\noutputs: ${outDir}\n`);
if (failures.length > 0) {
  process.stdout.write(`\n${failures.length} check(s) failed\n`);
  process.exit(1);
}
process.stdout.write('\nAll headless renderer checks passed\n');
