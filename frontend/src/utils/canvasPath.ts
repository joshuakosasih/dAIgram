// A page opened at /c/<id> works on that canvas; any other path is the main canvas.
export const canvasIdOf = (pathname: string): string => {
  const match = /^\/c\/([^/]+)/i.exec(pathname)
  return match ? match[1]!.toLowerCase() : 'main'
}

// The main canvas has an address too: behind a host that serves only /c/<id>, the bare root is not a canvas.
export const canvasBaseOf = (id: string): string => `/c/${id}`
