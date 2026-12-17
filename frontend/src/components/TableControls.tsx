interface Props {
  x: number
  y: number
  canRemove: boolean
  onAdd: () => void
  onRemove: () => void
}

// Under a selected table: add a row at its end, or take the last one away.
export function TableControls({ x, y, canRemove, onAdd, onRemove }: Props): JSX.Element {
  return (
    <div className="table-controls" style={{ left: x, top: y }}>
      <button className="btn-secondary" onClick={onRemove} disabled={!canRemove} aria-label="Remove the last row" title="Remove the last row">−</button>
      <button className="btn-secondary" onClick={onAdd} aria-label="Add a row" title="Add a row">+</button>
    </div>
  )
}
