# daigram

[![NPM Version](https://img.shields.io/npm/v/daigram)](https://www.npmjs.com/package/daigram)
[![License](https://img.shields.io/badge/license-AGPL--3.0--only%20AND%20MIT-blue.svg)](LICENSE)

**A whiteboard you and your AI agent share.** Ask for a diagram, then drag a box, leave a comment or ask for a change. Your agent sees what you did and works from there, so the diagram stays yours to edit instead of being generated again.

![A diagram on the daigram canvas with a comment pinned to one box](docs/canvas.png)

It runs on your machine, draws with [Excalidraw](https://excalidraw.com), and needs no account or API key. Say it "diagram" without the middle syllable: /ˈdaɪ.ɡræm/.

## Get started

You need Node.js 20.3 or newer. Paste this into your coding agent:

```text
Install daigram so you can draw diagrams for me:
1. Run: npx -y daigram install-skill --dir <your skills directory>
2. Read the installed daigram-skill/SKILL.md.
3. Run: npx -y daigram start, and tell me to open http://127.0.0.1:3000
4. Draw two connected boxes, take a screenshot and show me.
```

Or do it yourself:

```bash
npx -y daigram install-skill                    # Claude Code and Codex
npx -y daigram start                            # then open http://127.0.0.1:3000
claude mcp add daigram -- npx -y daigram        # or connect over MCP instead
```

Claude Desktop, Cursor, OpenCode and other MCP clients: see [setup](docs/setup.md#mcp-clients).

## What you can do

**Describe a diagram instead of positioning it.** Give nodes and edges and daigram places and joins them: flowcharts and architecture with groups, sequence diagrams, ER diagrams with crow's feet, tables, mind maps, state machines and UML classes. Mermaid imports too. ([Diagrams](docs/diagrams.md))

```bash
echo '{"nodes":[{"id":"api","label":"API"},{"id":"db","label":"Postgres","kind":"database"}],
       "edges":[{"from":"api","to":"db","label":"SQL"}]}' | npx -y daigram layout
```

**Change it without redrawing it.** Add, rename or remove parts and everything else stays where you put it. Compare the canvas with an earlier version and get the differences coloured.

**Let the agent check its own work.** It screenshots the canvas and runs a layout check for overlaps, clipped labels and arrows through boxes.

**Talk on the canvas.** Pin comments to shapes and ask your agent to resolve them, or use the [built-in AI chat](docs/ai.md) with your own model, including turning a picture of a diagram into an editable one.

**Say where a box came from.** A shape or arrow can cite a file, lines and a quote; a command checks the quotes still match, and you can set it up so a click opens the source.

**Keep diagrams with your code.** Export `.excalidraw`, SVG, PNG or an Obsidian note. A PNG can carry its own scene, so `daigram edit picture.excalidraw.png` changes it in place.

**Organise bigger work.** Several canvases, frames, links that jump from a box to a detail view, and a layout that works on a phone. ([The canvas](docs/canvas.md))

## Documentation

- [The canvas](docs/canvas.md): canvases, frames, comments, phones, embedding
- [Diagrams](docs/diagrams.md): layout, tables, links, comparing, evidence, rendering
- [CLI, MCP tools and the agent skill](docs/cli.md)
- [Built-in AI](docs/ai.md)
- [Setup and configuration](docs/setup.md): MCP clients, environment variables, security, Docker

## Good to know

- The canvas is kept in memory unless you set `DAIGRAM_DATA_DIR`.
- The server listens on `127.0.0.1` only and has no sign-in. Read [security](docs/setup.md#security) before exposing it.
- Nothing leaves your machine unless you use `share` or the built-in AI.

## Contributing and licence

[Issues](https://github.com/joshuakosasih/dAIgram/issues) and pull requests are welcome; see [CONTRIBUTING](CONTRIBUTING.md) and [SECURITY](SECURITY.md). If daigram helps you, a star helps others find it.

daigram grew out of [mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw) 2.2.0 by [yctimlin](https://github.com/yctimlin), which stays under its [MIT licence](LICENSE-MIT). Changes and additions here are [AGPL-3.0-only](LICENSE) (see [NOTICE](NOTICE)). Not affiliated with the Excalidraw team.
