// A page opened at /c/<id> works on that canvas; any other path is the main canvas.
export const canvasIdOf = (pathname: string): string => {
  const match = /^\/c\/([^/]+)/i.exec(pathname)
  return match ? match[1]!.toLowerCase() : 'main'
}

// The main canvas has an address too: behind a host that serves only /c/<id>, the bare root is not a canvas.
export const canvasBaseOf = (id: string): string => `/c/${id}`

// Whether the server takes this page's requests as read-only. It refuses the writes itself; the page only needs to not offer them.
export async function fetchReadOnly(id: string): Promise<boolean> {
  try {
    const response = await fetch(`${canvasBaseOf(id)}/api/mode`, { signal: AbortSignal.timeout(5000) })
    return response.ok && (await response.json())?.readOnly === true
  } catch {
    return false
  }
}
