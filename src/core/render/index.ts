import { overlapping, prepareScene, renderSvgWithExcalidraw, serializeSceneForPng } from './excalidraw-node/index.js';
import { inlineSymbolImages, svgToPngIsolated } from './png.js';
import { inlineSvgImages, localImagesOnly } from './svg-images.js';
import { isDataUrl } from '../image-sources.js';
import { embedPngScene } from '../png-scene.js';
import {
  collectFontEntriesFromSvg,
  fontFaceCss,
  fontFilesFor,
  getFontEntry,
  needsSystemFonts,
  rewriteFontFamilies,
  withEmbeddedSvgFonts,
  substitutedFamilies
} from './fonts.js';
import { cleanWatermark, watermarkSvg } from '../watermark.js';

// Headless renderer: expanded Excalidraw scene in, SVG text or PNG out. No
// browser involved — Excalidraw's own exporter runs under jsdom (see
// excalidraw-node/) and resvg rasterizes. Used by the canvas server for
// /api/export/image and by the offline `render` CLI command.

export type RenderFormat = 'png' | 'svg';
export type RendererName = 'auto' | 'node' | 'browser';

export interface RenderOptions {
  format: RenderFormat;
  background?: boolean;           // default true
  viewBackgroundColor?: string;   // default #ffffff
  dark?: boolean;                 // Excalidraw's dark-mode filter
  scale?: number;                 // PNG only, 1..4 (clamped by max dimension)
  padding?: number;               // px around the scene, default 10
  elementIds?: string[];          // render only these (plus their bound text)
  frameId?: string;               // render one frame, clipped to it
  embedFonts?: boolean;           // SVG only: inline @font-face, default true
  embedScene?: boolean;           // PNG only: include the editable scene, default false
  systemFonts?: boolean;          // PNG only: let resvg use machine fonts; default auto (non-Latin text)
  watermark?: string;             // a line under the picture; '' for none, default DAIGRAM_WATERMARK
}

export interface RenderableScene {
  // Canvas-server elements (agent shorthand allowed) or native Excalidraw
  // elements; both are prepared the way the canvas tab prepares them.
  elements: Record<string, any>[];
  files: Record<string, any>;
  appState?: Record<string, any>;
  origin?: { canvas: string };
}

export interface RenderResult {
  format: RenderFormat;
  data: string;                   // SVG text, or base64 PNG
  width: number;
  height: number;
  warnings: string[];
}

export class RenderError extends Error {
  status: 400 | 404;
  constructor(message: string, status: 400 | 404 = 400) {
    super(message);
    this.status = status;
  }
}

export const MAX_SCALE = 4;
export const DEFAULT_PADDING = 10;
export const DEFAULT_MAX_DIMENSION = 8192;
const MAX_HATCH_STROKES = 500_000;
// Past this the rasterizer's arithmetic fails, so no scale can help.
const MAX_EXTENT = 1e12;

export function maxDimension(): number {
  const raw = Number(process.env.DAIGRAM_RENDER_MAX_DIM);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_DIMENSION;
}

export function validateRenderOptions(options: RenderOptions): Required<Omit<RenderOptions, 'elementIds' | 'frameId' | 'systemFonts'>> & Pick<RenderOptions, 'elementIds' | 'frameId' | 'systemFonts'> {
  if (options.format !== 'png' && options.format !== 'svg') {
    throw new RenderError('format must be "png" or "svg"');
  }
  if (options.embedScene && options.format !== 'png') {
    throw new RenderError('embedScene is only supported for PNG exports');
  }
  const scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale < 1 || scale > MAX_SCALE) {
    throw new RenderError(`scale must be a number between 1 and ${MAX_SCALE}`);
  }
  const padding = options.padding ?? DEFAULT_PADDING;
  if (!Number.isFinite(padding) || padding < 0) {
    throw new RenderError('padding must be a non-negative number');
  }
  if (options.elementIds && options.frameId) {
    throw new RenderError('elementIds and frameId are mutually exclusive');
  }
  if (options.elementIds && (!Array.isArray(options.elementIds) || options.elementIds.length === 0)) {
    throw new RenderError('elementIds must be a non-empty array of element ids');
  }
  return {
    format: options.format,
    background: options.background ?? true,
    viewBackgroundColor: options.viewBackgroundColor ?? '#ffffff',
    dark: options.dark ?? false,
    scale,
    padding,
    embedFonts: options.embedFonts ?? true,
    embedScene: options.embedScene ?? false,
    elementIds: options.elementIds,
    frameId: options.frameId,
    systemFonts: options.systemFonts,
    watermark: cleanWatermark(options.watermark ?? process.env.DAIGRAM_WATERMARK)
  };
}

// Keep the requested elements plus the text bound to them, so a selected
// shape still shows its label. Arrows bound to selected shapes are not pulled
// in implicitly — the caller decides what goes in the picture.
export function selectElements(elements: Record<string, any>[], elementIds: string[]): Record<string, any>[] {
  const wanted = new Set(elementIds);
  const byId = new Map(elements.map(el => [el.id, el]));
  const missing = elementIds.filter(id => !byId.has(id));
  if (missing.length > 0) {
    throw new RenderError(`Unknown element id(s): ${missing.join(', ')}`, 404);
  }
  return elements.filter(el =>
    wanted.has(el.id) || (el.type === 'text' && el.containerId && wanted.has(el.containerId))
  );
}

export function findFrame(elements: Record<string, any>[], frameId: string): Record<string, any> {
  const frame = elements.find(el => el.id === frameId);
  if (!frame) throw new RenderError(`Unknown frame id: ${frameId}`, 404);
  if (frame.type !== 'frame' && frame.type !== 'magicframe') {
    throw new RenderError(`Element ${frameId} is a ${frame.type}, not a frame`);
  }
  return frame;
}

// A hatched fill is drawn stroke by stroke, so its cost grows with the number of strokes, in this process and at any scale.
function hatchStrokes(element: Record<string, any>): number {
  const { type, fillStyle, backgroundColor, points } = element;
  if (fillStyle === 'solid' || !backgroundColor || backgroundColor === 'transparent' || type === 'text' || type === 'image' || type === 'frame' || type === 'magicframe') return 0;
  // Capped: the filler also steps through the shape unit by unit, so a very thick pen must not make a huge one look cheap.
  const gap = Math.min(Math.max(element.strokeWidth * 4, 0.1), 20);
  // Half the way round, as `width + height` is for a box. A line or freehand stroke is filled from its points, whatever size it declares.
  let reach = Math.abs(element.width) + Math.abs(element.height);
  if (points) {
    const [xs, ys] = [0, 1].map(axis => points.map((p: number[]) => p[axis]!)) as [number[], number[]];
    const travel = (values: number[]) => values.reduce((sum, v, i) => sum + Math.abs(v - values.at(i - 1)!), 0);
    reach = (travel(xs) + travel(ys)) / 2;
  }
  return (reach / gap) * (fillStyle === 'cross-hatch' ? 2 : 1);
}

function refuseHugeHatching(elements: Record<string, any>[]): void {
  if (!(elements.reduce((sum, el) => sum + hatchStrokes(el), 0) <= MAX_HATCH_STROKES)) {
    throw new RenderError('the hatched shapes are too large to draw: give them a solid fill or make them smaller');
  }
}

function svgDimensions(svg: string): { width: number; height: number } {
  const root = svg.match(/^<svg[^>]*>/)?.[0] ?? '';
  const width = Number(root.match(/\swidth="([^"]+)"/)?.[1]);
  const height = Number(root.match(/\sheight="([^"]+)"/)?.[1]);
  return { width, height };
}

export async function renderScene(scene: RenderableScene, rawOptions: RenderOptions): Promise<RenderResult> {
  const options = validateRenderOptions({
    ...rawOptions,
    viewBackgroundColor: rawOptions.viewBackgroundColor ?? scene.appState?.viewBackgroundColor
  });
  const warnings: string[] = [];

  const live = await prepareScene(scene.elements.filter(el => el && !el.isDeleted));
  const elements = options.elementIds ? selectElements(live, options.elementIds) : live;
  const exportingFrame = options.frameId ? findFrame(live, options.frameId) : null;

  // The last line: a scene from a file or the command line has not been through the server's checks.
  const given = Object.entries(scene.files ?? {});
  const usable = given.filter(([, file]) => isDataUrl(file?.dataURL));
  const files = Object.fromEntries(usable);
  const refused = given.filter(([, file]) => file?.dataURL).length - usable.length;
  if (refused > 0) warnings.push(`${refused} image(s) left out: their dataURL is not a data: URL`);

  refuseHugeHatching(exportingFrame ? await overlapping(elements, exportingFrame) : elements);
  let svg = await renderSvgWithExcalidraw(elements, files, {
    background: options.background,
    viewBackgroundColor: options.viewBackgroundColor,
    dark: options.dark,
    padding: options.padding,
    exportingFrame
  });
  // The scene's fonts are collected before the watermark's is in the SVG, or it would stand in for the default.
  const fontEntries = withEmbeddedSvgFonts(collectFontEntriesFromSvg(svg), svg);
  if (options.watermark) {
    svg = watermarkSvg(svg, options.watermark);
    const own = getFontEntry(2);
    if (!fontEntries.some(entry => entry.id === own.id)) fontEntries.push(own);
  }
  svg = rewriteFontFamilies(svg, fontEntries);
  warnings.push(...substitutedFamilies(fontEntries));

  const { width, height } = svgDimensions(svg);

  if (options.format === 'svg') {
    if (options.embedFonts) {
      svg = svg.replace(
        /<style class="style-fonts">[\s\S]*?<\/style>/,
        () => `<style class="style-fonts">\n${fontFaceCss(fontEntries)}\n</style>`
      );
    }
    return { format: 'svg', data: svg, width, height, warnings };
  }

  let scale = options.scale;
  const largest = Math.max(width, height);
  const limit = maxDimension();
  if (!(largest <= MAX_EXTENT)) {
    throw new RenderError('the scene spreads too far for a PNG: export SVG, or a part of it');
  }
  if (largest > 0 && largest * scale > limit) {
    // May go far below 1 when the scene itself is larger than the limit; the cap
    // exists to bound memory, so the image shrinks, and fails only when a side would vanish.
    const exact = limit / largest;
    const step = 10 ** (Math.floor(Math.log10(exact)) - 2);
    scale = Number((Math.floor(exact / step) * step).toPrecision(3));
    if (Math.min(width, height) * scale < 1) {
      throw new RenderError(`the scene is too large and narrow for a PNG within ${limit}px: export SVG, or a part of it`);
    }
    warnings.push(`scale reduced to ${scale} so the image stays within ${limit}px`);
  }
  const loadSystemFonts = options.systemFonts ?? needsSystemFonts([...elements, { type: 'text', text: options.watermark }]);
  if (loadSystemFonts && options.systemFonts === undefined) {
    warnings.push('non-Latin text detected: system fonts were used, so output may differ across machines');
  }

  const png = await svgToPngIsolated(localImagesOnly(inlineSymbolImages(inlineSvgImages(svg))), {
    scale,
    fontFiles: fontFilesFor(fontEntries),
    loadSystemFonts,
    defaultFontFamily: 'Excalifont'
  });
  let embedded = '';
  if (options.embedScene) {
    embedded = await serializeSceneForPng(elements, files, {
      ...scene.appState,
      viewBackgroundColor: options.viewBackgroundColor,
      gridSize: scene.appState?.gridSize ?? null
    }, exportingFrame, scene.elements);
    // Excalidraw keeps none of the export options in a scene: recorded here, `edit` can draw the same picture again.
    const picture = { scale: options.scale, padding: options.padding, background: options.background, dark: options.dark, ...(options.watermark ? { watermark: options.watermark } : {}), ...(exportingFrame ? { frameId: exportingFrame.id } : {}) };
    const frame = typeof exportingFrame?.name === 'string' && exportingFrame.name ? { frame: exportingFrame.name.slice(0, 80) } : {};
    embedded = JSON.stringify({ ...JSON.parse(embedded), daigram: { ...(scene.origin ? { canvas: scene.origin.canvas } : {}), ...frame, picture } });
  }
  const data = options.embedScene ? embedPngScene(png.data, embedded) : png.data;
  return { format: 'png', data: data.toString('base64'), width: png.width, height: png.height, warnings };
}
