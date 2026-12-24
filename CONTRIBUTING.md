# Contributing

Issues and pull requests are welcome. For anything larger than a fix, open an issue first so we can agree on the shape.

- Run `npm run type-check` (and `npm run type-check:frontend` for the page) and the checks that touch your change (`npm run test:*`) before opening a pull request.
- The browser tests need `npx playwright install chromium` once, then `npm run test:canvas`.
- After editing `skills/daigram-skill`, run `npm run sync:skills`.
- Keep changes small and focused; explain the why in the pull request, not in code comments.

## Testing

The browser tests are Chromium tests that build the app and start an isolated localhost server. They
cover frame reload/reconnect, mixed scenes, failed-load sync protection, stale
responses, clearing/deletion, Mermaid imports, SVG export, dropped images, and
text measurement after fonts load. They refuse to reuse an existing server; set
`CANVAS_TEST_PORT` if port 51910 is occupied.

The MCP stdio wire test:

Drives `dist/index.js` with raw JSON-RPC frames and checks both protocol eras:
`server/discover`, tool calls sent without any handshake, refusal of unsupported
protocol revisions and malformed `_meta` envelopes, and the legacy `initialize`
path.

```bash
npm run test:mcp
```

To try a tool by hand with MCP Inspector:

List tools:
```bash
npx @modelcontextprotocol/inspector --cli \
  -e EXPRESS_SERVER_URL=http://127.0.0.1:3000 \
  -e ENABLE_CANVAS_SYNC=true -- \
  node dist/index.js --method tools/list
```

Create a rectangle:
```bash
npx @modelcontextprotocol/inspector --cli \
  -e EXPRESS_SERVER_URL=http://127.0.0.1:3000 \
  -e ENABLE_CANVAS_SYNC=true -- \
  node dist/index.js --method tools/call --tool-name create_element \
  --tool-arg type=rectangle --tool-arg x=100 --tool-arg y=100 \
  --tool-arg width=300 --tool-arg height=200
```

## License of contributions

By contributing you confirm that you wrote the change or have the right to submit it, that it is licensed under the
AGPL-3.0-only like the rest of the project, and that you also grant the maintainer the right to license it under other
terms (for example in a hosted or commercial edition). This is more than the usual sign-off: it is a license grant to the
maintainer. Say that you agree with a `Signed-off-by:` line on your commits (`git commit -s`).
