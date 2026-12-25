# The canvas

## Canvases

One server holds several canvases, each with its own scene, comments, snapshots and frames. A first start also makes a **Tutorial** canvas that teaches the editor with its own parts (linked frames, a comment, a subtext, the Library). Delete it like any canvas: it is made only on the first start with a data directory (every start without one), and `DAIGRAM_TUTORIAL=off` skips it.

The page for a canvas is `/c/<id>`, its API is `/c/<id>/api/...` and its WebSocket is `/c/<id>`; without the prefix you get the canvas `main`. `GET /api/canvases` lists them, `POST /api/canvases {name}` creates one (the id is a slug of the name), `PUT /api/canvases/<id> {name}` renames, `POST /api/canvases/<id>/duplicate {name?}` copies the scene and comments (not snapshots), and `DELETE /api/canvases/<id>` removes one. A removed canvas is moved to `canvases/.trash/` in the data directory, not deleted; `main` cannot be removed. With `DAIGRAM_DATA_DIR`, `main` stays in the directory itself and the others sit in `canvases/<id>/`.

The CLI and the MCP server work on one canvas at a time: `--canvas <id>` or `CANVAS_ID`.

## Menus

In the page, the **File** menu in the header holds Open file, Save to file, Export & share (a previewed picture of the whole canvas, a frame or the selection, drawn by the server so it names its canvas and frame; the whole canvas can also be saved as one picture per frame in a zip), Find on canvas, Help and Clear canvas (Excalidraw's own hamburger is hidden), and **Settings** next to it holds the theme and Focus; **Feedback** (under More on a narrow screen) takes what you write, shows the exact report and gives a GitHub issue link to open, so nothing is sent without you reading it (as `feedback` does in the CLI, but the server keeps no copy); with `DAIGRAM_FEEDBACK_URL` set it also has a **Send** button, where the page POSTs `{title, body}` as JSON to that URL (a path on the same site, or an address that allows this origin with CORS) and takes any 2xx as received, showing `error` from the answer otherwise; **Canvases** in the header opens a side panel to switch (without reloading the page; Back and Forward work), create, rename, duplicate and delete canvases.

## Frames

Every top-level frame is listed under its canvas in the side panel (the **Canvases** button; it starts open). A click scrolls and zooms to the frame, with a short glide, and the current one is highlighted as you pan. Drag a frame in the list to reorder it: the order is stored on the frames and has nothing to do with where they sit, so moving a frame moves no row and moving a row moves no frame. Another canvas's row opens (▸) to show its frames, and a click goes to that canvas and frame. **+ Frame** (at the end of the frame list) adds a 1600x1000 frame after the last one, in free space; **Make frame from selection** (next to it) wraps the selected shapes in a frame; double-click a frame in the list to rename it; its ⋯ menu (or right-click) fits the frame to its shapes or deletes it with its shapes after a confirmation (Excalidraw's own Delete key removes only the frame). A row shows how many open comments are inside its frame, and **Focus on the current frame** (Settings) dims everything outside it. Selecting a frame or adding one sets the page's `#frame=<name>` link, and opening a link with `#frame=<name or id>` scrolls to that frame once the scene has loaded. A link to a frame that was renamed or deleted is ignored.

Agents work one frame at a time: `frame list`, `describe`, `add`, `apply`, `update`, `get` and `query` with `--frame <name>`, `screenshot --frame <name>` and `frame reorder <name> <position>` (frame order only). With `--frame`, every position the agent reads or writes is relative to the frame's top-left corner, which is (0, 0) and never negative; `add`, `apply` and `update` grow the frame right and down to hold shapes you add, move or resize, because a frame clips what lies outside it. (Stored coordinates are still canvas coordinates, as in Excalidraw.) Shapes may also sit on no frame. Frames sync, undo and export like any other shape; only the frame order is stored beyond them.

Several tabs, and agents, can work on one canvas at once. A tab saves only what it changed and takes in everyone else's changes around its unsaved ones. Two changes to one element are settled by the element's version (the other properties are not merged), and an edit beats a deletion. Clearing the canvas, restoring a snapshot and replacing it by import (or `batch` with `replace`) discard what tabs had not saved yet; replacing it through `/api/elements/sync` with `{elements}` keeps their unsaved edits.

Updates from the CLI or an agent are held while you drag, draw or edit text, and applied in order when you finish. An unfinished multi-point line or an open text box holds them until you finish it, with no time limit; only queued viewport and export requests are dropped after 10 seconds.

## Snapping

Shapes you move, draw or resize line up with the others (**Snap to objects** in Settings, or Alt/Option+S; hold Ctrl or Cmd to do the opposite for one drag). **Snap to grid** (Ctrl or Cmd+') is the alternative. The choice is remembered in the browser.

## Comments

Ctrl+right-click (Cmd+right-click on a Mac) the canvas to leave a comment on that point, or on the element under it; the pin follows the element when it moves. A plain right-click is Excalidraw's own menu; **Right-click to comment** (Settings) swaps the two. Ctrl or Cmd with a left click follows the link of an element. Click a pin for its thread, where you reply, resolve, reopen or delete. The Comments button lists them all and copies a ready prompt for your agent.

The agent works through `daigram comment list --open`, which gives each thread with the element it is on, then `comment resolve <id>... --note "<what changed>"`. It can also `add` a question and `reply`. Resolving several at once is one call.

Comments sit beside the scene: not in exports, snapshots or undo, and Clear Canvas leaves them. They persist with `DAIGRAM_DATA_DIR`. REST is `/api/comments`, and the [MCP tools](cli.md#mcp-tools) do the same as the CLI (except `delete`, which stays in the UI and CLI); touch devices cannot add one from the canvas.

## On a phone

Below 700 px wide the header is one slim row (☰ canvases, connection dot, Edit, Comments, Chat, ⋯ for Save now, Clear canvas and site links). The canvases panel slides over the canvas, and Chat and Comments rise from the bottom and leave the top of the canvas in view. On a touch screen the canvas starts **locked**: you can pan, zoom, read, comment and chat, and a stray touch cannot move a shape, and tapping does not select one. **Edit** unlocks the drawing tools and **Done** locks it again; the choice is kept while you switch canvases. Touch devices are locked in either orientation (a phone turned sideways gets the wide header with the same Edit/Done button), and Clear Canvas is off while locked.

## Embedding

A host in front of the server can answer `GET /api/nav` with `{links:[{label,href,group?}]}` (site-relative links): the header shows them next to the title, a link with `group: "file"` goes in the File menu instead, and one with `group: "export"` becomes a tab of the **Export & share** dialog that shows the page there (given `?canvas=<id>`, `?frame=<name>` when a frame is chosen, and `?embed=1`). The same answer may carry `name`, shown instead of daigram in the header and the tab, and `signIn`, a site-relative page that signs a person in again: when a save or an image upload is refused with 401, or the connection drops and the server then answers 401, the page says the person is signed out and links there (without `signIn` it offers a reload). The server itself returns none of these.
