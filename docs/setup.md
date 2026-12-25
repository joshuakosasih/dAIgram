# Setup and configuration

## How it works

Under the hood there are two processes, one product:

- **Canvas server**: Excalidraw web UI + REST API + WebSocket real-time sync (default `http://127.0.0.1:3000`)
- **A thin front-end of your choice**: the CLI, the MCP stdio server, or raw HTTP — all drive the same canvas

The canvas server starts itself: canvas-driving CLI commands (and the MCP server on launch) auto-spawn it if nothing is listening. `status` only inspects the current server state. Set `DAIGRAM_NO_AUTOSTART=1` to opt out.

## MCP clients

It speaks MCP `2026-07-28` (`server/discover`, per-request `_meta` envelope, tool calls without a handshake) and stays compatible with 2025-era clients that open with `initialize`.

The MCP server runs over stdio (or over HTTP at `/mcp`, see below). The simplest config is `npx` — no clone, no absolute paths, and the canvas auto-starts. If your MCP client and canvas are on different machines, start with [Remote canvas and HTTP-only MCP clients](#remote-canvas-and-http-only-mcp-clients).

### Claude Desktop

Config location:
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

**npx (recommended)**
```json
{
  "mcpServers": {
    "daigram": {
      "command": "npx",
      "args": ["-y", "daigram"]
    }
  }
}
```

**Local (node)**
```json
{
  "mcpServers": {
    "daigram": {
      "command": "node",
      "args": ["/absolute/path/to/daigram/dist/index.js"],
      "env": {
        "EXPRESS_SERVER_URL": "http://127.0.0.1:3000",
        "ENABLE_CANVAS_SYNC": "true"
      }
    }
  }
}
```

**Docker**
```json
{
  "mcpServers": {
    "daigram": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-e", "EXPRESS_SERVER_URL=http://host.docker.internal:3000",
        "-e", "ENABLE_CANVAS_SYNC=true",
        "daigram-mcp:latest"
      ]
    }
  }
}
```

### Claude Code

**npx (recommended)**
```bash
claude mcp add daigram --scope user -- npx -y daigram
```

> Tip: for coding agents, the skill + CLI often beats MCP config entirely — let the agent pick its skill root, then run `npx -y daigram install-skill --dir <skills-root>`.

**Local (node)** - User-level (available across all projects):
```bash
claude mcp add daigram --scope user \
  -e EXPRESS_SERVER_URL=http://127.0.0.1:3000 \
  -e ENABLE_CANVAS_SYNC=true \
  -- node /absolute/path/to/daigram/dist/index.js
```

**Docker**
```bash
claude mcp add daigram --scope user \
  -- docker run -i --rm \
  -e EXPRESS_SERVER_URL=http://host.docker.internal:3000 \
  -e ENABLE_CANVAS_SYNC=true \
  daigram-mcp:latest
```

**Manage servers:**
```bash
claude mcp list              # List configured servers
claude mcp remove daigram # Remove a server
```

### Cursor

Config location: `.cursor/mcp.json` in your project root (or `~/.cursor/mcp.json` for global config)

**npx (recommended)**
```json
{
  "mcpServers": {
    "daigram": {
      "command": "npx",
      "args": ["-y", "daigram"]
    }
  }
}
```

**Docker**
```json
{
  "mcpServers": {
    "daigram": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-e", "EXPRESS_SERVER_URL=http://host.docker.internal:3000",
        "-e", "ENABLE_CANVAS_SYNC=true",
        "daigram-mcp:latest"
      ]
    }
  }
}
```

### Codex CLI

**npx (recommended)**
```bash
codex mcp add daigram -- npx -y daigram
```

**Docker**
```bash
codex mcp add daigram \
  -- docker run -i --rm \
  -e EXPRESS_SERVER_URL=http://host.docker.internal:3000 \
  -e ENABLE_CANVAS_SYNC=true \
  daigram-mcp:latest
```

**Manage servers:**
```bash
codex mcp list              # List configured servers
codex mcp remove daigram # Remove a server
```

### OpenCode

Config location: `~/.config/opencode/opencode.json` or project-level `opencode.json`

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "daigram": {
      "type": "local",
      "command": ["npx", "-y", "daigram"],
      "enabled": true
    }
  }
}
```

### Antigravity (Google)

Config location: `~/.gemini/antigravity/mcp_config.json`

```json
{
  "mcpServers": {
    "daigram": {
      "command": "npx",
      "args": ["-y", "daigram"]
    }
  }
}
```

### Notes

- **Docker networking**: Use `host.docker.internal` to reach the canvas server running on your host machine. On Linux, you may need `--add-host=host.docker.internal:host-gateway` or use `172.17.0.1`. The Docker MCP image sets `DAIGRAM_NO_AUTOSTART=1` (it has no frontend build) — run the canvas as its own container.
- **Canvas persistence**: By default, elements and named snapshots are held in memory and are lost on server restart. Set `DAIGRAM_DATA_DIR` for restart recovery of elements, server-known image files, and named snapshots (see [Durable canvas state](#durable-canvas-state)). Use `export` to save a standalone `.excalidraw` file; taking a snapshot alone does not provide restart recovery in the default in-memory mode.

## Environment variables

The `AI_*` variables are listed in [Built-in AI](ai.md).

| Variable | Description | Default |
|----------|-------------|---------|
| `EXPRESS_SERVER_URL` | URL of the canvas server | `http://127.0.0.1:3000` |
| `CANVAS_ID` | Canvas the CLI and the MCP server work on (`--canvas` for the CLI) | `main` |
| `ENABLE_CANVAS_SYNC` | Enable real-time canvas sync | `true` |
| `DAIGRAM_NO_AUTOSTART` | Set `1` to disable canvas auto-start | (unset) |
| `DAIGRAM_HEADERS` | JSON object of extra HTTP headers sent on every request to the canvas server, e.g. `{"Authorization":"Bearer <secret>"}`. For a canvas behind a reverse proxy that expects a header. See [Extra Request Headers](#extra-request-headers) | (unset) |
| `DAIGRAM_EXPORT_DIR` | Directory MCP file tools may read and write (symlinks resolved; `.excalidraw`, `.json`, `.md`, `.png`, `.svg` files only) | current working dir |
| `DAIGRAM_RENDER_MAX_DIM` | Largest side of a PNG export, in pixels | `8192` |
| `DAIGRAM_PNG_WORKER_TIMEOUT_MS` | Timeout for the isolated PNG rasterizer, in milliseconds | `120000` |
| `DAIGRAM_DATA_DIR` | Optional local durable-state directory | (unset; in-memory) |
| `DAIGRAM_MCP_HTTP_FILES` | `1` lets MCP over HTTP use `filePath` (shared by all canvases) | off |
| `DAIGRAM_WATERMARK` | A line added under exported PNG and SVG pictures. One export can set its own or none (the **Watermark** field in Export & share, `--watermark`, `watermark` on `POST /api/export/image`); a read-only request cannot. Excalidraw's own copy-as-picture shortcuts do not add it | (none) |
| `DAIGRAM_EVIDENCE_URL` | Where the page opens the source of evidence: a URL with `{file}`, `{start}`, `{end}`, `{commit}` | (none) |
| `DAIGRAM_FEEDBACK_URL` | Where the Feedback dialog's **Send** posts a report (see [Menus](canvas.md#menus)) | (none: no Send button) |
| `DAIGRAM_TUTORIAL` | `off` skips the Tutorial canvas of a first start | (on) |
| `DAIGRAM_SHARE_UPLOAD_URL` | Where `share` uploads the encrypted scene (an excalidraw-json `POST` endpoint) | `https://json.excalidraw.com/api/v2/post/` |
| `DAIGRAM_SHARE_BASE_URL` | Excalidraw app that share links open in | `https://excalidraw.com` |
| `PORT` / `HOST` | Canvas server bind address | `3000` / `127.0.0.1` |
| `ALLOWED_ORIGINS` | Comma-separated extra origins allowed to call the canvas API from a browser | none |
| `LOG_LEVEL` | Log verbosity (`error`, `warn`, `info`, `debug`) | `info` |
| `LOG_FILE_PATH` | Log file location | `~/Library/Logs/excalidraw-mcp.log` (macOS), `$XDG_STATE_HOME/excalidraw-mcp/excalidraw.log` (Linux), `%LOCALAPPDATA%\Excalidraw-MCP\excalidraw.log` (Windows) |

## Extra request headers

If the canvas sits behind a reverse proxy that expects a header, set `DAIGRAM_HEADERS` to a JSON object. The CLI and MCP server add these headers to every canvas API request:

```bash
export EXPRESS_SERVER_URL=https://canvas.example.com
export DAIGRAM_HEADERS='{"Authorization":"Bearer <secret>"}'
```

- The headers are **not** sent on the `/health` identity probe, so the proxy must serve `/health` without requiring them; otherwise the CLI reports a foreign service.
- They are refused over plain `http://` to a non-local host (set `DAIGRAM_ALLOW_INSECURE_HEADERS=1` on a trusted network, e.g. `http://host.docker.internal`).
- Redirects are not followed while they are set, so the headers cannot leak to another host. Point `EXPRESS_SERVER_URL` at the final URL.
- Hop-by-hop headers (`Host`, `Content-Length`, `Connection`, ...) cannot be set. Invalid configuration fails at once (the MCP server exits at startup) with a message that never echoes header values.

## Security

The canvas server binds `127.0.0.1` only by default. If you expose it on a network interface (`HOST=0.0.0.0`), put network-level access controls in front — the API has no built-in authentication.

### Cross-site protection

Any website you visit can send requests to `localhost`, and a WebSocket ignores CORS. The `/api` routes and the WebSocket therefore refuse browser requests that come from another site (`Sec-Fetch-Site`), carry a foreign `Origin`, or, on a loopback bind, use a Host name other than `localhost`, `127.0.0.1` or `[::1]` (DNS rebinding). The canvas page, the CLI and curl are unaffected. To let another web app call the API, list its origin in `ALLOWED_ORIGINS`. On a non-loopback bind (`HOST=0.0.0.0`, Docker) the Host name check is skipped, so put authentication in front. For `npm run dev`, no setting is needed: the Vite proxy keeps the page's own origin.

### Read-only requests

A request with the header `X-Daigram-Read-Only` (any value) may only look. A reverse proxy adds it, on the WebSocket upgrade too, to let someone view a canvas without changing it. The page opens in view mode and follows edits live; pan, zoom, frames, links, saving and image export work. Every other request is refused, including comments, snapshots, the list of canvases, MCP and the AI chat, and comments are not sent to the page.

The header only restricts; a request without it has full access. So the proxy must add it to every such visitor's request, and must also restrict what core does not:

- **Which canvas.** Any canvas can be read by its address, and every path without `/c/<id>` (a WebSocket on any path included) is the main canvas. To show one canvas, pass only `/c/<id>` (page and WebSocket), `/c/<id>/api/{mode,elements,files,evidence,export/image}`, `/api/nav` and `/assets/*`.
- **What is on it.** A viewer gets every element with its `customData` (evidence, quotes) and links, and `DAIGRAM_EVIDENCE_URL`.
- **Load.** An image export costs server CPU and memory: rate-limit `export/image`, and limit connections. A viewer that falls more than 16 MB behind in reading is disconnected.

## Remote canvas and HTTP-only MCP clients

There are two separate connections:

- **MCP client ↔ MCP process:** an MCP client that supports local commands launches the stdio MCP process and owns its stdin/stdout.
- **MCP process ↔ canvas:** `EXPRESS_SERVER_URL` points to the canvas server's REST API. The browser UI uses a WebSocket on that same server and port.

The canvas server also serves MCP over HTTP (stateless Streamable HTTP, no `/sse`), so a client that connects by URL needs no local process: `/mcp` works on the main canvas and `/c/<id>/mcp` on that canvas. For example `claude mcp add --transport http daigram http://127.0.0.1:3000/mcp`. The endpoint has the same cross-site protection as `/api`, and the tools call the canvas server at `EXPRESS_SERVER_URL`, so that must point at the server itself (the default does, on the default port). File paths (`filePath`) are off over HTTP: all canvases of a server share one directory, so set `DAIGRAM_MCP_HTTP_FILES=1` only where every caller may see every canvas. Inline data still works.

To keep a remote canvas on its default loopback-only binding, run the MCP process on your workstation and tunnel the canvas port to that machine:

```bash
# Keep this running. The remote canvas remains bound to remote 127.0.0.1:3000.
ssh -N -L 13000:127.0.0.1:3000 user@canvas-host
```

Then configure the local MCP process against the local end of the tunnel. The URL port must match the first port in the SSH command:

```json
{
  "mcpServers": {
    "daigram": {
      "command": "npx",
      "args": ["-y", "daigram"],
      "env": {
        "EXPRESS_SERVER_URL": "http://127.0.0.1:13000",
        "DAIGRAM_NO_AUTOSTART": "1"
      }
    }
  }
}
```

Start the tunnel before the MCP client and leave it open while tools run. In this example the MCP process and browser run on the workstation, so both can use `http://127.0.0.1:13000`; the WebSocket also follows the page's host and port. `127.0.0.1` always means the machine or container running that process. If the MCP process runs in a container, the workstation's loopback tunnel is not that container's loopback: run the tunnel in the same network namespace as the MCP process, or configure a canvas address that is reachable from the container and protect any listener exposed beyond loopback.

A client that accepts only HTTP connects to `/mcp`; one that needs the older `/sse` transport needs a bridge.

As a direct-LAN alternative, run the canvas process with an explicit non-loopback bind, for example from a built source checkout: `HOST=0.0.0.0 PORT=3000 node dist/server.js`. Then set the MCP process's `EXPRESS_SERVER_URL` to `http://canvas-host:3000`. The canvas container already binds `HOST=0.0.0.0`, and Compose publishes `3000:3000`; scope that port mapping or bind it to a trusted interface when possible. The CLI `start` command only auto-starts a loopback canvas, so it is not the way to create this LAN listener. The source default remains `HOST=127.0.0.1`.

Direct LAN access exposes the canvas REST and WebSocket APIs without authentication; the cross-site check does not replace it. Restrict that port to a trusted network/VPN with firewall or network-level access controls; do not expose it to the public internet.

## Durable canvas state

Set `DAIGRAM_DATA_DIR` to recover elements, server-known image files, and named snapshots after a canvas-server restart. From a source checkout after `npm run build`:

```bash
DAIGRAM_DATA_DIR=/absolute/private/canvas-data \
  node dist/bin.js start
```

When the variable is unset, behavior and API semantics remain in-memory and no durable-state directory is created. When enabled, the directory contains a versioned `canvas-state-v1.json` checkpoint, a `blobs/` directory, and a runtime `canvas-state.lock/` ownership directory. Image payloads are stored once as immutable file-id blobs at a path-safe SHA-256 of each file ID; checkpoints record a separate content SHA-256 and contain references only. A new blob is flushed and atomically published before any checkpoint is allowed to reference it. Each accepted mutation flushes a temporary checkpoint and atomically renames it before the server broadcasts or acknowledges the mutation. Serialization recursively sorts object keys, preserves scene stacking order, and stores file and named-snapshot metadata in stable ID/name order. Invalid JSON, unsupported schemas, non-regular checkpoint paths, missing blobs, and blob-integrity failures stop startup rather than replacing recoverable state with an empty scene.

Two REST rules are stricter in durable mode, and both return `409`: upload an image's file (`POST /api/files`) before the element that references it, and never re-upload a file ID with different content. The canvas tab and `import` already work this way.

If the checkpoint has already been renamed into place but the final directory flush fails, the request fails without a success broadcast and further mutations are refused until restart. The published scene stays in memory so it agrees with the file on disk; the failed request may appear in the recovered scene. On Windows, Node.js does not provide directory fsync, so the store flushes file contents and uses atomic publication without claiming the same directory durability barrier.

The data-directory lock grants one process exclusive ownership of that durable state, including when servers use different ports. It stores one token-specific owner file so stale-lock reclamation cannot delete a newer owner's evidence. The existing pidfile has a separate job: it identifies a listening process for `start` / `stop` lifecycle commands. Local filesystems and one writer are supported; network filesystems, shared multi-writer access, automatic blob garbage collection, databases, and cloud persistence are out of scope.

> **Privacy:** durable state contains the diagram and embedded image payloads. Keep the directory outside repositories and shared folders, restrict its permissions, and mount it as a private writable volume when using containers.

## From source

Needs Node 20.3 or newer.

```bash
npm ci
npm run build
PORT=3000 npm run canvas          # canvas server (terminal 1)
node dist/index.js                # MCP server over stdio (terminal 2, usually launched by your MCP client)
node dist/bin.js status           # or drive the CLI straight from the build
```

## Docker

Docker canvas server (run these from the repository root):
```bash
docker build -f Dockerfile.canvas -t daigram-canvas .
docker run -d -p 3000:3000 --name daigram-canvas daigram-canvas:latest
```

MCP server image: build it with `docker build -t daigram-mcp .`, then use `daigram-mcp:latest` (stdio; point `EXPRESS_SERVER_URL` at the canvas container).

## Share links

`share` encrypts the scene locally with AES-GCM before uploading; the decryption key is only in the URL fragment, which excalidraw.com's server never sees. Anyone you give the full link to can view the diagram.

### Can share links point at a self-hosted Excalidraw?

Yes. Set `DAIGRAM_SHARE_UPLOAD_URL` to your storage backend's scene endpoint and `DAIGRAM_SHARE_BASE_URL` to your Excalidraw app. Any backend that speaks the excalidraw-json API works, for example [alswl/excalidraw-storage-backend](https://github.com/alswl/excalidraw-storage-backend), whose endpoint is `<storage>/api/v2/scenes/`:

```bash
DAIGRAM_SHARE_UPLOAD_URL=https://draw.example.com/api/v2/scenes/ \
DAIGRAM_SHARE_BASE_URL=https://draw.example.com \
  npx -y daigram share
```

Your app must load `#json=` links from that same backend (for the alswl fork: `VITE_APP_BACKEND_V2_GET_URL`).

## Troubleshooting

- **CLI exit code 3** (canvas unreachable): the server is not running for an inspecting command such as `status`, auto-start is disabled (`DAIGRAM_NO_AUTOSTART=1`), or `EXPRESS_SERVER_URL` points at a non-loopback host. Run `start` explicitly or fix the env.
- **CLI exit code 4** (browser required): only `screenshot --renderer browser` needs an open tab — open `http://127.0.0.1:3000` in a browser and retry, or drop `--renderer browser` to render headless.
- **Headless PNG shows boxes instead of CJK/emoji text**: the bundled fonts cover Latin scripts; for other scripts resvg falls back to the machine's fonts (a warning is printed). Install a CJK font on the machine running the canvas server.
- **Canvas not updating**: confirm `EXPRESS_SERVER_URL` points at the running canvas server (`status` shows the URL in use).
- **Something else looks wrong**: the server log has the details; its location is in [Environment Variables](#environment-variables) (`LOG_FILE_PATH`).
