// The rasterizer behind PNG export does not load fonts for SVG documents that
// are embedded through <image href="data:image/svg+xml;...">, so their text
// disappears. Inline such images as nested <svg> elements instead: same
// geometry, but the text now uses the fonts loaded for the main document.
// Used for PNG output only; SVG output keeps the <image> as exported.

import { gunzipSync } from 'node:zlib';
import { isDataUrl } from '../image-sources.js';
import { getDomWindow } from './excalidraw-node/dom.js';

const SVG_IMAGE = /<image\b([^>]*?)\bhref="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)"([^>]*?)\/>/g;
const FILLS_VIEWPORT = /width="100%"/;
const FILLS_VIEWPORT_H = /height="100%"/;

export function inlineSvgImages(svg: string): string {
  if (!svg.includes('data:image/svg+xml')) return svg;
  return svg.replace(SVG_IMAGE, (whole, before: string, base64: string, after: string) => {
    const attrs = `${before} ${after}`;
    // Only the exporter's own full-size <symbol> image is safe to rewrite
    if (!FILLS_VIEWPORT.test(attrs) || !FILLS_VIEWPORT_H.test(attrs)) return whole;
    const source = Buffer.from(base64, 'base64').toString('utf-8').replace(/<\?xml[^>]*\?>\s*/, '');
    const match = /^\s*<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(source);
    if (!match) return whole;
    const rootAttrs = match[1] ?? '';
    const style = /\sstyle="([^"]*)"/.exec(rootAttrs)?.[1];
    const fill = /\sfill="([^"]*)"/.exec(rootAttrs)?.[1];
    const viewBox = /\sviewBox="([^"]*)"/.exec(rootAttrs)?.[1];
    // The rasterizer ignores `style` (font, color) on a nested <svg> root, so
    // carry it on a wrapping group; keep the image's own pixel size.
    const size = ['width', 'height']
      .map(name => new RegExp(`\\s${name}="([^"]*)"`).exec(rootAttrs)?.[1] ?? '100%')
      .map((value, i) => `${i === 0 ? 'width' : 'height'}="${value}"`)
      .join(' ');
    const group = `<g${style ? ` style="${style}"` : ''}${fill ? ` fill="${fill}"` : ''}>${match[2]}</g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg"${viewBox ? ` viewBox="${viewBox}"` : ''} preserveAspectRatio="none" ${size}>${group}</svg>`;
  });
}

// The rasterizer opens an href that is not a data: URL as a file, and does so from inside an embedded SVG too
// (<feImage>, at any depth). So before it sees a document, every href in it, and in every SVG it carries, is left
// pointing inside the document or at data checked the same way. A parse and reserialize, not a pattern: what the
// rasterizer reads is what was checked.
const RASTER_TYPES: [string, RegExp][] = [
  ['png', /^\x89PNG/], ['jpeg', /^\xff\xd8\xff/], ['gif', /^GIF8/], ['webp', /^RIFF[\s\S]{4}WEBP/]
];
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_NESTING = 4;
const MAX_INFLATED_BYTES = 20 * 1024 * 1024;

export function localImagesOnly(svg: string): string {
  const checked = checkedSvg(svg, 0);
  if (checked === null) throw new Error('The drawing is not well-formed SVG (an embedded SVG image may be at fault)');
  return checked;
}

function checkedSvg(source: string, depth: number): string | null {
  const win = getDomWindow();
  let root: any;
  try {
    root = new win.DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  } catch {
    return null;
  }
  if (!root || root.localName === 'parsererror' || root.namespaceURI !== SVG_NS) return null;
  // Sibling by sibling: indexing jsdom's live collections is quadratic. Only SVG elements stay (the rasterizer draws no
  // others): an XHTML <template> keeps children the walk does not reach, yet the serializer writes them out.
  const pending = [root];
  while (pending.length > 0) {
    const element = pending.pop();
    for (const attribute of [...element.attributes]) {
      if (attribute.localName !== 'href' || attribute.value.startsWith('#')) continue;
      const data = checkedData(attribute.value, depth);
      if (data === null) element.removeAttributeNode(attribute);
      else attribute.value = data;
    }
    for (let child = element.firstChild, next; child; child = next) {
      next = child.nextSibling;
      if (child.nodeType !== win.Node.ELEMENT_NODE) continue;
      if (child.namespaceURI === SVG_NS) pending.push(child);
      else child.remove();
    }
  }
  return new win.XMLSerializer().serializeToString(root);
}

// Rewritten from the decoded bytes, so the rasterizer cannot decode the URL to something else than what was checked.
function checkedData(url: string, depth: number): string | null {
  if (!isDataUrl(url)) return null;
  const comma = url.indexOf(',');
  const body = Buffer.from(url.slice(comma + 1).split('#')[0]!, 'utf-8').toString('latin1')
    .replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  let bytes: Buffer = Buffer.from(body, /;\s*base64\s*$/i.test(url.slice(0, comma)) ? 'base64' : 'latin1');
  const head = bytes.toString('latin1', 0, 12);
  const raster = RASTER_TYPES.find(([, magic]) => magic.test(head));
  if (raster) return `data:image/${raster[0]};base64,${bytes.toString('base64')}`;
  if (depth >= MAX_NESTING) return null;
  if (head.startsWith('\x1f\x8b')) {
    try { bytes = gunzipSync(bytes, { maxOutputLength: MAX_INFLATED_BYTES }); } catch { return null; }
  }
  const inner = checkedSvg(bytes.toString('utf-8'), depth + 1);
  return inner === null ? null : `data:image/svg+xml;base64,${Buffer.from(inner, 'utf-8').toString('base64')}`;
}
