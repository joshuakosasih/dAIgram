import { WATERMARK_COLOUR, WATERMARK_FAMILY, WATERMARK_SIZE, watermarkBox } from '../../../src/core/watermark'

// Excalidraw's dark-mode filter, which it does not export.
const DARK = 'invert(93%) hue-rotate(180deg)'

/** The browser tab's PNG with the line the server's renderer draws under its own. */
export async function watermarkPng(png: Blob, text: string, look: { scale: number; background: string | null; dark: boolean }): Promise<Blob> {
  const image = await createImageBitmap(png)
  const box = watermarkBox(image.width / look.scale, image.height / look.scale, text)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(box.width * look.scale)
  canvas.height = Math.round(box.height * look.scale)
  const context = canvas.getContext('2d')!
  const themed = look.dark ? DARK : 'none'
  context.drawImage(image, 0, 0)
  context.filter = themed
  // Only what the tab's picture does not cover: a see-through colour painted twice would show two tones.
  if (look.background !== null) {
    context.fillStyle = look.background
    context.fillRect(0, image.height, canvas.width, canvas.height - image.height)
    context.fillRect(image.width, 0, canvas.width - image.width, image.height)
  }
  context.scale(look.scale, look.scale)
  context.font = `${WATERMARK_SIZE}px ${WATERMARK_FAMILY}`
  context.fillStyle = WATERMARK_COLOUR
  context.textAlign = 'right'
  context.fillText(text, box.x, box.y)
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not draw the watermark')), 'image/png'))
}
