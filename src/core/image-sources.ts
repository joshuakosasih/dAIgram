// An image's data travels with the scene, as a data: URL. Anything else is a name the process would have to go and
// read: the rasterizer takes an href it cannot parse as a data: URL for a file path.

// No "#" before the comma: the rasterizer's parser stops there, gives up on the data: URL and opens the whole string.
export const isDataUrl = (value: unknown): value is string => typeof value === 'string' && /^data:[^,#]*,/.test(value);

export class ImageSourceError extends Error {}

export function assertDataUrls(files: unknown[]): void {
  for (const file of files) {
    const dataURL = (file as { dataURL?: unknown } | null)?.dataURL;
    if (dataURL && !isDataUrl(dataURL)) {
      throw new ImageSourceError('An image\'s dataURL must be a data: URL; file paths and web addresses are not accepted');
    }
  }
}
