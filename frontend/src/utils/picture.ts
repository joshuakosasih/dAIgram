import type { Picture } from './aiClient'

const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_FILE_BYTES = 20 * 1024 * 1024
// Enough to read small labels; models scale larger pictures down themselves.
const MAX_EDGE = 2048
// The server's limit (src/ai/routes.ts).
const MAX_DATA_CHARS = 4_000_000

export async function readPicture(file: File): Promise<Picture> {
  if (!TYPES.has(file.type)) throw new Error('Attach a PNG, JPEG, WebP or GIF picture.')
  if (file.size > MAX_FILE_BYTES) throw new Error('That picture is over 20 MB.')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be read.') })
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')!
  // Dark lines on a transparent background would vanish as JPEG.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  // PNG keeps the text of a screenshot sharp; a photo is often too big that way.
  for (const [mediaType, quality] of [['image/png', 1], ['image/jpeg', 0.9], ['image/jpeg', 0.7]] as const) {
    const url = canvas.toDataURL(mediaType, quality)
    const data = url.slice(url.indexOf(',') + 1)
    if (data.length <= MAX_DATA_CHARS) return { mediaType, data }
  }
  throw new Error('That picture is too detailed to send; crop or shrink it.')
}
