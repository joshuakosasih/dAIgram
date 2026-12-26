import { CARDINALITIES, COLOR_NAMES, RELATIONS } from './diagram-layout.js';
import type { Tool } from '@modelcontextprotocol/server';
import { EXCALIDRAW_ELEMENT_TYPES } from '../types.js';

// The cardinality of an ER edge, shared by the tools that take one.
// Naming the columns an edge between tables joins: the arrow then runs from that row to that row (a table is one group with a row for each column).
const COLUMNS = { fromColumn: { type: 'string', description: 'A column (row name) of the table `from`: the arrow joins that row, not the table' }, toColumn: { type: 'string', description: 'A column of the table `to`' } };
const RELATION = { type: 'string', enum: [...RELATIONS], description: 'UML: how two classes are related' };
const CARDINALITY = { type: 'object', description: 'ER: how many of the node at each end take part, drawn as a crow\'s foot there', properties: { from: { type: 'string', enum: [...CARDINALITIES] }, to: { type: 'string', enum: [...CARDINALITIES] } } };

// Shared by export_to_image and get_canvas_screenshot. Rendering happens
// headless inside the canvas server by default; no browser tab is needed.
const IMAGE_RENDER_PROPERTIES = {
  watermark: {
    type: 'string',
    description: 'A line of text under the picture; "" for none (default: what the server is configured with)'
  },
  background: {
    type: 'boolean',
    description: 'Include the background (default: true)'
  },
  renderer: {
    type: 'string',
    enum: ['auto', 'node', 'browser'],
    description: '"auto" (default) renders headless in the canvas server, no browser needed. "browser" asks an open canvas tab to render with Excalidraw itself (reference rendering, slower).'
  },
  dark: {
    type: 'boolean',
    description: 'Render in dark mode (default: false)'
  },
  scale: {
    type: 'number',
    description: 'PNG pixel scale from 1 to 4 (default: 1)'
  },
  padding: {
    type: 'number',
    description: 'Padding around the drawing in px (default: 10)'
  },
  elementIds: {
    type: 'array',
    items: { type: 'string' },
    description: 'Render only these elements (their bound labels are included)'
  },
  frameId: {
    type: 'string',
    description: 'Render a single frame, clipped to its bounds'
  },
  embedScene: {
    type: 'boolean',
    description: 'Embed the editable scene in PNG metadata (default: false; PNG only)'
  }
};

const DESCRIPTION = { type: 'string', maxLength: 4000, description: 'Plain text about it, kept with it and shown in a card when its badge is clicked. Empty takes it away.' };
// Kept as the element has it, so an agent can mark what an element means (see the Intent record) and read it back.
const CUSTOM_DATA = {
  type: 'object',
  additionalProperties: true,
  description: 'Extra data kept on the element, for example {"intent": {"kind": "queue"}} or {"description": "…"}. On update it replaces the whole object, except that intent, evidence and description stay unless named (null removes one).'
};

const EVIDENCE = {
  type: 'object',
  description: 'Where this came from and how sure that is. grade parsed: a parser or extractor found it. cited: you point at a file and lines and quote them (file, lines [first, last], quote), and `daigram evidence check` verifies the quote. inferred: you believe it but no line shows it. Use inferred for what you believe but no line shows; leave evidence off what is not a claim about the code.',
  properties: {
    grade: { type: 'string', enum: ['parsed', 'cited', 'inferred'] },
    file: { type: 'string', description: 'Path inside the repository' },
    lines: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 2, maxItems: 2, description: '[first, last], 1-based, inclusive' },
    symbol: { type: 'string' },
    commit: { type: 'string', description: 'Hex commit id the file was read at' },
    quote: { type: 'string', maxLength: 400, description: 'The text at those lines that shows it' }
  },
  required: ['grade']
};

// Tool definitions
export const tools: Tool[] = [
  {
    name: 'create_element',
    description: 'Create a new Excalidraw element. For arrows, use startElementId/endElementId to bind to shapes (auto-routes to edges).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Custom element ID (optional, auto-generated if omitted). Use with startElementId/endElementId in batch_create_elements.' },
        type: {
          type: 'string',
          enum: Object.values(EXCALIDRAW_ELEMENT_TYPES)
        },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        backgroundColor: { type: 'string' },
        strokeColor: { type: 'string' },
        strokeWidth: { type: 'number' },
        strokeStyle: { type: 'string', description: 'Stroke style: solid, dashed, dotted' },
        roughness: { type: 'number' },
        opacity: { type: 'number' },
        text: { type: 'string', description: 'On a shape or arrow: its label, drawn inside it, centered and moving with it. For free-standing text use type text.' },
        fontSize: { type: 'number' },
        fontFamily: { type: ['string', 'number'], description: 'Font family: virgil/hand/handwritten (1), helvetica/sans/sans-serif (2), cascadia/mono/monospace (3), excalifont (5), nunito (6), lilita/lilita one (7), comic shanns/comic (8), or numeric ID' },
        elbowed: { type: 'boolean', description: 'For arrows between two shapes (startElementId and endElementId): run at right angles round the other shapes instead of a straight line. Re-route later with route_arrows.' },
        customData: CUSTOM_DATA,
        startElementId: { type: 'string', description: 'For arrows: ID of the element to bind the arrow start to. Arrow auto-routes to element edge.' },
        endElementId: { type: 'string', description: 'For arrows: ID of the element to bind the arrow end to. Arrow auto-routes to element edge.' },
        endArrowhead: { type: 'string', description: 'Arrowhead style at end: arrow, bar, dot, triangle, or null' },
        startArrowhead: { type: 'string', description: 'Arrowhead style at start: arrow, bar, dot, triangle, or null' }
      },
      required: ['type', 'x', 'y']
    }
  },
  {
    name: 'update_element',
    description: 'Update an existing Excalidraw element',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        customData: CUSTOM_DATA,
        frame: { type: 'string', description: 'Frame name or id (see list_frames): positions become frame-relative.' },
        type: {
          type: 'string',
          enum: Object.values(EXCALIDRAW_ELEMENT_TYPES)
        },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        backgroundColor: { type: 'string' },
        strokeColor: { type: 'string' },
        strokeWidth: { type: 'number' },
        strokeStyle: { type: 'string' },
        roughness: { type: 'number' },
        opacity: { type: 'number' },
        text: { type: 'string' },
        fontSize: { type: 'number' },
        fontFamily: { type: ['string', 'number'], description: 'Font family: virgil/hand/handwritten (1), helvetica/sans/sans-serif (2), cascadia/mono/monospace (3), excalifont (5), nunito (6), lilita/lilita one (7), comic shanns/comic (8), or numeric ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'delete_element',
    description: 'Delete an Excalidraw element',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' }
      },
      required: ['id']
    }
  },
  {
    name: 'delete_elements',
    description: 'Delete several elements in one call, with the text labels bound to them and the arrows joined to them. Frames are not deleted here. To take back a diagram drawn by layout_diagram, delete all of its `ids`.',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'IDs of the elements to delete' } },
      required: ['ids']
    }
  },
  {
    name: 'move_elements',
    description: 'Move elements by dx, dy (canvas coordinates) together with their labels and groups (all of an outer group, as selecting one does). An arrow joined to a moved shape follows it; an arrow not joined to anything is moved too.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
        dx: { type: 'number', description: 'Horizontal distance (default 0)' },
        dy: { type: 'number', description: 'Vertical distance (default 0)' }
      },
      required: ['ids']
    }
  },
  {
    name: 'layout_diagram',
    description: 'Draw a whole diagram from a description of what it contains, without choosing any coordinates: the shapes are placed in layers, sized to their labels, and joined by right-angled arrows that go round the other shapes. Use it for flowcharts, architecture diagrams, ER diagrams, process flows and decision trees, and put what you want to say in nodes, edges and groups. For a sequence diagram set type "sequence": the nodes are the participants and the edges are the messages, drawn top to bottom in the order given, each attached to the lifelines of the two participants it joins (dashed for a reply); groups, kinds and direction do not apply. For a mind map set type "mindmap": the edges form a tree from a centre (the node nothing points at), drawn round it with a colour for each branch; a dashed edge draws what it leads to as planned (dashed outline); groups, direction and spacing do not apply. Node kinds: box (default), decision (diamond), terminator (start/end), database, note, and cards: table (title + rows of {name, value: type, marker: PK/FK}), step (title + rows like {name: "Reads", value: "orders"}, optional number) and json (title + a json value shown as text). A table edge can join a column: fromColumn and toColumn name a row of the tables, and every table of that diagram is then drawn with a shape for each row. Edges join node ids and can have a label and a solid, dashed or dotted style (solid for data relationships, dashed for what the code decides at run time). An ER relationship takes a cardinality at each end (one, zero-or-one, one-or-many, zero-or-many), drawn as crow\'s feet (an optional end is drawn as the plain one; Excalidraw has no zero). Groups draw a labelled zone around their nodes, and may hold other groups (C4-style boundaries: put the technology on its own line of a label, like "API\n[Container: Node.js]"). For a state machine use kinds state, start and end and label each edge with its transition (a state may have one edge to itself). For a UML class diagram use kind class (rows of {name, value: type, marker: visibility + - #}; a name with "(" is a method) and give an edge a relation: inheritance or implementation from the subtype to the supertype, composition or aggregation from the whole to its part; a dependency is a dashed edge. For swimlanes set type "swimlane": each group is a lane (a role or a system) across a flow that runs left to right. For a Gantt chart set type "gantt": the nodes are tasks with start and days, the edges finish-to-start dependencies and the groups sections; extract_diagram reads the dates from where the bars are, and update_diagram does not change one. What cannot be drawn (an edge to an unknown node, a repeated edge) is left out and listed in `warnings`. The reply gives each node\'s shape id and any layout problems found. Without x/y or a frame the diagram goes to the right of what is there. If an id is already on the canvas, a prefix is put in front of every id and returned as `idPrefix`.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['flow', 'sequence', 'mindmap', 'swimlane', 'gantt'], description: 'Default flow' },
        nodes: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Unique, letters digits . _ - only; edges and groups refer to it' },
              label: { type: 'string', description: 'A few words (default: the id). For a card, its title.' },
              kind: { type: 'string', enum: ['box', 'decision', 'terminator', 'database', 'queue', 'cloud', 'person', 'note', 'table', 'step', 'json', 'class', 'state', 'start', 'end'] },
              rows: { type: 'array', maxItems: 60, items: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' }, marker: { type: 'string' } }, required: ['name'] } },
              json: { description: 'For kind json: the value to show' },
              color: { type: 'string', enum: ['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray'] },
              number: { description: 'For kind step: its number' },
              start: { type: 'string', description: 'Gantt: first day, YYYY-MM-DD (default: when what it depends on has ended)' },
              days: { type: 'number', description: 'Gantt: calendar days it takes (default 1; 0 is a milestone)' },
              link: { type: 'string', description: 'Where Ctrl or Cmd and a click on the node goes: another node (id or label), a frame (its name) or an element id.' },
              evidence: EVIDENCE,
              description: DESCRIPTION
            },
            required: ['id']
          }
        },
        edges: { type: 'array', maxItems: 200, items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' }, style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] }, cardinality: CARDINALITY, relation: RELATION, ...COLUMNS, evidence: EVIDENCE }, required: ['from', 'to'] } },
        groups: { type: 'array', maxItems: 20, items: { type: 'object', properties: { id: { type: 'string', description: 'Give it an id to join an edge to the whole group (not to one of its own members)' }, label: { type: 'string' }, nodes: { type: 'array', items: { type: 'string' }, description: 'Node ids, or ids of other groups to draw them inside this one' }, color: { type: 'string', enum: ['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray'] } }, required: ['label', 'nodes'] } },
        direction: { type: 'string', enum: ['right', 'down'], description: 'Default down' },
        spacing: { type: 'number', minimum: 20, maximum: 200, description: 'Space between shapes, 20 to 200 (default 60; not for a mind map)' },
        idPrefix: { type: 'string', maxLength: 20, description: 'Put in front of every element id' },
        x: { type: 'number' },
        y: { type: 'number' },
        frame: { type: 'string', description: 'Draw on this frame (name or id); positions are relative to its top-left corner' }
      },
      required: ['nodes']
    }
  },
  {
    name: 'check_layout',
    description: 'Look for what makes the diagram hard to read, without drawing it: labels that do not fit their shape, shapes or text on top of each other, arrows passing through shapes, another arrow running through the label of an arrow, boxes far larger than their text, shapes too close, elements clipped by their frame, arrows joined to nothing. Each issue names the elements and what to do. Run it after drawing and fix what it reports. Sizes of text the browser has not measured are estimates. `unverified` counts the elements whose evidence is only inferred; it is not a layout problem.',
    inputSchema: {
      type: 'object',
      properties: { frame: { type: 'string', description: 'Check only this frame (name or id); default the whole canvas' } }
    }
  },
  {
    name: 'update_diagram',
    description: 'Change the diagram that is already on the canvas by saying what you want, without choosing any coordinates: add nodes and arrows, rename a node, recolour it, set the columns of a table, change an arrow\'s label or line, remove nodes or arrows. Other shapes do not move, except that what a table with more rows would cover moves down to make room. A new node is placed beside the node it connects to, in the direction the diagram flows, in the nearest free spot, and inside the group of the node it connects to (or the group you name); its arrows are routed round the other shapes. Nodes are named by id or by their label. Removal needs an explicit "remove", and what is removed is saved in a snapshot first (restore_snapshot undoes it). On a frame, a new arrow may also join a node on the frame to a node on another frame; that arrow is left out of both frames. The new shapes are selected on the open canvas. Use dryRun to see what it would do. To draw a whole new diagram use layout_diagram; to compare the canvas with a definition use diff_diagram. On a mind map a new node grows outward from its parent in the branch\'s colour, joined by a straight line, and a dashed edge draws it as planned.',
    inputSchema: {
      type: 'object',
      properties: {
        add: {
          type: 'object',
          properties: {
            nodes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', description: 'A new id: letters, digits, _ . -' }, label: { type: 'string' }, kind: { type: 'string', enum: ['box', 'decision', 'terminator', 'database', 'queue', 'cloud', 'person', 'note', 'table', 'step', 'json', 'class', 'state', 'start', 'end'] }, color: { type: 'string', enum: ['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray'] }, group: { type: 'string', description: 'The group (id or label) to put it in; by default the group of the nodes it connects to' }, rows: { type: 'array', items: { type: 'object' } }, json: {}, number: {}, link: { type: 'string', description: 'Where Ctrl or Cmd and a click on the new node goes: a node (id or label), a frame (its name) or an element id' }, evidence: EVIDENCE, description: DESCRIPTION }, required: ['id'] } },
            edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string', description: 'A node id or label (an existing node, or one added in this call)' }, to: { type: 'string' }, label: { type: 'string' }, style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] }, cardinality: CARDINALITY, relation: RELATION, ...COLUMNS, evidence: EVIDENCE }, required: ['from', 'to'] } }
          }
        },
        change: {
          type: 'object',
          properties: {
            nodes: { type: 'array', items: { type: 'object', properties: { node: { type: 'string', description: 'Node id or label' }, label: { type: 'string', description: 'The new label' }, color: { type: 'string', enum: ['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray'] }, rows: { type: 'array', items: { type: 'object' }, description: 'For a table: all its columns as they should be, in order ({name, value, marker} each). A column of the same name keeps its arrows; one left out is removed with its arrows.' }, link: { type: 'string', description: 'Where Ctrl or Cmd and a click on the node goes: another node (id or label), a frame (its name) or an element id. Empty takes the link away.' }, evidence: EVIDENCE, description: DESCRIPTION }, required: ['node'] } },
            edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, current: { type: 'string', description: 'The arrow\'s current label, only to tell apart several arrows between the same two nodes' }, label: { type: 'string', description: 'The new label' }, style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] }, evidence: EVIDENCE }, required: ['from', 'to'] } }
          }
        },
        remove: {
          type: 'object',
          properties: {
            nodes: { type: 'array', items: { type: 'string' }, description: 'Node ids or labels; their arrows go with them' },
            edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, current: { type: 'string' } }, required: ['from', 'to'] } }
          }
        },
        dryRun: { type: 'boolean', description: 'Only say what would be done' },
        frame: { type: 'string', description: 'Frame name or id: only this frame' }
      }
    }
  },
  {
    name: 'extract_diagram',
    description: 'Read the diagram on the canvas (or one frame) as its Intent: nodes with their labels and kinds, edges with their endpoints, labels and dashed or dotted style, the evidence each carries, groups, and loose notes. Connections come from the arrows\' real bindings, so an arrow that is not attached is reported and left out. Text written inside a shape (a class\'s members, an ER table\'s rows) is that node\'s body, and an arrowhead that is more than a plain arrow (inheritance, ER cardinality) is reported as heads on the edge. This also reads diagrams made by create_from_mermaid. Use it to see the structure behind the picture, or with format "mermaid" to get it as flowchart text. The node ids are those layout_diagram was given; on a canvas drawn by hand they are read from the shapes.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'string', description: 'Frame name or id: only this frame' },
        format: { type: 'string', enum: ['json', 'mermaid'], description: '"json" (default) or "mermaid" text (a flowchart, or a sequenceDiagram for a sequence diagram)' }
      }
    }
  },
  {
    name: 'diff_diagram',
    description: 'Compare a definition of what the diagram should say with what the canvas shows, and report what is missing, extra, changed (a label, a kind, solid or dashed), pointing the other way, or in the wrong group. The definition is nodes {id, label?, kind?}, edges {from, to, label?, style?} and groups {label, nodes}, or Mermaid flowchart text. Nodes are matched by id, then by label. It changes nothing; "same" is true when there is no difference.',
    inputSchema: {
      type: 'object',
      properties: {
        nodes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string' } }, required: ['id'] } },
        edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' }, style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] }, cardinality: CARDINALITY }, required: ['from', 'to'] } },
        groups: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, nodes: { type: 'array', items: { type: 'string' } } }, required: ['label', 'nodes'] } },
        mermaid: { type: 'string', description: 'A Mermaid flowchart or sequenceDiagram instead of nodes/edges/groups: nodes, edges, labels, dashed lines and subgraphs are read; styling is ignored' },
        frame: { type: 'string', description: 'Frame name or id: compare against this frame only' }
      }
    }
  },
  {
    name: 'route_arrows',
    description: 'Route arrows at right angles round the other shapes, and mark them elbowed so they stay routed when a shape they join is moved. Use it after a layout has changed, or to tidy curved or tangled connectors. With no ids it re-routes every elbowed arrow. An arrow needs a shape at each end; the reply lists any that were skipped and why.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Arrow ids (default: all elbowed arrows)' },
        trunk: { type: 'boolean', description: 'Arrows from one shape that leave together and branch off later: they are left lying on one another, not fanned apart, and are not reported as crossing. Give the ids of those arrows; routing them again without trunk fans them out.' }
      }
    }
  },
  {
    name: 'fit_to_text',
    description: 'Grow shapes so the text inside fits (a label that overflows its box). Never shrinks a shape; a shape whose label already fits is left alone. Arrows joined to it follow.',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['ids']
    }
  },
  {
    name: 'reorder_elements',
    description: 'Send elements to the back or the front of the stacking order, with their labels. Use it when a new background covers existing shapes or text.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
        to: { type: 'string', enum: ['back', 'front'] }
      },
      required: ['ids', 'to']
    }
  },
  {
    name: 'move_elements_to_frame',
    description: 'Put existing elements (with their labels and all of their groups) on a frame without moving them, like dragging them into it. The frame grows right and down to hold them; anything left of or above it stays outside, and the reply counts it. Elements that were on another frame leave it (counted as reassigned).',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
        frame: { type: 'string', description: 'Frame name or id (see list_frames)' }
      },
      required: ['ids', 'frame']
    }
  },
  {
    name: 'query_elements',
    description: 'Query Excalidraw elements with optional filters. A large canvas is read in pages: with limit, offset or fields the result is {total, offset, count, elements}; without them it is the plain list.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'Return at most this many elements' },
        offset: { type: 'integer', minimum: 0, description: 'Skip this many elements (for the next page)' },
        fields: { type: 'array', items: { type: 'string' }, description: 'Return only these properties of each element (id is always included), for example ["type","x","y","width","height"]' },
        frame: { type: 'string', description: 'Frame name or id (see list_frames): positions become frame-relative.' },
        type: {
          type: 'string',
          enum: Object.values(EXCALIDRAW_ELEMENT_TYPES)
        },
        filter: {
          type: 'object',
          additionalProperties: true
        },
        bbox: {
          type: 'object',
          description: 'Bounding box filter — only return elements whose origin (x, y) falls within the given coordinate range',
          properties: {
            x_min: { type: 'number' },
            x_max: { type: 'number' },
            y_min: { type: 'number' },
            y_max: { type: 'number' }
          }
        }
      }
    }
  },
  {
    name: 'get_resource',
    description: 'Get an Excalidraw resource',
    inputSchema: {
      type: 'object',
      properties: {
        resource: { 
          type: 'string', 
          enum: ['scene', 'library', 'theme', 'elements'] 
        }
      },
      required: ['resource']
    }
  },
  {
    name: 'create_container',
    description: 'Draw a titled zone round shapes that are already on the canvas: a dashed backdrop with a title, grouped with the shapes so that moving the zone moves them. The shapes stay as they are, so an arrow can still be joined to one of them directly. Use it for a nested diagram (a service and its parts). All the shapes must be on one frame.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'The shapes to put inside' },
        title: { type: 'string', description: 'The title, at the top left of the zone' },
        padding: { type: 'number', description: 'Room between the shapes and the edge of the zone (default 24)' },
        color: { type: 'string', enum: COLOR_NAMES, description: 'The zone colour (default gray)' }
      },
      required: ['ids', 'title']
    }
  },
  {
    name: 'group_elements',
    description: 'Group multiple elements together',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: { 
          type: 'array',
          items: { type: 'string' }
        }
      },
      required: ['elementIds']
    }
  },
  {
    name: 'ungroup_elements',
    description: 'Ungroup a group of elements',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string' }
      },
      required: ['groupId']
    }
  },
  {
    name: 'align_elements',
    description: 'Align elements to a specific position',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: { 
          type: 'array',
          items: { type: 'string' }
        },
        alignment: { 
          type: 'string', 
          enum: ['left', 'center', 'right', 'top', 'middle', 'bottom'] 
        }
      },
      required: ['elementIds', 'alignment']
    }
  },
  {
    name: 'distribute_elements',
    description: 'Distribute elements evenly',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: { 
          type: 'array',
          items: { type: 'string' }
        },
        direction: { 
          type: 'string', 
          enum: ['horizontal', 'vertical'] 
        }
      },
      required: ['elementIds', 'direction']
    }
  },
  {
    name: 'lock_elements',
    description: 'Lock elements to prevent modification',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: { 
          type: 'array',
          items: { type: 'string' }
        }
      },
      required: ['elementIds']
    }
  },
  {
    name: 'unlock_elements',
    description: 'Unlock elements to allow modification',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: { 
          type: 'array',
          items: { type: 'string' }
        }
      },
      required: ['elementIds']
    }
  },
  {
    name: 'create_from_mermaid',
    description: 'Convert a Mermaid diagram (flowchart, sequence, state, class, ER, ...) to Excalidraw elements and add them to the canvas. Runs in the canvas server; no browser tab is required.',
    inputSchema: {
      type: 'object',
      properties: {
        mermaidDiagram: {
          type: 'string',
          description: 'The Mermaid diagram definition (e.g., "graph TD; A-->B; B-->C;")'
        },
        config: {
          type: 'object',
          description: 'Optional Mermaid configuration',
          properties: {
            elbow: {
              description: 'Draw edges as elbow arrows: true for all, or per diagram type',
              oneOf: [
                { type: 'boolean' },
                {
                  type: 'object',
                  properties: {
                    flowchart: { type: 'boolean' },
                    state: { type: 'boolean' }
                  }
                }
              ]
            },
            themeVariables: {
              type: 'object',
              properties: {
                fontSize: { type: 'string', description: 'Pixel size from 8px to 72px, e.g. "20px"' }
              }
            },
            maxEdges: { type: 'integer', minimum: 1, maximum: 1000 },
            maxTextSize: { type: 'integer', minimum: 1, maximum: 100000 }
          }
        }
      },
      required: ['mermaidDiagram']
    }
  },
  {
    name: 'batch_create_elements',
    description: 'Create multiple Excalidraw elements at once. For arrows, use startElementId/endElementId to bind arrows to shapes — Excalidraw auto-routes to element edges. Assign custom id to shapes so arrows can reference them.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'string', description: 'Frame name or id (see list_frames): positions become frame-relative and the frame grows to hold the new shapes.' },
        elements: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Custom element ID. Arrows can reference this via startElementId/endElementId.' },
              type: {
                type: 'string',
                enum: Object.values(EXCALIDRAW_ELEMENT_TYPES)
              },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              backgroundColor: { type: 'string' },
              strokeColor: { type: 'string' },
              strokeWidth: { type: 'number' },
              strokeStyle: { type: 'string', description: 'Stroke style: solid, dashed, dotted' },
              roughness: { type: 'number' },
              opacity: { type: 'number' },
              text: { type: 'string', description: 'On a shape or arrow: its label, drawn inside it, centered and moving with it. For free-standing text use type text.' },
              fontSize: { type: 'number' },
              fontFamily: { type: ['string', 'number'], description: 'Font family: virgil/hand/handwritten (1), helvetica/sans/sans-serif (2), cascadia/mono/monospace (3), excalifont (5), nunito (6), lilita/lilita one (7), comic shanns/comic (8), or numeric ID' },
              elbowed: { type: 'boolean', description: 'For arrows between two shapes (startElementId and endElementId): run at right angles round the other shapes instead of a straight line. Re-route later with route_arrows.' },
              customData: CUSTOM_DATA,
              startElementId: { type: 'string', description: 'For arrows: ID of element to bind arrow start to' },
              endElementId: { type: 'string', description: 'For arrows: ID of element to bind arrow end to' },
              endArrowhead: { type: 'string', description: 'Arrowhead style at end: arrow, bar, dot, triangle, or null' },
              startArrowhead: { type: 'string', description: 'Arrowhead style at start: arrow, bar, dot, triangle, or null' }
            },
            required: ['type', 'x', 'y']
          }
        }
      },
      required: ['elements']
    }
  },
  {
    name: 'get_element',
    description: 'Get a single Excalidraw element by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The element ID' },
        frame: { type: 'string', description: 'Frame name or id (see list_frames): the position is returned frame-relative.' }
      },
      required: ['id']
    }
  },
  {
    name: 'get_selection',
    description: 'Get the IDs of currently selected elements on the canvas',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'clear_canvas',
    description: 'Clear all elements from the canvas',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'export_scene',
    description: 'Export the current canvas to .excalidraw JSON format. Optionally write to a file; a path ending in .md is written in the Obsidian Excalidraw plugin format (.excalidraw.md).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Optional file path to write the scene to (.excalidraw for raw JSON, .excalidraw.md for the Obsidian Excalidraw plugin format). Over HTTP MCP only if the server allows it.'
        }
      }
    }
  },
  {
    name: 'import_scene',
    description: 'Import elements and image files from .excalidraw JSON, Obsidian .excalidraw.md, a PNG with an embedded Excalidraw scene, or raw JSON data',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Path to a .excalidraw JSON, Obsidian .excalidraw.md, or embedded-scene PNG file (such as .excalidraw.png). Over HTTP MCP only if the server allows it.'
        },
        data: {
          type: 'string',
          description: 'Raw .excalidraw JSON string (alternative to filePath)'
        },
        mode: {
          type: 'string',
          enum: ['replace', 'merge'],
          description: '"replace" clears canvas first, "merge" appends to existing elements'
        }
      },
      required: ['mode']
    }
  },
  {
    name: 'export_to_image',
    description: 'Export the current canvas to a PNG or SVG image. Renders headless in the canvas server (no browser tab needed); SVGs embed fonts. Set embedScene: true for a PNG that is also editable in Excalidraw.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['png', 'svg'],
          description: 'Image format'
        },
        filePath: {
          type: 'string',
          description: 'Optional file path to save the image (.png or .svg, matching format). Over HTTP MCP only if the server allows it.'
        },
        ...IMAGE_RENDER_PROPERTIES
      },
      required: ['format']
    }
  },
  {
    name: 'duplicate_elements',
    description: 'Copy elements with a configurable offset. The text labels and groups of the elements come along, and what pointed between the originals (label to shape, arrow to shape) points between the copies. Returns the new ids. With frame, the copies are put on that frame.',
    inputSchema: {
      type: 'object',
      properties: {
        elementIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs of elements to duplicate'
        },
        offsetX: { type: 'number', description: 'Horizontal offset (default: 20)' },
        offsetY: { type: 'number', description: 'Vertical offset (default: 20)' },
        frame: { type: 'string', description: 'Put the copies on this frame (name or id); it grows to hold them. Positions are canvas coordinates plus the offset.' }
      },
      required: ['elementIds']
    }
  },
  {
    name: 'snapshot_scene',
    description: 'Save a named snapshot of the current canvas state for later restoration',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name for this snapshot'
        }
      },
      required: ['name']
    }
  },
  {
    name: 'restore_snapshot',
    description: 'Restore the canvas from a previously saved named snapshot',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name of the snapshot to restore'
        }
      },
      required: ['name']
    }
  },
  {
    name: 'describe_scene',
    description: 'Get an AI-readable description of the current canvas: element types, positions, connections, labels, spatial layout, and bounding box. Use this to understand what is on the canvas before making changes. With frame, describe only that frame, frame-relative.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'string', description: 'Frame name or id (see list_frames)' }
      }
    }
  },
  {
    name: 'get_canvas_screenshot',
    description: 'Render the current canvas to a PNG and return it as an image. Renders headless in the canvas server (no browser tab needed). Use this to visually verify what the diagram looks like.',
    inputSchema: {
      type: 'object',
      properties: {
        ...IMAGE_RENDER_PROPERTIES
      }
    }
  },
  {
    name: 'read_diagram_guide',
    description: 'Returns a comprehensive design guide for creating beautiful Excalidraw diagrams: color palette, sizing rules, layout patterns, arrow binding best practices, diagram templates, and anti-patterns. Call this before creating diagrams to produce professional results.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'export_to_excalidraw_url',
    description: 'Export the current canvas to a shareable excalidraw.com URL. The diagram is encrypted and uploaded; anyone with the URL can view it. Returns the shareable link.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'submit_feedback',
    description: 'Write up the user\'s feedback on daigram for sending: use it when they want to report a problem, a suggestion or what worked. Write the text from their experience: what worked, what did not (with the steps to reproduce it), and what would help; keep their diagrams and private details out unless they say to put them in. Versions, platform and renderers are added for you. This sends nothing: it saves a copy (not over HTTP MCP) and returns a GitHub issue link with the text filled in, which you give to the user to open, read and send.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The feedback, in Markdown' },
        title: { type: 'string', description: 'A short title (default: the first line)' },
        diagnostics: { type: 'boolean', description: 'Add the versions and platform (default true)' }
      },
      required: ['text']
    }
  },
  {
    name: 'list_frames',
    description: 'List the canvas frames in order: id, name, position (1 = first), canvasX/canvasY (canvas coordinates, for orientation only), size, shape count, open comments, and any frames it overlaps. Tools that take a frame use positions relative to its top-left corner (0, 0, never negative); the others use canvas coordinates. Work one frame at a time on a large canvas.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'add_frame',
    description: 'Add a frame last in the frame order, in free space to the right of the existing content. With around, the frame is fitted around those elements (and their labels and groups) and they are put on it, without moving.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique frame name: a short label, at most 24 characters (it is listed in the side panel)' },
        width: { type: 'number', exclusiveMinimum: 0, description: 'Default 1600' },
        height: { type: 'number', exclusiveMinimum: 0, description: 'Default 1000' },
        around: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Element ids to wrap; width and height are then taken from them' },
        padding: { type: 'number', minimum: 0, description: 'Space between the elements and the frame edge when using around (default 40)' }
      },
      required: ['name']
    }
  },
  {
    name: 'reorder_frame',
    description: 'Change a frame\'s order only (position 1 = first). No frame or shape moves.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'string', description: 'Frame name or id' },
        position: { type: 'integer', minimum: 1, description: 'New 1-based position' }
      },
      required: ['frame', 'position']
    }
  },
  {
    name: 'list_comments',
    description: 'List the comments the user left on the canvas, each with its thread and the element it is on. Use status "open" to find what still needs doing.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'resolved'], description: 'Default: all' },
        frame: { type: 'string', description: 'Only comments inside this frame (name or id)' }
      }
    }
  },
  {
    name: 'add_comment',
    description: 'Leave a comment, for example to ask the user a question. Anchor it to an element, or to a canvas point.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        elementId: { type: 'string', description: 'Element the comment sits on' },
        x: { type: 'number', description: 'Canvas x, with y, when there is no element' },
        y: { type: 'number' }
      },
      required: ['text']
    }
  },
  {
    name: 'reply_to_comment',
    description: 'Add a reply to a comment thread.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, text: { type: 'string' } },
      required: ['id', 'text']
    }
  },
  {
    name: 'resolve_comments',
    description: 'Mark comments resolved after acting on them; one call can resolve several. The note says what changed.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
        note: { type: 'string', description: 'What changed' }
      },
      required: ['ids']
    }
  },
  {
    name: 'reopen_comment',
    description: 'Reopen a resolved comment.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'set_viewport',
    description: 'Control the canvas viewport (camera). Auto-fit all elements, zoom-to-fit a subset of elements, center on a specific element, or set zoom/scroll directly. Requires the canvas frontend open in a browser.',
    inputSchema: {
      type: 'object',
      properties: {
        scrollToContent: {
          type: 'boolean',
          description: 'Auto-fit all elements in view (zoom-to-fit)'
        },
        scrollToElementIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Zoom-to-fit the bounding box of one or more elements by ID; every ID must exist'
        },
        viewportZoomFactor: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 1,
          description: 'Optional fit-to-viewport zoom factor in the range (0, 1] for scrollToContent or scrollToElementIds; lower values leave more padding'
        },
        scrollToElementId: {
          type: 'string',
          description: 'Center the view on a specific element by ID'
        },
        zoom: {
          type: 'number',
          description: 'Zoom level (0.1–10, where 1 = 100%)'
        },
        offsetX: {
          type: 'number',
          description: 'Horizontal scroll offset'
        },
        offsetY: {
          type: 'number',
          description: 'Vertical scroll offset'
        }
      }
    }
  }
];
