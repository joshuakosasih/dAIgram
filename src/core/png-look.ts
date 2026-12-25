import { constants, inflateSync } from 'node:zlib';
import { DEFAULT_PADDING, MAX_SCALE, maxDimension, renderScene, type RenderableScene, type RenderOptions } from './render/index.js';

/** How a picture was drawn: what has to be asked for again to draw the same one. */
export type Look = Required<Pick<RenderOptions, 'scale' | 'padding' | 'background' | 'dark' | 'watermark'>> & { frameId?: string };

interface Pixels { width: number; height: number; rows: () => Generator<Buffer> }

// Rows of RGBA, one at a time, so that a large picture is not held twice over.
function pixels(png: Buffer): Pixels {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const channels = png[25] === 6 ? 4 : png[25] === 2 ? 3 : 0;
  if (png[24] !== 8 || !channels || png[28] !== 0) throw new Error('This kind of PNG (palette, grey, 16-bit or interlaced) cannot be compared');
  const data: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data), { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error('The picture data in this PNG is incomplete');
  function* rows(): Generator<Buffer> {
    let above = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? row[i - channels]! : 0, b = above[i]!, c = i >= channels ? above[i - channels]! : 0;
        if (filter === 1) row[i] = row[i]! + a;
        else if (filter === 2) row[i] = row[i]! + b;
        else if (filter === 3) row[i] = row[i]! + ((a + b) >> 1);
        else if (filter === 4) {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          row[i] = row[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      }
      above = row;
      if (channels === 4) { yield row; continue; }
      const rgba = Buffer.alloc(width * 4, 255);
      for (let x = 0; x < width; x++) row.copy(rgba, x * 4, x * 3, x * 3 + 3);
      yield rgba;
    }
  }
  return { width, height, rows };
}

// How many pixels are plainly different (antialiasing differs a little between renderers).
function different(one: Pixels, other: Pixels): number {
  let count = 0;
  const theirs = other.rows();
  for (const mine of one.rows()) {
    const row = theirs.next().value as Buffer | undefined;
    if (!row) break;
    for (let i = 0; i + 3 < Math.min(mine.length, row.length); i += 4) {
      const a = mine[i + 3]!, b = row[i + 3]!;
      if (Math.abs(a - b) > 32 || Math.abs(mine[i]! * a - row[i]! * b) > 8160 || Math.abs(mine[i + 1]! * a - row[i + 1]! * b) > 8160 || Math.abs(mine[i + 2]! * a - row[i + 2]! * b) > 8160) count++;
    }
  }
  return count;
}

// The scales and paddings that would give a picture of this size.
function geometries(png: Pixels, width: number, height: number, framed: boolean): Array<{ scale: number; padding: number }> {
  const near = (a: number, b: number, scale: number): boolean => Math.abs(a - b) <= 2 * scale;
  // A picture at the size limit was shrunk to it: any scale that is too large shrinks the same way.
  if (Math.max(png.width, png.height) >= maxDimension() - 2) { // never over it: findLook refuses those
    const pad = framed ? 0 : 2 * DEFAULT_PADDING;
    const shrunk = png.width / (width + pad);
    return near(png.height, (height + pad) * shrunk, Math.max(1, shrunk)) ? [{ scale: shrunk > 1 ? MAX_SCALE : 1, padding: DEFAULT_PADDING }] : [];
  }
  if (framed) {
    const scale = Math.round((png.width / width) * 100) / 100;
    return scale >= 1 && scale <= MAX_SCALE && near(png.height, height * scale, scale) ? [{ scale, padding: DEFAULT_PADDING }] : [];
  }
  return [1, 1.5, 2, 2.5, 3, 4]
    .map((scale) => ({ scale, padding: Math.round((png.width / scale - width) / 2) }))
    .filter(({ scale, padding }) => padding >= 0 && near(png.width, (width + 2 * padding) * scale, scale) && near(png.height, (height + 2 * padding) * scale, scale))
    .sort((a, b) => Math.abs(a.padding - DEFAULT_PADDING) - Math.abs(b.padding - DEFAULT_PADDING))
    .slice(0, 2);
}

/**
 * The export options are not part of an Excalidraw scene, so for a picture that does not record them they are found by
 * drawing the scene each likely way and keeping the one that matches. Throws when none does, or when two do.
 */
export async function findLook(original: Buffer, scene: RenderableScene, frameIds: Array<string | undefined>): Promise<Look> {
  const side = Math.max(original.readUInt32BE(16), original.readUInt32BE(20));
  if (side > maxDimension()) {
    throw new Error(`This picture is ${side}px on its longer side, over the ${maxDimension()}px daigram draws: saving would shrink it. Set DAIGRAM_RENDER_MAX_DIM=${side} to edit it`);
  }
  const png = pixels(original);
  const candidates: Look[] = [];
  for (const frameId of frameIds) {
    const size = await renderScene(scene, { format: 'svg', embedFonts: false, padding: 0, frameId, watermark: '' });
    for (const geometry of geometries(png, size.width, size.height, frameId !== undefined)) {
      for (const background of [true, false]) {
        for (const dark of [false, true]) candidates.push({ ...geometry, background, dark, frameId, watermark: '' });
      }
    }
  }

  const tried: Array<{ look: Look; data: Buffer; wrong: number }> = [];
  for (const look of candidates) {
    const data = Buffer.from((await renderScene(scene, { format: 'png', ...look })).data, 'base64');
    if (tried.some((t) => t.data.equals(data))) continue;
    const drawn = pixels(data);
    if (Math.abs(drawn.width - png.width) > 8 || Math.abs(drawn.height - png.height) > 8) continue;
    tried.push({ look, data, wrong: different(png, drawn) });
  }
  tried.sort((a, b) => a.wrong - b.wrong);
  const [best, next] = tried;
  if (!best || best.wrong > png.width * png.height * 0.08 || (next && next.wrong < best.wrong * 1.5 + 20)) {
    throw new Error('Cannot tell how this picture was drawn (its background, theme, scale or crop), so it was not opened: saving it could change them. ' +
      'Export it again with daigram (`screenshot --embed-scene`, or Export & share), which records them');
  }
  return best.look;
}
