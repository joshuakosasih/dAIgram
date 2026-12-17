export interface NavLink {
  label: string
  href: string
  // 'file' puts the link in the File menu next to Export; without a group it sits in the header.
  group?: 'file'
}

// A host in front of the canvas can answer /api/nav with links for the signed-in user; without one there are none.
export async function fetchNavLinks(): Promise<NavLink[]> {
  try {
    const response = await fetch('/api/nav', { signal: AbortSignal.timeout(5000) })
    const data = await response.json()
    if (!response.ok || !Array.isArray(data?.links)) return []
    return data.links.filter((l: unknown): l is NavLink => {
      const link = l as Partial<NavLink> | null
      return typeof link?.label === 'string' && typeof link.href === 'string' && /^\/(?![/\\])/.test(link.href)
    }).map(({ label, href, group }: NavLink) => ({ label, href, ...(group === 'file' ? { group } : {}) }))
  } catch {
    return []
  }
}
