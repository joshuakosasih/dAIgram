import { useEffect, useState } from 'react'

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const update = (): void => setMatches(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}

// One breakpoint for the whole page: the layout (CSS) and the header (React) switch together.
export const COMPACT_QUERY = '(max-width: 700px)'
// A device used by touch (a phone or tablet, in either orientation): moving shapes by touch is tiring and easy to do by accident.
export const TOUCH_QUERY = '(pointer: coarse)'
// False on a phone or tablet with no mouse or pen, where there is nothing to right-click with.
export const MOUSE_QUERY = '(any-pointer: fine)'
