export interface NavLink {
  label: string
  href: string
  // 'export' adds a tab to the export dialog that shows the page there (given ?canvas=<id>, ?frame=<name> and ?embed=1);
  // 'file' puts the link in the File menu; without a group it sits in the header.
  group?: 'file' | 'export'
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
    }).map(({ label, href, group }: NavLink) => ({ label, href, ...(group === 'file' || group === 'export' ? { group } : {}) }))
  } catch {
    return []
  }
}
