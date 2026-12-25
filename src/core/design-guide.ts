// Diagram design guide — injected into LLM context via the read_diagram_guide
// MCP tool and reproduced in the agent skill references.
export const DIAGRAM_DESIGN_GUIDE = `# Excalidraw Diagram Design Guide

## Color Palette

### Stroke Colors (use for borders & text)
| Name    | Hex       | Use for                     |
|---------|-----------|-----------------------------|
| Black   | #1e1e1e   | Default text & borders      |
| Red     | #e03131   | Errors, warnings, critical  |
| Green   | #2f9e44   | Success, approved, healthy  |
| Blue    | #1971c2   | Primary actions, links      |
| Purple  | #9c36b5   | Services, middleware        |
| Orange  | #e8590c   | Async, queues, events       |
| Cyan    | #0c8599   | Data stores, databases      |
| Gray    | #868e96   | Annotations, secondary      |

### Fill Colors (use for backgroundColor — pastel fills)
| Name         | Hex       | Pairs with stroke |
|--------------|-----------|-------------------|
| Light Red    | #ffc9c9   | #e03131           |
| Light Green  | #b2f2bb   | #2f9e44           |
| Light Blue   | #a5d8ff   | #1971c2           |
| Light Purple | #eebefa   | #9c36b5           |
| Light Orange | #ffd8a8   | #e8590c           |
| Light Cyan   | #99e9f2   | #0c8599           |
| Light Gray   | #e9ecef   | #868e96           |
| White        | #ffffff   | #1e1e1e           |

## Sizing Rules

- **Minimum shape size**: width >= 120px, height >= 60px; width >= labelChars * 12 keeps labels on one line
- **Solid fills**: set \`fillStyle: "solid"\` for crisp flat fills — the default hachure pattern looks sketchy
- **Font sizes**: body text >= 16, titles/headers >= 20, small labels >= 14
- **Padding**: leave at least 20px inside shapes for text breathing room
- **Arrow length**: minimum 80px between connected shapes (120px+ when the arrow has a label)
- **Consistent sizing**: keep same-role shapes identical dimensions

## Layout Patterns

- **Grid snap**: align to 20px grid for clean layouts
- **Spacing**: 40–80px gap between adjacent shapes
- **Flow direction**: top-to-bottom (vertical) or left-to-right (horizontal)
- **Hierarchy**: important nodes larger or higher; left-to-right = temporal order
- **Grouping**: cluster related elements visually; use background rectangles as zones

## Arrow Binding Best Practices

- **Always bind**: use \`startElementId\` / \`endElementId\` to connect arrows to shapes
- **Dashed arrows**: use \`strokeStyle: "dashed"\` for async, optional, or event flows
- **Dotted arrows**: use \`strokeStyle: "dotted"\` for weak dependencies or annotations
- **Arrowheads**: default "arrow" for directed flow; "dot" for data stores; null for lines
- **Label arrows**: set \`text\` on arrows to describe the relationship (e.g., "HTTP", "publishes")

## Diagram Type Templates

### Architecture Diagram
- Shapes: 160×80 rectangles for services, 120×60 for small components
- Colors: different fill per layer (frontend=blue, backend=purple, data=cyan)
- Arrows: solid for sync calls, dashed for async/events
- Zones: large light-gray background rectangles with 20px fontSize labels

### Flowchart
- Shapes: 140×70 rectangles for steps, 100×100 diamonds for decisions
- Flow: top-to-bottom, 60px vertical spacing
- Colors: green start, red end, blue for process steps
- Arrows: solid, with "Yes"/"No" labels from diamonds

### ER Diagram
- Shapes: 180×40 per entity (wider for attribute lists)
- Layout: 80px between entities
- Arrows: use start/end arrowheads to show cardinality
- Colors: light-blue fill for entities, no fill for junction tables

## Drawing from a description

For a new diagram, describe it with \`layout_diagram\` instead of choosing coordinates: nodes (a short label and a kind), edges between node ids (a label, and solid or dashed), and groups for zones. It places the shapes in layers, sizes each to its label and routes right-angled arrows round the others; with \`type: "mindmap"\` it draws a tree round its centre instead. Kinds: box, decision (a question), terminator (start or end), database, note, and cards: \`table\` (rows of name, type as value, and a PK or FK marker), \`step\` (a title with rows such as Reads, Needs, Produces; give it a number) and \`json\` (a title and a value to show). State machines use \`state\`, \`start\` and \`end\`; UML class diagrams use \`class\` with a \`relation\` on each edge; a group may hold other groups (C4 boundaries); \`type: "swimlane"\` makes each group a lane and \`type: "gantt"\` draws tasks with \`start\` and \`days\`. Use direction "right" for a timeline or pipeline and "down" for a decision tree. Read its reply: it lists each node's shape id and any layout problem to fix. Add to a diagram later with \`batch_create_elements\` or a second \`layout_diagram\` call with an \`idPrefix\`.

## Saying it clearly

- **One idea per diagram or frame.** A data model, a process and a decision are three diagrams; connect them by naming the same things, not by cramming them together.
- **A frame may grow.** \`layout_diagram\` with a frame grows the frame to hold the diagram, which is fine to leave; direction \`down\` makes a narrower one.
- **Short labels.** A few words in a box; anything longer goes in a note beside it or its own frame. If a box needs more than three lines, split it.
- **Size boxes to their text** (see Sizing Rules). A box far larger than its label looks empty and pushes everything apart.
- **Show what kind of link it is.** Solid = a data or database relationship (a foreign key). Dashed = something the code decides at run time. Never imply a relationship by only placing two boxes side by side: draw the arrow, or leave space between them.
- **Show real example values** next to the structure: a sample row under a table, a sample JSON payload beside its shape. The structure says what can exist; the example says what does.
- **Keep three things apart:** the structure (what exists), the behaviour (when it is used) and the values (what it holds). Give each its own zone or frame.
- **Tables (ER):** one box per table with the table name as a header and one line per column (name, type, key marker); connect the key columns' tables with arrows labelled with the cardinality.
- **Process flows:** number the steps; under each step say what it reads, what it needs and what it produces.
- **Decision trees:** one question per diamond, every branch labelled, each independent check as its own branch before the combined result.

## The reader's question

Start from what the reader wants to know and choose the view that answers it (component or class diagram, flowchart, entity diagram); begin small, let grouping and connections carry the explanation, and keep the human's arrangement. The skill's "Workflow: Diagram for a reader" has the detail.

## Checking your work

After moving things around, confirm with \`extract_diagram\` or \`diff_diagram\` that no connection came unbound.

After drawing or changing anything, call \`check_layout\` and fix what it reports before you say you are done: labels that do not fit, shapes or text on top of each other, arrows through shapes, oversized or cramped boxes, anything clipped by its frame. A label that overflows its box is grown with \`fit_to_text\`. To change a label, update the shape's \`text\`. Batch and patch replies carry a \`scene\` element count read back from the canvas: if it is not what you expect, query before going on. A new background that covers text goes behind it with \`reorder_elements\`. For connectors that must avoid other shapes use \`elbowed: true\` and \`route_arrows\`, never hand-placed points. Route a crossing at most once; if the check still reports it, say so in one line and stop.

## Anti-Patterns to Avoid

1. **Overlapping elements** — always leave gaps; use distribute_elements
2. **Cramped spacing** — minimum 40px between shapes
3. **Tiny fonts** — never below 14px; prefer 16+
4. **Manual arrow coordinates** — always use startElementId/endElementId binding
5. **Too many colors** — limit to 3–4 fill colors per diagram
6. **Inconsistent sizes** — same-role shapes should be same width/height
7. **No labels** — every shape and meaningful arrow should have text
8. **Flat layouts** — use zones/groups to create visual hierarchy

## Drawing Order (Recommended)

1. **Background zones** — large rectangles with light fill, low opacity
2. **Primary shapes** — services, entities, steps (with labels via \`text\`)
3. **Arrows** — connect shapes using binding IDs
4. **Annotations** — standalone text elements for notes, titles
5. **Refinement** — align, distribute, adjust spacing, then \`check_layout\` (and a screenshot) to verify
`;
