// An optional line under an exported picture. Shared with the page, which draws its own exports: nothing here may need Node.

export const WATERMARK_MAX_LENGTH = 200;
export const WATERMARK_SIZE = 14;
export const WATERMARK_COLOUR = '#868e96';
export const WATERMARK_FAMILY = 'Helvetica, sans-serif';
const STRIP = 24;
const MARGIN = 10;

/** The text as it is drawn: one line that XML can hold, or '' for none. */
export function cleanWatermark(value: string | null | undefined): string {
  const line = (value ?? '').replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/gu, '').trim();
  return Array.from(line).slice(0, WATERMARK_MAX_LENGTH).join('');
}

// Never under the real width in the sans-serif it is drawn in, so a narrow picture is widened enough not to cut it.
const widthOf = (text: string): number => Array.from(text).reduce((sum, ch) =>
  sum + WATERMARK_SIZE * (ch.codePointAt(0)! > 0x2e7f ? 1.1 : /[MWm@%]/.test(ch) ? 1.02 : /[a-z0-9 .,:;'|!()-]/.test(ch) ? 0.62 : 0.8), 0);

/** The size of a picture with the strip for the text added under it, and where the text ends (right) and sits (baseline). */
export function watermarkBox(width: number, height: number, text: string): { width: number; height: number; x: number; y: number } {
  const wide = Math.max(width, Math.ceil(widthOf(text)) + 2 * MARGIN);
  return { width: wide, height: height + STRIP, x: wide - MARGIN, y: height + STRIP - 8 };
}

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An Excalidraw SVG export with the text added below the drawing. `background` is null for a transparent picture. */
export function watermarkSvg(svg: string, text: string, background: string | null): string {
  const root = svg.match(/<svg\b[^>]*>/)?.[0];
  const box = root?.match(/\sviewBox="0 0 ([\d.e+]+) ([\d.e+]+)"/);
  const shown = root?.match(/\swidth="([\d.e+]+)"/);
  if (!root || !box || !shown) throw new Error('Cannot add a watermark to this SVG');
  const [width, height] = [Number(box[1]), Number(box[2])];
  const scale = Number(shown[1]) / width;
  const made = watermarkBox(width, height, text);
  const sized = root
    .replace(box[0], ` viewBox="0 0 ${made.width} ${made.height}"`)
    .replace(/\swidth="[^"]*"/, ` width="${made.width * scale}"`)
    .replace(/\sheight="[^"]*"/, ` height="${made.height * scale}"`);
  const under = background === null ? '' : `<rect x="0" y="0" width="${made.width}" height="${made.height}" fill="${escaped(background).replace(/"/g, '&quot;')}"/>`;
  const line = `<text x="${made.x}" y="${made.y}" font-family="${WATERMARK_FAMILY}" font-size="${WATERMARK_SIZE}px" fill="${WATERMARK_COLOUR}" text-anchor="end">${escaped(text)}</text>`;
  const end = svg.lastIndexOf('</svg>');
  const start = svg.indexOf(root) + root.length;
  return `${svg.slice(0, svg.indexOf(root))}${sized}${under}${svg.slice(start, end)}${line}${svg.slice(end)}`;
}
