import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, deleteCanvas, getElements, getFiles, getHealth, listCanvases, postFiles, syncElements, withCanvas, type CanvasInfo } from './canvas-client.js';
import { EXPRESS_SERVER_URL } from './config.js';
import { anchorElbowArrows, canonicalizeKeys } from './expand-elements.js';
import { extractPngScene, isPng } from './png-scene.js';
import { findLook, type Look } from './png-look.js';
import { DEFAULT_PADDING, MAX_SCALE, renderScene } from './render/index.js';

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
  /** Waits for what an open tab is still about to save. */
  settle: () => Promise<void>;
  /** Removes the canvas, unless a tab is open on it: that may hold work it has not saved yet. True when removed. */
  close: () => Promise<boolean>;
}

export class CanvasGoneError extends Error {}

// The page saves 1.2 s after the last change: quiet for longer than that, and it has nothing more on the way.
const QUIET_MS = 3000;
const SETTLE_LIMIT_MS = 15_000;

// Stamps that change without the drawing changing.
const BOOKKEEPING = new Set(['createdAt', 'updatedAt', 'syncedAt', 'source', 'syncTimestamp', 'version', 'versionNonce', 'updated']);

const digest = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const isFrame = (e: Element): boolean => e.type === 'frame' || e.type === 'magicframe';
const live = (elements: readonly Element[]): Element[] => elements.filter((e) => e && !e.isDeleted);
const fileIds = (elements: readonly Element[]): string[] => elements.filter((e) => e.type === 'image' && e.fileId).map((e) => e.fileId as string);

function signature(elements: readonly Element[], files: Record<string, unknown>): string {
  // In the order they are stacked in: bringing a shape to the front is a change.
  const drawn = live(elements)
    .map((e) => canonicalizeKeys(Object.fromEntries(Object.entries(e).filter(([key, value]) => !BOOKKEEPING.has(key) && value !== null))));
  return digest(JSON.stringify([drawn, fileIds(elements).filter((id) => id in files).sort()]));
}

// Excalidraw leaves these out of a saved scene: nothing of them can be seen.
const invisible = (e: Element): boolean =>
  (e.type === 'text' && !e.text) || (Array.isArray(e.points) ? e.points.length < 2 : !e.width && !e.height);

// What daigram recorded in the picture, when it did.
function recordedLook(value: unknown): Look | undefined {
  const { scale, padding, background, dark, frameId, watermark } = (value ?? {}) as Partial<Look>;
  return typeof scale === 'number' && scale >= 1 && scale <= MAX_SCALE && typeof padding === 'number' && padding >= 0 && typeof background === 'boolean' && typeof dark === 'boolean'
    ? { scale, padding, background, dark, watermark: typeof watermark === 'string' ? watermark : '', ...(typeof frameId === 'string' ? { frameId } : {}) } : undefined;
}

// Never a half-written file: the new one is complete beside the old before it takes its name.
function replaceFile(file: string, data: Buffer): void {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  const mode = fs.statSync(file).mode;
  let handle: number | undefined = fs.openSync(temporary, 'wx', mode);
  try {
    fs.fchmodSync(handle, mode); // open() takes the umask off the mode
    fs.writeFileSync(handle, data);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (handle !== undefined) fs.closeSync(handle);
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
  const scene = JSON.parse(extractPngScene(original)) as { elements?: Element[]; files?: Record<string, any>; appState?: Record<string, any>; daigram?: { canvas?: unknown; frame?: unknown; picture?: unknown } };
  if (!Array.isArray(scene.elements)) throw new Error('The scene in this PNG has no list of elements');
  fs.accessSync(file, fs.constants.W_OK);

  const elements = anchorElbowArrows(live(scene.elements) as Array<Element & { type: string }>);
  const files = scene.files ?? {};
  const origin = typeof scene.daigram?.canvas === 'string' ? { canvas: scene.daigram.canvas } : undefined;
  const renderable = (drawn: Element[], drawnFiles: Record<string, any>) => ({ elements: drawn, files: drawnFiles, appState: scene.appState, origin });

  // Found before anything is created: it also proves the scene can be drawn again.
  const recorded = recordedLook(scene.daigram?.picture);
  // Without a record, a frame's picture is known by the name kept with it (cut to 80 characters), if it had one.
  const frames = elements.filter(isFrame);
  const named = frames.find((e) => typeof e.name === 'string' && e.name.slice(0, 80) === scene.daigram?.frame);
  // Else it may show the whole canvas or any one frame; beyond a few frames, trying each costs too much.
  const guessed = [undefined, ...(frames.length <= 8 ? frames.map((e) => e.id as string) : [])];
  const look: Look = recorded ? recorded
    : elements.length ? await findLook(original, renderable(elements, files), named ? [named.id as string] : guessed)
      : { scale: 1, padding: DEFAULT_PADDING, background: true, dark: false, watermark: '' };

  // The random part comes first, to survive the id's length limit: a later session must never get this canvas's address.
  const canvas = await createCanvas(`edit ${randomBytes(3).toString('hex')} ${path.basename(file)}`.slice(0, 80));
  const onCanvas = <T>(run: () => Promise<T>): Promise<T> => withCanvas(canvas.id, run);
  // A canvas of the same id that is not the one made here (a restarted server, say) holds someone else's drawing.
  const assertOurs = async (): Promise<void> => {
    const found = (await listCanvases()).find((c) => c.id === canvas.id);
    if (!found || found.uid !== canvas.uid) throw new CanvasGoneError('The canvas of this session is gone');
  };
  const read = async (): Promise<[Element[], Record<string, any>]> => {
    try {
      const result = await onCanvas(async (): Promise<[Element[], Record<string, any>]> => {
        const drawn = await getElements() as Element[];
        return [drawn, drawn.some((e) => e.type === 'image') ? await getFiles() : {}];
      });
      await assertOurs(); // after the read, so that what was read is known to be ours
      return result;
    } catch (error) {
      await assertOurs();
      throw error;
    }
  };
  const tabs = async (): Promise<number> => (await getHealth(2000, `${EXPRESS_SERVER_URL}/c/${canvas.id}`)).websocket_clients;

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
    settle: async () => {
      const started = Date.now();
      let last = '';
      for (let since = started; Date.now() - started < SETTLE_LIMIT_MS;) {
        await assertOurs();
        if (!await tabs()) return;
        const current = signature(...await read());
        if (current !== last) { last = current; since = Date.now(); }
        if (Date.now() - since >= QUIET_MS) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },
    close: async () => {
      await assertOurs();
      if (await tabs()) return false;
      await deleteCanvas(canvas.id);
      return true;
    },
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

      // A picture of one frame stays one, as long as that leaves nothing out; else it shows the whole canvas.
      const draw = async (frameId?: string): Promise<{ data: Buffer; lost: number }> => {
        const picture = await renderScene(renderable(shown, drawnFiles), { format: 'png', embedScene: true, ...look, frameId });
        const data = Buffer.from(picture.data, 'base64');
        const written = new Set((JSON.parse(extractPngScene(data)) as { elements: Element[] }).elements.map((e) => e.id));
        return { data, lost: shown.filter((e) => !written.has(e.id) && !invisible(e)).length };
      };
      const frameId = shown.some((e) => e.id === look.frameId && isFrame(e)) ? look.frameId : undefined;
      let { data, lost } = await draw(frameId);
      if (lost && frameId) ({ data, lost } = await draw());
      if (lost) throw new Error(`The new picture would lose ${lost} element(s), so the file was not written`);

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
