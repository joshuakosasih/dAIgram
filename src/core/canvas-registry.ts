import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import logger from '../utils/logger.js';
import { createCanvas } from './canvas.js';
import { MAIN_CANVAS_ID, isCanvasId } from './canvas-id.js';
import type { Canvas } from './canvas.js';
import { STATE_FILE_NAME, commitCanvasMutation, forgetDurableBlobs, loadDurableState } from './canvas-persistence.js';
import type { DurableStateStatus } from './canvas-persistence.js';

const MAX_NAME_CHARS = 80;
const META_FILE = 'canvas.json';
const CANVASES_DIR = 'canvases';
const TRASH_DIR = '.trash';

export class CanvasError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface CanvasSummary {
  id: string;
  uid: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  folder?: string;
}

interface CanvasMeta {
  name: string;
  createdAt: string;
  uid?: string;
  folder?: string;
}

const slugify = (name: string): string =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

// The main canvas keeps the data directory itself, so a deployment that predates
// multiple canvases keeps its saved scene where it is. The others live in canvases/<id>.
export class CanvasRegistry {
  private readonly canvases = new Map<string, Canvas>();

  constructor(private readonly root: string | null) {}

  // A data directory with no saved scene and no other canvas has never been used. Without one, nothing is kept, so every start is the first.
  isFresh(): boolean {
    return !this.root || (!existsSync(join(this.root, CANVASES_DIR)) && !existsSync(join(this.root, STATE_FILE_NAME)));
  }

  // Call once the data directory lock is held.
  openMain(): DurableStateStatus {
    return this.load(MAIN_CANVAS_ID, this.root).status;
  }

  main(): Canvas {
    return this.canvases.get(MAIN_CANVAS_ID)!;
  }

  get(id: string): Canvas | undefined {
    const loaded = this.canvases.get(id);
    if (loaded || !isCanvasId(id) || !this.root) return loaded;
    const dir = this.directoryOf(id);
    return existsSync(dir) ? this.load(id, dir).canvas : undefined;
  }

  list(): CanvasSummary[] {
    const ids = new Set<string>([MAIN_CANVAS_ID, ...this.canvases.keys()]);
    if (this.root && existsSync(join(this.root, CANVASES_DIR))) {
      for (const entry of readdirSync(join(this.root, CANVASES_DIR), { withFileTypes: true })) {
        if (entry.isDirectory() && isCanvasId(entry.name)) ids.add(entry.name);
      }
    }
    return [...ids].map(id => this.summary(id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  create(name: unknown): Canvas {
    const clean = this.cleanName(name);
    const base = slugify(clean) || 'canvas';
    let id = base;
    for (let n = 2; this.exists(id); n++) id = `${base.slice(0, 40 - String(n).length - 1)}-${n}`;
    return this.make(id, clean);
  }

  // Renames, moves between folders (an empty folder takes it out), or both.
  update(id: string, changes: { name?: unknown; folder?: unknown }): Canvas {
    const canvas = this.require(id);
    const { name, folder } = changes;
    const newName = name === undefined && folder !== undefined ? canvas.name : this.cleanName(name);
    const newFolder = folder === undefined ? canvas.folder : this.cleanFolder(folder);
    canvas.name = newName;
    canvas.folder = newFolder;
    this.writeMeta(canvas);
    return canvas;
  }

  duplicate(id: string, name: unknown): Canvas {
    const source = this.require(id);
    const copy = this.create(name ?? `${source.name} copy`);
    try {
      if (source.folder) {
        copy.folder = source.folder;
        this.writeMeta(copy);
      }
      commitCanvasMutation(copy, () => {
        source.elements.forEach((element, key) => copy.elements.set(key, structuredClone(element)));
        source.files.forEach((file, key) => copy.files.set(key, { ...file }));
        source.comments.forEach((comment, key) => copy.comments.set(key, structuredClone(comment)));
      });
    } catch (error) {
      this.discard(copy);
      throw error;
    }
    return copy;
  }

  // A removed canvas is moved aside, not deleted, so it can still be put back by hand.
  remove(id: string): Canvas {
    if (id === MAIN_CANVAS_ID) throw new CanvasError(400, 'The main canvas cannot be deleted');
    const canvas = this.require(id);
    this.discard(canvas);
    return canvas;
  }

  private discard(canvas: Canvas): void {
    this.canvases.delete(canvas.id);
    if (!canvas.dir || !this.root) return;
    forgetDurableBlobs(canvas.dir);
    const trash = join(this.root, CANVASES_DIR, TRASH_DIR);
    mkdirSync(trash, { recursive: true, mode: 0o700 });
    renameSync(canvas.dir, join(trash, `${canvas.id}-${Date.now()}-${randomUUID().slice(0, 8)}`));
  }

  private require(id: string): Canvas {
    const canvas = this.get(id);
    if (!canvas) throw new CanvasError(404, `Canvas "${id}" not found`);
    return canvas;
  }

  private exists(id: string): boolean {
    return id === MAIN_CANVAS_ID || this.canvases.has(id) || Boolean(this.root && existsSync(this.directoryOf(id)));
  }

  private directoryOf(id: string): string {
    return id === MAIN_CANVAS_ID ? this.root! : join(this.root!, CANVASES_DIR, id);
  }

  private cleanName(name: unknown): string {
    if (typeof name !== 'string' || !name.trim()) throw new CanvasError(400, 'name is required');
    if (name.trim().length > MAX_NAME_CHARS) throw new CanvasError(400, `name is limited to ${MAX_NAME_CHARS} characters`);
    return name.trim();
  }

  private cleanFolder(folder: unknown): string | undefined {
    if (typeof folder !== 'string') throw new CanvasError(400, 'folder is a name, or empty for no folder');
    if (folder.trim().length > MAX_NAME_CHARS) throw new CanvasError(400, `folder is limited to ${MAX_NAME_CHARS} characters`);
    return folder.trim() || undefined;
  }

  private make(id: string, name: string): Canvas {
    const dir = this.root ? this.directoryOf(id) : null;
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { canvas } = this.load(id, dir, name);
    this.writeMeta(canvas);
    return canvas;
  }

  private load(id: string, dir: string | null, name?: string): { canvas: Canvas; status: DurableStateStatus } {
    const meta = this.readMeta(dir);
    const canvas = createCanvas(id, name ?? meta?.name ?? (id === MAIN_CANVAS_ID ? 'Main' : id), dir, meta?.createdAt, meta?.uid);
    if (typeof meta?.folder === 'string') canvas.folder = meta.folder;
    // A canvas from before ids existed gets one now. A canvas.json that cannot be read is left alone: it is not ours to overwrite.
    if (dir && !meta?.uid && (meta || !existsSync(join(dir, META_FILE)))) this.keepMeta(canvas);
    const status = loadDurableState(canvas);
    this.canvases.set(id, canvas);
    return { canvas, status };
  }

  private summary(id: string): CanvasSummary {
    let loaded = this.canvases.get(id);
    const dir = loaded ? loaded.dir : this.root ? this.directoryOf(id) : null;
    let meta = loaded ? null : this.readMeta(dir);
    // Loading gives a canvas its id and keeps it for the life of the process even where it cannot be saved.
    if (!loaded && !meta?.uid) { loaded = this.get(id); meta = null; }
    const statePath = dir ? join(dir, STATE_FILE_NAME) : null;
    const modified = statePath && existsSync(statePath) ? statSync(statePath).mtime.toISOString() : null;
    const createdAt = loaded?.createdAt ?? meta?.createdAt ?? modified ?? new Date(0).toISOString();
    const folder = loaded ? loaded.folder : meta?.folder;
    return { id, uid: (loaded?.uid ?? meta?.uid) as string, name: loaded?.name ?? meta?.name ?? id, createdAt, updatedAt: modified ?? createdAt, ...(folder ? { folder } : {}) };
  }

  private readMeta(dir: string | null): CanvasMeta | null {
    if (!dir) return null;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, META_FILE), 'utf8'));
      return typeof parsed?.name === 'string' && typeof parsed.createdAt === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }

  // Saving an id for a canvas that already exists must not stop it from loading or being listed.
  private keepMeta(canvas: Canvas): void {
    try {
      this.writeMeta(canvas);
    } catch (error) {
      logger.warn(`Could not save the id of canvas "${canvas.id}": ${(error as Error).message}`);
    }
  }

  private writeMeta(canvas: Canvas): void {
    if (!canvas.dir) return;
    const meta: CanvasMeta = { name: canvas.name, createdAt: canvas.createdAt, uid: canvas.uid, folder: canvas.folder };
    const temporary = join(canvas.dir, `.tmp-${randomUUID()}.json`);
    writeFileSync(temporary, JSON.stringify(meta), { mode: 0o600 });
    renameSync(temporary, join(canvas.dir, META_FILE));
  }
}
