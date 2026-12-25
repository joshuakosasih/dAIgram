# CLI, MCP tools and the agent skill

## Agent skill

The skill at `skills/daigram-skill/` teaches agents the full workflow — layout planning, the screenshot-verify-fix quality loop, arrow routing, anti-patterns, snapshots, and file I/O. It works through the CLI (preferred, zero setup), MCP tools (if configured), or raw REST — in that order.

```bash
npx -y daigram install-skill --dir <skills-root>
```

The command copies the bundled `daigram-skill/` directory into `<skills-root>/daigram-skill`. Let your agent choose whether that root should be project-level or global. Re-running `install-skill` upgrades in place — it replaces the target directory, so files removed upstream don't linger.

Where the skill shines:

- **Diagrams as code artifacts**: export `.excalidraw` files into the repo, commit them, re-import + refine when the architecture changes.
- **Obsidian vaults**: export with a `.excalidraw.md` extension and the file opens natively in the [Obsidian Excalidraw plugin](https://github.com/zsviczian/obsidian-excalidraw-plugin) — no compatibility-mode warning, block references and sync work; `import` reads both plain and lz-string-compressed vault files back.
- **Self-verifying diagrams**: the agent screenshots its own work and fixes truncation/overlap before calling it done.
- **No-MCP environments**: CI jobs, plain shells, and frameworks get the same capabilities through the CLI.

`--target claude|codex` installs for one of them, and `--print-source` shows where the bundled skill is. An older `excalidraw-skill` folder is left as it is: remove it by hand.

## CLI

```bash
# draw something
echo '[
  {"id":"api","type":"rectangle","x":100,"y":100,"width":160,"height":80,"text":"API Server","backgroundColor":"#a5d8ff"},
  {"id":"db","type":"rectangle","x":400,"y":100,"width":160,"height":80,"text":"Database","backgroundColor":"#99e9f2"},
  {"type":"arrow","x":0,"y":0,"startElementId":"api","endElementId":"db","text":"SQL"}
]' | npx -y daigram add

# let your agent see its work
npx -y daigram describe
npx -y daigram screenshot --out diagram.png
```

`npx -y daigram <command>` or (after `npm i -g daigram`) `daigram <command>`.

Conventions: JSON results on stdout — except `describe` (plain text by design) and raw-content output when `--out` is omitted (`export` prints the scene JSON, `screenshot --format svg` prints SVG). Diagnostics on stderr. Exit codes: `0` ok, `1` error, `2` usage, `3` canvas unreachable, `4` browser tab required (only `screenshot --renderer browser`). Canvas URL from `EXPRESS_SERVER_URL` or `--url`; `--canvas <id>` (or `CANVAS_ID`) picks the canvas, `main` by default. Canvas-driving commands auto-start the server; `status` only reports current state. Explicit `start` overrides the `DAIGRAM_NO_AUTOSTART=1` opt-out (it's user intent, not auto-start).

| Command | Description |
|---------|-------------|
| `start` / `stop` / `status` | Manage the canvas server (detached; `stop` identity-checks the live server via `/health` before signaling). `status` shows the CLI's and the server's version, and warns when they differ (a server left running across an upgrade): every command warns once on stderr, with what to do |
| `add [file\|-]` | Batch-create elements from a JSON array (file or stdin); `--one '{...}'` for a single element |
| `apply [file\|-]` | One-call multi-op patch: `{"create":[...],"update":[{"id":"a","set":{...}}],"delete":["id"]}` |
| `get <id>` / `delete <id...>` | Read / remove elements |
| `update <id> --set '{...}'` | Update an element |
| `query` | `--type`, `--bbox x0,y0,x1,y1`, `--filter k=v` (typed, nested keys), `--filter-json '{...}'` |
| `selection` | Current canvas selection: `selectedElementIds` and `count` |
| `describe` | AI-readable scene summary (plain text) |
| `screenshot` | Render the canvas headless (no browser tab): `--out f.png\|f.svg`, `--format png\|svg`, `--scale 1-4`, `--dark`, `--padding N`, `--no-background`, `--ids a,b`, `--frame <id>`, `--no-embed-fonts`, `--embed-scene` (editable PNG), `--watermark TEXT`; `--renderer browser` uses an open tab instead |
| `render [file\|-]` | Render a `.excalidraw` / `.excalidraw.md` / embedded-scene PNG file to PNG/SVG offline — no canvas server, same flags as `screenshot` |
| `edit <file.excalidraw.png> [--no-open]` | Edit a picture that carries its scene (`--embed-scene`, or Excalidraw's own export): it opens on a new canvas and each change is saved back into the same PNG until Ctrl+C. A PNG without a scene is refused, the file is replaced whole or not at all, and the file as it was is kept in `~/.daigram/backups`. The picture is drawn anew by daigram with the background, theme and scale it had (a picture whose look cannot be told is refused). A canvas a tab is still open on is kept |
| `export [--out f.excalidraw] [--format json\|obsidian]` / `import [file\|-] [--replace]` | Scene file I/O — a `.md` out path writes Obsidian's `.excalidraw.md` format; `import` also reads PNGs with embedded scenes; over HTTP, `POST /api/import` takes the file as the body (`image/png` for a picture, JSON for a scene; `?mode=replace` swaps the canvas's elements, the default adds) and answers with `origin` (`{canvas, frame?}`) when the picture says which canvas it was exported from; `GET /api/canvases` lists each canvas's `uid` |
| `layout [diagram.json\|-]` | Draw a diagram from nodes, edges and groups, placed and joined for you (see [Layout](diagrams.md#layout)) |
| `update-diagram` | Add, rename, recolour and remove nodes and arrows on a drawn diagram, and set a table's columns |
| `extract` / `diff` | Read the diagram back as JSON or Mermaid; compare a definition with the canvas |
| `compare <snapshot\|file.excalidraw>` | What changed between two diagrams, as a list and as two marked pictures |
| `check` / `evidence check` | Report what makes the diagram hard to read; check cited quotes against the files |
| `mermaid [file\|-]` | Mermaid → canvas, converted headless in the server (no browser tab) |
| `canvases list\|create\|rename\|duplicate\|delete` | Manage canvases (see [Canvases](canvas.md#canvases)) |
| `snapshot save\|list\|restore <name>` | Named snapshots; Clear Canvas and a replace also keep the last three scenes they discarded as `auto-…` snapshots |
| `comment list\|add\|reply\|resolve\|reopen\|delete` | Read and answer comments pinned on the canvas |
| `ai ask <message> [--frame <name>]` | Ask a model to edit the canvas (see [Built-in AI](ai.md)) |
| `frame list\|add\|reorder\|delete` | The canvas's frames. `reorder <name\|id> <position>` changes frame order only (1 = first) and moves nothing. `list` and `add` report `canvasX`/`canvasY` in canvas coordinates; `--frame <name\|id>` on `add`, `apply`, `update`, `get`, `query`, `describe`, `screenshot` and `comment list` is relative to the frame's top-left corner, which is (0, 0) |
| `arrange align\|distribute\|group\|ungroup\|lock\|unlock\|duplicate` | Layout ops (`--ids a,b,c`, `--to left\|horizontal\|...`) |
| `share` | Encrypted upload → shareable URL (excalidraw.com by default; configurable self-hosted target) |
| `clear --yes` | Wipe the canvas |
| `feedback [report.md\|-] [--title <text>]` | Prepare feedback to send: your text plus versions and platform, a copy saved in `~/.daigram/feedback`, and a GitHub issue link with it filled in. Nothing is sent; an agent can do this for you (`submit_feedback`) |
| `install-skill [--dir <skills-root>] [--target all\|claude\|codex\|<folder>]` | Install the portable agent skill (default: Claude Code and Codex) |

Labels and arrow bindings use the agent-friendly format everywhere in the CLI: `"text"` on any shape, `"startElementId"`/`"endElementId"` on arrows — normalization is automatic. For a native frame, add a `"type":"frame"` element with a `"name"` and set `"frameId"` on its children.

## MCP tools

| Category | Tools |
|---|---|
| **Element CRUD** | `create_element`, `get_element`, `update_element`, `delete_element`, `delete_elements`, `query_elements` (`limit`, `offset`, `fields` to page), `batch_create_elements`, `duplicate_elements` (true copy: labels, groups and links between the copies) |
| **Layout** | `layout_diagram`, `align_elements`, `distribute_elements`, `move_elements`, `reorder_elements` (stacking order), `fit_to_text` (grow shapes to their labels), `route_arrows` (right-angled connectors round other shapes; `trunk` leaves arrows that leave a shape together lying on one another), `create_container` (a titled zone round shapes, grouped with them), `group_elements`, `ungroup_elements`, `lock_elements`, `unlock_elements` |
| **Scene Awareness** | `describe_scene`, `check_layout` (labels that do not fit, overlaps, arrows through shapes, labels struck out by arrows, arrows that join one shape and cross, arrows whose binding the shape does not confirm, ends left behind or buried in a shape, cramped or oversized shapes, clipping), `update_diagram` (add, rename, recolour and remove nodes and arrows on a drawn diagram, and set a table's columns; other shapes do not move), `extract_diagram` (the diagram's nodes, edges and groups read back from the canvas, as JSON or Mermaid), `diff_diagram` (compare a definition, as JSON or Mermaid, with the canvas: missing, extra, changed, reversed), `get_canvas_screenshot`, `get_selection` |
| **File I/O** | `export_scene`, `import_scene`, `export_to_image`, `export_to_excalidraw_url`, `create_from_mermaid` |
| **State Management** | `clear_canvas`, `snapshot_scene`, `restore_snapshot` |
| **Frames** | `list_frames`, `add_frame` (`around` wraps existing elements), `move_elements_to_frame`, `reorder_frame`; `frame` on `describe_scene`, `batch_create_elements`, `update_element`, `get_element` and `query_elements` |
| **Comments** | `list_comments`, `add_comment`, `reply_to_comment`, `resolve_comments`, `reopen_comment` |
| **Viewport** | `set_viewport` |
| **Design Guide** | `read_diagram_guide` |
| **Resources** | `get_resource` |

`get_selection` / CLI `selection` return `selectedElementIds` and `count`. Select elements in an open canvas tab first; among connected tabs, the last selection change wins. With no selection, the list is empty. Selection is not persisted, even in durable mode.

MCP file paths must stay inside `DAIGRAM_EXPORT_DIR` after symlink resolution; broken symlinks are refused. `export_scene` accepts `.excalidraw`, `.json` and `.md`; `import_scene` also accepts embedded-scene `.png`; `export_to_image` accepts `.png` or `.svg` matching its format. These restrictions do not apply to CLI file I/O. Over HTTP MCP, `filePath` is refused unless the server has `DAIGRAM_MCP_HTTP_FILES=1`, because all canvases of a server share that directory.

Full schemas are discoverable via `tools/list` or in [the cheatsheet](../skills/daigram-skill/references/cheatsheet.md).

Viewport group focus can tune framing with `viewportZoomFactor`:

```json
{
  "scrollToElementIds": ["id1", "id2", "id3"],
  "viewportZoomFactor": 0.85
}
```

`scrollToElementIds` zooms to fit every requested element, while `scrollToElementId` centers one element without changing the current zoom. Specify only one viewport mode per request. `viewportZoomFactor` accepts values greater than 0 and at most 1.
