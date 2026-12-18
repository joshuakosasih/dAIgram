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

// Read once, when the process starts: one that outlives an upgrade of the package still runs the code it loaded, and must say so.
const loaded = readPackage().version ?? 'unknown';
export const packageVersion = (): string => loaded;

/** Where problems with daigram are reported (the `bugs` URL of package.json). */
export const issuesUrl = (): string | undefined => readPackage().bugs?.url;

const parse = (version: string): { numbers: number[]; pre: string } => {
  const [main = '', ...rest] = version.split('+')[0]!.split('-'); // build metadata (+abc) is not part of the order
  return { numbers: main.split('.').map(n => parseInt(n, 10) || 0), pre: rest.join('-') };
};

// Negative when `a` is the older version. A pre-release (0.4.0-beta.1) is older than its release (0.4.0).
const compare = (a: string, b: string): number => {
  const [x, y] = [parse(a), parse(b)];
  const numeric = x.numbers.map((n, i) => n - (y.numbers[i] ?? 0)).find(d => d !== 0);
  if (numeric) return numeric;
  if (x.pre === y.pre) return 0;
  if (!x.pre || !y.pre) return !x.pre ? 1 : -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }); // beta.10 is after beta.2
};

/**
 * What a client should say when the server it found is not the version it is: null when they match. The server and the CLI
 * are installed separately, so a server left running across an upgrade keeps answering with the old code.
 */
export function versionMismatch(client: string, server: string | undefined, durable = false): string | null {
  if (server === client || (server && compare(server, client) === 0)) return null;
  const restart = durable ? 'The canvas is saved to disk, so a restart keeps it.' : 'The canvas is only in memory: export it first (`daigram export`), a restart empties it.';
  if (!server) return `This is daigram ${client}, but the server running here is older and does not report its version. Restart it to get ${client}: \`daigram stop\`, then \`daigram start\`. ${restart}`;
  return compare(server, client) < 0
    ? `The server running here is daigram ${server}, older than this CLI (${client}): it may lack newer commands. Restart it: \`daigram stop\`, then \`daigram start\`. ${restart}`
    : `The server running here is daigram ${server}, newer than this CLI (${client}): update the CLI (\`npm install -g daigram@latest\`, or use npx daigram@latest).`;
}
