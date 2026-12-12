import fs from 'fs';
import { fileURLToPath } from 'url';

// Single source of truth for the package version (MCP server metadata,
// CLI --version): read package.json so it can never drift from npm again.
function readPackage(): { version?: string; bugs?: { url?: string } } {
  try {
    return JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf-8'));
  } catch {
    return {};
  }
}

export const packageVersion = (): string => readPackage().version ?? 'unknown';

/** Where problems with daigram are reported (the `bugs` URL of package.json). */
export const issuesUrl = (): string | undefined => readPackage().bugs?.url;

// Negative when `a` is the older version.
const compare = (a: string, b: string): number => {
  const [x, y] = [a, b].map(v => v.split('.').map(n => parseInt(n, 10) || 0));
  return (x!.map((n, i) => n - (y![i] ?? 0)).find(d => d !== 0)) ?? 0;
};

/**
 * What a client should say when the server it found is not the version it is: null when they match. The server and the CLI
 * are installed separately, so a server left running across an upgrade keeps answering with the old code.
 */
export function versionMismatch(client: string, server: string | undefined, durable = false): string | null {
  if (server === client) return null;
  const restart = durable ? 'The canvas is saved to disk, so a restart keeps it.' : 'The canvas is only in memory: export it first (`daigram export`), a restart empties it.';
  if (!server) return `This is daigram ${client}, but the server running here is older and does not report its version. Restart it to get ${client}: \`daigram stop\`, then \`daigram start\`. ${restart}`;
  return compare(server, client) < 0
    ? `The server running here is daigram ${server}, older than this CLI (${client}): it may lack newer commands. Restart it: \`daigram stop\`, then \`daigram start\`. ${restart}`
    : `The server running here is daigram ${server}, newer than this CLI (${client}): update the CLI (\`npm install -g daigram@latest\`, or use npx daigram@latest).`;
}
