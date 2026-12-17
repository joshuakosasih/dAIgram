import { serializeAsJSON } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

export interface MenuItem {
  label: string
  run: () => void
  disabled?: boolean
}

const download = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Safari and older Firefox start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function saveSceneFile(api: ExcalidrawImperativeAPI, name: string): void {
  const json = serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), 'local')
  download(new Blob([json], { type: 'application/json' }), `${name}.excalidraw`)
}

// The canvas lives on the server, so a file is sent to the server's import and arrives back over the socket like any other change.
export async function openSceneFile(file: File, base: string): Promise<void> {
  const response = await fetch(`${base}/api/import?mode=replace`, {
    method: 'POST',
    headers: { 'Content-Type': file.type === 'image/png' ? 'image/png' : 'text/plain' },
    body: await file.arrayBuffer()
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(data?.error ?? 'Could not open the file')
  }
}

export const showImageExport = (api: ExcalidrawImperativeAPI): void => {
  api.updateScene({ appState: { openDialog: { name: 'imageExport' } } })
}

export const showHelp = (api: ExcalidrawImperativeAPI): void => {
  api.updateScene({ appState: { openDialog: { name: 'help' } } })
}

export const showSearch = (api: ExcalidrawImperativeAPI): void => {
  api.updateScene({ appState: { openSidebar: { name: 'default', tab: 'search' } } })
}
