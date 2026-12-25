import { exportToBlob } from '@excalidraw/excalidraw'

export interface SceneCopy {
  elements: Array<Record<string, any>>
  files: Record<string, unknown>
}

// Copied, because the editor changes its elements in place.
export function copyScene(elements: readonly Record<string, any>[], files: Record<string, unknown>, frame?: string): SceneCopy {
  return { elements: structuredClone(elements.filter((e) => !e.isDeleted && (!frame || e.id === frame || e.frameId === frame))) as SceneCopy['elements'], files }
}

export const sameScene = (a: SceneCopy, b: SceneCopy): boolean => {
  const signature = (scene: SceneCopy): string => scene.elements.map((e) => `${e.id}:${e.versionNonce}`).sort().join()
  return signature(a) === signature(b)
}

// Sizes to try, largest first, so that a big canvas still fits in a request.
const SIZES = [1600, 1100, 700]
const MAX_CHARS = 1_500_000

const base64Of = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

// A PNG of the elements as base64, or null when there is nothing on the canvas.
export async function scenePicture(scene: SceneCopy): Promise<string | null> {
  if (scene.elements.length === 0) return null
  for (const size of SIZES) {
    const blob = await exportToBlob({
      elements: scene.elements as never,
      files: scene.files as never,
      appState: { exportBackground: true, viewBackgroundColor: '#ffffff' },
      maxWidthOrHeight: size,
      mimeType: 'image/png'
    })
    const data = await base64Of(blob)
    if (data.length <= MAX_CHARS) return data
  }
  throw new Error('The canvas is too detailed for a picture')
}
