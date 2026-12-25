import fs from 'fs';
import os from 'os';
import path from 'path';
import { getHealth, type HealthStatus } from './canvas-client.js';
import { issuesUrl, packageVersion, versionMismatch } from './version.js';

// A GitHub issue link carries its text in the URL, which stops being accepted a little past 8000 characters.
const MAX_URL = 7000;
const MAX_TITLE = 120;

export interface Feedback {
  title: string;
  /** What the person will read and send: their text and the diagnostics. */
  body: string;
  /** A copy kept on this machine: absent for reports from the page or HTTP MCP, and when none could be written. */
  savedTo?: string;
  issueUrl?: string;
  /** Whether the link carries only the start of the body. */
  truncated: boolean;
}

/** The canvas server writing its own report: it knows its health without asking over HTTP, and which browser is in front. */
export interface FeedbackSource {
  health: HealthStatus;
  browser?: string;
}

/** What helps to reproduce a report: versions, platform and renderers. Never anything from the diagram. */
async function diagnostics(source?: FeedbackSource): Promise<string> {
  const cli = packageVersion();
  const lines = source ? [] : [`- daigram CLI: ${cli}`];
  try {
    const health = source?.health ?? await getHealth(1500);
    lines.push(`- daigram server: ${health.version ?? 'older than 0.4.0 (no version reported)'}`, `- platform: ${process.platform} ${process.arch}, Node ${process.version}`);
    if (health.renderers) lines.push(`- renderers: headless ${health.renderers.node ? 'yes' : 'no'}, browser tabs ${health.renderers.browser}`);
    lines.push(`- canvas saved to disk: ${health.durable_state_enabled ? 'yes' : 'no'}`);
    const mismatch = versionMismatch(cli, health.version, health.durable_state_enabled);
    if (mismatch) lines.push(`- versions differ: ${mismatch}`);
  } catch {
    lines.push(`- platform: ${process.platform} ${process.arch}, Node ${process.version}`, '- daigram server: not running here');
  }
  if (source?.browser) lines.push(`- browser: ${source.browser}`);
  return `## Diagnostics\n\n${lines.join('\n')}`;
}

// A lone half of an emoji (from a cut or a bad paste) cannot be URI-encoded: it becomes the replacement character.
const wellFormed = (text: string): string => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
const clip = (text: string, characters: number): string => Array.from(text).slice(0, characters).join('');
const firstLine = (text: string): string => clip(text.split('\n').find(line => line.trim())?.replace(/^#+\s*/, '').trim() ?? 'Feedback', 80);

// The longest start of `body` that, in the link, leaves the whole of it within MAX_URL.
function fitInLink(prefix: string, body: string): string {
  const characters = Array.from(body);
  const fits = (n: number): boolean => prefix.length + encodeURIComponent(characters.slice(0, n).join('')).length <= MAX_URL;
  let [lo, hi] = [0, characters.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid; else hi = mid - 1;
  }
  return characters.slice(0, lo).join('');
}

// The copy is named by its time; two in the same millisecond must not overwrite each other.
function saveCopy(dir: string, content: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (let n = 0; ; n++) {
    const file = path.join(dir, n ? `${stamp}-${n}.md` : `${stamp}.md`);
    try {
      fs.writeFileSync(file, content, { flag: 'wx' });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/**
 * Writes a report up for sending: the text, the diagnostics, a copy on this machine and a GitHub issue link with both filled
 * in. Nothing is sent: the person opens the link, reads it and decides. With a `source` no copy is written: the page shows
 * the whole report, and the server may be another machine than the person's, asked any number of times.
 */
export async function prepareFeedback(text: string, title?: string, { diagnose = true, source, save = !source }: { diagnose?: boolean; source?: FeedbackSource; save?: boolean } = {}): Promise<Feedback> {
  const clean = wellFormed(text);
  const heading = wellFormed(clip(title?.trim() || firstLine(clean), MAX_TITLE));
  const body = `${clean.trim()}${diagnose ? `\n\n${await diagnostics(source)}` : ''}\n`;

  let savedTo: string | undefined;
  if (save) {
    try {
      const dir = path.join(os.homedir(), '.daigram', 'feedback');
      fs.mkdirSync(dir, { recursive: true });
      savedTo = saveCopy(dir, `# ${heading}\n\n${body}`);
    } catch {
      savedTo = undefined;
    }
  }

  const base = issuesUrl();
  if (!base) return { title: heading, body, savedTo, truncated: false };
  // The link goes into a public issue: the saved copy is named from the home directory, not by its path.
  const where = savedTo ? `~/.daigram/feedback/${path.basename(savedTo)}` : undefined;
  const prefix = `${base}/new?title=${encodeURIComponent(heading)}&body=`;
  const whole = prefix.length + encodeURIComponent(body).length <= MAX_URL;
  const note = source
    ? '\n\n[…cut: copy the whole report from the Feedback dialog and paste it here]\n'
    : `\n\n[…cut: ${where ? `the whole report is in ${where}; paste it here` : 'paste the whole report here'}]\n`;
  const shown = whole ? body : `${fitInLink(prefix + encodeURIComponent(note), body)}${note}`;
  return { title: heading, body, savedTo, truncated: !whole, issueUrl: `${prefix}${encodeURIComponent(shown)}` };
}
