export interface NavLink {
  label: string
  href: string
  // 'export' adds a tab to the export dialog that shows the page there (given ?canvas=<id>, ?frame=<name> and ?embed=1);
  // 'file' puts the link in the File menu; without a group it sits in the header.
  group?: 'file' | 'export'
}

/** A button on a frame of one canvas, opening the host's page (given ?canvas=<id>, ?frame=<id> and ?embed=1) in a dialog. */
export interface FrameLink {
  frame: string
  label: string
  href: string
  /** A few words shown on the button, to draw the eye to it. */
  note?: string
}

export interface Host {
  links: NavLink[]
  /** Shown in place of the app's own name, in the header and the tab. */
  name?: string
  /** A picture on the host for the tab's icon. */
  icon?: string
  /** A stylesheet on the host, loaded after the app's own so that it can restyle the page. */
  stylesheet?: string
  /** A page of the host that signs a person in again, once their session has ended. */
  signIn?: string
}

const sitePath = (value: unknown): value is string => typeof value === 'string' && /^\/(?![/\\])/.test(value)

// Asked again for each canvas: which of its frames have a link is the host's to say.
// Null when the host could not be asked, which says nothing about what it offers.
export async function fetchFrameLinks(canvasId: string): Promise<FrameLink[] | null> {
  try {
    const response = await fetch(`/api/nav?canvas=${encodeURIComponent(canvasId)}`, { signal: AbortSignal.timeout(5000) })
    const data = await response.json()
    if (!response.ok) return null
    if (!Array.isArray(data?.frames)) return []
    return data.frames.filter((l: unknown): l is FrameLink => {
      const link = l as Partial<FrameLink> | null
      return typeof link?.frame === 'string' && typeof link.label === 'string' && sitePath(link.href)
    }).map(({ frame, label, href, note }: FrameLink) => ({ frame, label: label.slice(0, 30), href, ...(typeof note === 'string' && note ? { note: note.slice(0, 40) } : {}) }))
  } catch {
    return null
  }
}

// A host in front of the canvas can answer /api/nav with links for the signed-in user, its name and its sign-in page;
// without one there are none.
export async function fetchHost(): Promise<Host> {
  try {
    const response = await fetch('/api/nav', { signal: AbortSignal.timeout(5000) })
    const data = await response.json()
    if (!response.ok || !Array.isArray(data?.links)) return { links: [] }
    const links: NavLink[] = data.links.filter((l: unknown): l is NavLink => {
      const link = l as Partial<NavLink> | null
      return typeof link?.label === 'string' && sitePath(link.href)
    }).map(({ label, href, group }: NavLink) => ({ label, href, ...(group === 'file' || group === 'export' ? { group } : {}) }))
    return {
      links,
      ...(typeof data.name === 'string' && data.name.trim() ? { name: data.name.trim().slice(0, 40) } : {}),
      ...(sitePath(data.signIn) ? { signIn: data.signIn } : {}),
      ...(sitePath(data.icon) ? { icon: data.icon } : {}),
      ...(sitePath(data.stylesheet) ? { stylesheet: data.stylesheet } : {})
    }
  } catch {
    return { links: [] }
  }
}
