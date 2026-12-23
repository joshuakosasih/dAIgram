import { createHash } from 'node:crypto';
import { constants, inflateSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, deleteCanvas, getElements, getFiles, postFiles, syncElements, withCanvas, type CanvasInfo } from './canvas-client.js';
import { anchorElbowArrows, canonicalizeKeys } from './expand-elements.js';
import { extractPngScene, isPng } from './png-scene.js';
import { renderScene, type RenderOptions } from './render/index.js';

type Element = Record<string, any>;

export interface PngEdit {
  /** The file itself, behind any symlink. */
  file: string;
  canvas: CanvasInfo;
  /** Where the file as it was went before the first save. */
  backup?: string;
  saves: number;
  /** Writes the picture if the canvas has changed and, unless `now`, has stopped changing. True when it wrote. */
  save: (now?: boolean) => Promise<boolean>;
  close: () => Promise<void>;
}

// Stamps that change without the drawing changing.
const BOOKKEEPING = new Set(['createdAt', 'updatedAt', 'syncedAt', 'source', 'syncTimestamp', 'version', 'versionNonce', 'updated']);

const digest = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const live = (elements: readonly Element[]): Element[] => elements.filter((e) => e && !e.isDeleted);
const fileIds = (elements: readonly Element[]): string[] => elements.filter((e) => e.type === 'image' && e.fileId).map((e) => e.fileId as string);

function signature(elements: readonly Element[], files: Record<string, unknown>): string {
  const drawn = live(elements)
    .map((e) => canonicalizeKeys(Object.fromEntries(Object.entries(e).filter(([key, value]) => !BOOKKEEPING.has(key) && value !== null))))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return digest(JSON.stringify([drawn, fileIds(elements).filter((id) => id in files).sort()]));
}

// Excalidraw leaves these out of a saved scene: nothing of them can be seen.
const invisible = (e: Element): boolean =>
  (e.type === 'text' && !e.text) || (Array.isArray(e.points) ? e.points.length < 2 : !e.width && !e.height);

// The export options are not in the scene, so they are read back off the picture: its first pixel is bare background.
function backgroundOf(png: Buffer, color: unknown): { background: boolean; dark: boolean } {
  const colorType = png[25];
  const data: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  if (png[24] !== 8 || (colorType !== 2 && colorType !== 6)) return { background: true, dark: false };
  // Past the row's filter byte, the first pixel of an image is stored as it is, whatever the filter.
  const [, r, g, b, a] = inflateSync(Buffer.concat(data), { finishFlush: constants.Z_SYNC_FLUSH });
  if (colorType === 6 && a === 0) return { background: false, dark: false };
  // The dark theme turns a light background dark and a dark one light.
  const hex = typeof color === 'string' ? /^#([0-9a-f]{6})$/i.exec(color)?.[1] : undefined;
  const meant = hex ? [0, 2, 4].reduce((sum, i) => sum + parseInt(hex.slice(i, i + 2), 16), 0) : 765;
  return { background: true, dark: (r! + g! + b! < 384) !== (meant < 384) };
}

// Never a half-written file: the new one is complete beside the old before it takes its name.
function replaceFile(file: string, data: Buffer): void {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  const handle = fs.openSync(temporary, 'wx', fs.statSync(file).mode);
  try {
    fs.writeFileSync(handle, data);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function keepBackup(file: string, original: Buffer): string {
  const dir = path.join(os.homedir(), '.daigram', 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const copy = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${path.basename(file)}`);
  fs.writeFileSync(copy, original, { flag: 'wx', mode: 0o600 });
  return copy;
}

/**
 * Opens the scene inside a PNG on a canvas of its own, to be written back into the same file. The file is not touched until
 * the drawing changes, and not at all when the PNG carries no scene.
 */
export async function openPngEdit(input: string): Promise<PngEdit> {
  const file = fs.realpathSync(path.resolve(input));
  const original = fs.readFileSync(file);
  if (!isPng(original)) throw new Error(`${input} is not a PNG`);
  const scene = JSON.parse(extractPngScene(original)) as { elements?: Element[]; files?: Record<string, any>; appState?: Record<string, any>; daigram?: { canvas?: unknown; frame?: unknown } };
  if (!Array.isArray(scene.elements)) throw new Error('The scene in this PNG has no list of elements');
  fs.accessSync(file, fs.constants.W_OK);

  const elements = anchorElbowArrows(live(scene.elements) as Array<Element & { type: string }>);
  const files = scene.files ?? {};
  const origin = typeof scene.daigram?.canvas === 'string' ? { canvas: scene.daigram.canvas } : undefined;
  const look: RenderOptions = { format: 'png', embedScene: true, ...backgroundOf(original, scene.appState?.viewBackgroundColor) };
  const renderable = (drawn: Element[], drawnFiles: Record<string, any>) => ({ elements: drawn, files: drawnFiles, appState: scene.appState, origin });
  // Rendering it now also proves it can be saved again, before any work is put into it.
  const width = elements.length ? (await renderScene(renderable(elements, files), { ...look, embedScene: false })).width : 0;
  look.scale = width ? Math.min(4, Math.max(1, Math.round(original.readUInt32BE(16) / width))) : 1;

  const canvas = await createCanvas(`edit ${path.basename(file)}`.slice(0, 80));
  const onCanvas = <T>(run: () => Promise<T>): Promise<T> => withCanvas(canvas.id, run);
  const read = (): Promise<[Element[], Record<string, any>]> => onCanvas(async () => {
    const drawn = await getElements() as Element[];
    return [drawn, drawn.some((e) => e.type === 'image') ? await getFiles() : {}];
  });

  let saved: string;
  let missingAtStart: Set<string>;
  try {
    await onCanvas(async () => {
      if (Object.keys(files).length) await postFiles(Object.values(files));
      await syncElements(elements);
    });
    const [drawn, drawnFiles] = await read();
    if (drawn.length !== elements.length || Object.keys(files).some((id) => fileIds(drawn).includes(id) && !(id in drawnFiles))) {
      throw new Error('The canvas server did not take the whole scene; the file was not changed');
    }
    saved = signature(drawn, drawnFiles);
    missingAtStart = new Set(fileIds(drawn).filter((id) => !(id in drawnFiles)));
  } catch (error) {
    await deleteCanvas(canvas.id).catch(() => undefined);
    throw error;
  }

  let onDisk = digest(original);
  let seen = saved;

  const edit: PngEdit = {
    file,
    canvas,
    saves: 0,
    close: async () => { await deleteCanvas(canvas.id); },
    save: async (now = false) => {
      const [drawn, drawnFiles] = await read();
      const current = signature(drawn, drawnFiles);
      const settled = current === seen;
      seen = current;
      if (current === saved || (!settled && !now)) return false;
      // An image is saved after the element that shows it: wait for it.
      if (fileIds(live(drawn)).some((id) => !(id in drawnFiles) && !missingAtStart.has(id))) {
        if (now) throw new Error('An image on the canvas has not reached the server yet');
        return false;
      }
      const shown = live(drawn);
      if (shown.length === 0) throw new Error('The canvas is empty: the file keeps its last picture');

      // A picture of one frame stays one, as long as nothing was drawn outside it.
      const frame = shown.find((e) => e.type === 'frame' && e.name === scene.daigram?.frame);
      const frameId = frame && shown.every((e) => e === frame || e.frameId === frame.id) ? frame.id as string : undefined;
      const picture = await renderScene(renderable(shown, drawnFiles), { ...look, ...(frameId ? { frameId } : {}) });
      const data = Buffer.from(picture.data, 'base64');
      const written = new Set((JSON.parse(extractPngScene(data)) as { elements: Element[] }).elements.map((e) => e.id));
      const lost = shown.filter((e) => !written.has(e.id) && !invisible(e));
      if (lost.length) throw new Error(`The new picture would lose ${lost.length} element(s), so the file was not written`);

      if (digest(fs.readFileSync(file)) !== onDisk) throw new Error(`${file} was changed by something else, so it was not overwritten`);
      edit.backup ??= keepBackup(file, original);
      replaceFile(file, data);
      onDisk = digest(data);
      saved = current;
      edit.saves += 1;
      return true;
    }
  };
  return edit;
}
