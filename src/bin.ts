#!/usr/bin/env node

// The single bin entry:
//
//   no arguments  -> MCP stdio server
//   <subcommand>  -> CLI
//
// IMPORTANT: never statically import ./index.js or ./server.js here.
// index.js evaluates the whole MCP module graph, and server.js used to start
// the Express canvas server on import — the CLI must only ever reach the
// canvas by spawning dist/server.js as a child process (see core/spawn.ts).

// Disable colors to prevent ANSI color codes from breaking JSON parsing
process.env.NODE_DISABLE_COLORS = '1';
process.env.NO_COLOR = '1';

const argv = process.argv.slice(2);

// Global --url and --canvas flags: they must land in the environment before any
// core module (which reads EXPRESS_SERVER_URL and CANVAS_ID at import time) is loaded.
function usageError(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function takeFlag(name: string, variable: string): void {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const inline = token.startsWith(`--${name}=`);
    if (token !== `--${name}` && !inline) continue;
    const value = inline ? token.slice(name.length + 3) : argv[i + 1];
    if (!value) usageError(`--${name} needs a value`);
    process.env[variable] = value;
    argv.splice(i, inline ? 1 : 2);
    return;
  }
}
takeFlag('url', 'EXPRESS_SERVER_URL');
takeFlag('canvas', 'CANVAS_ID');

const { isCanvasId, invalidCanvasIdMessage } = await import('./core/canvas-id.js');
const canvasId = process.env.CANVAS_ID?.trim();
if (canvasId && !isCanvasId(canvasId)) {
  usageError(invalidCanvasIdMessage(canvasId));
}

if (argv.length === 0) {
  // MCP mode: stdout belongs to the JSON-RPC transport from here on
  const { runServer } = await import('./index.js');
  await runServer();
} else {
  const { runCli } = await import('./cli/run.js');
  await runCli(argv);
}

export {};
