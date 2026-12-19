import { useEffect, useState } from 'react'
import type { MenuItem } from '../utils/fileActions'
import type { NavLink } from '../utils/navLinks'

interface Props {
  label: string
  items: MenuItem[]
  links: NavLink[]
}

// A menu in the header: File holds what Excalidraw's hamburger used to, plus what a host adds to it (share, for example).
export function HeaderMenu({ label, items, links }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const close = (): void => setOpen(false)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <div className="file-menu">
      <button className={open ? 'btn-primary' : 'btn-secondary'} onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu">{label}</button>
      {open && (
        <>
          <div className="more-backdrop" onClick={close} />
          <div className="more-menu file-menu-list" role="menu">
            {items.map((item) => (
              <button
                key={item.label}
                role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={item.checked}
                disabled={item.disabled}
                onClick={() => { close(); item.run() }}
              >{item.checked ? '✓ ' : ''}{item.label}</button>
            ))}
            {links.length > 0 && <hr />}
            {links.map((link) => <a key={link.href} role="menuitem" href={link.href}>{link.label}</a>)}
          </div>
        </>
      )}
    </div>
  )
}
