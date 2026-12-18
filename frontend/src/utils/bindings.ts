import type { ExcalidrawArrowElement, ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

const GAP = 4

// A sharp or curved arrow's binding, which the editor's types leave without the fixed point an elbow arrow's has.
interface Binding { elementId: string; focus: number; gap: number; fixedPoint?: [number, number] | null }
interface Bound { startBinding: Binding | null; endBinding: Binding | null }

// An elbow arrow is bound by a fixed point on the outline, with no gap. Changing it to a sharp or curved arrow leaves those bindings
// as they are, and the next move of a shape works them out as a plain binding: focus 0 with no gap is the shape's centre, so the
// arrow's ends jump to the centres of both shapes. A plain binding keeps a gap and no fixed point.
const incompatible = (binding: Binding | null): binding is Binding => !!binding && (binding.fixedPoint != null || !(binding.gap > 0))

/** The scene with every sharp or curved arrow's bindings made plain, or null when none needed it. */
export function withPlainBindings(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const bad = (e: ExcalidrawElement): e is ExcalidrawArrowElement => e.type === 'arrow' && !e.isDeleted && !(e as ExcalidrawArrowElement).elbowed
    && (incompatible((e as ExcalidrawArrowElement & Bound).startBinding) || incompatible((e as ExcalidrawArrowElement & Bound).endBinding))
  if (!elements.some(bad)) return null
  return elements.map((e) => {
    if (!bad(e)) return e
    const arrow = e as ExcalidrawArrowElement & Bound
    const plain = (binding: Binding | null): Binding | null => (incompatible(binding) ? { ...binding, focus: 0, gap: GAP, fixedPoint: null } : binding)
    return { ...e, startBinding: plain(arrow.startBinding), endBinding: plain(arrow.endBinding), version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) }
  })
}
