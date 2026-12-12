import fs from 'fs';
import os from 'os';
import path from 'path';
import { getHealth } from './canvas-client.js';
import { issuesUrl, packageVersion, versionMismatch } from './version.js';

// A GitHub issue link carries its text in the URL, which stops being accepted a little past 8000 characters.
const MAX_URL_BODY = 5500;

export interface Feedback {
  title: string;
  /** What the person will read and send: their text and the diagnostics. */
  body: string;
  /** A copy kept on this machine, or undefined when none could be written. */
  savedTo?: string;
  issueUrl?: string;
  /** Whether the link carries only the start of the body (the whole of it is in the saved copy). */
  truncated: boolean;
}

/** What helps to reproduce a report: versions, platform and renderers. Never anything from the diagram. */
async function diagnostics(): Promise<string> {
  const cli = packageVersion();
  const lines = [`- daigram CLI: ${cli}`, `- platform: ${process.platform} ${process.arch}, Node ${process.version}`];
  try {
    const health = await getHealth(1500);
    lines.splice(1, 0, `- daigram server: ${health.version ?? 'older than 0.4.0 (no version reported)'}`);
    if (health.renderers) lines.push(`- renderers: headless ${health.renderers.node ? 'yes' : 'no'}, browser tabs ${health.renderers.browser}`);
    lines.push(`- canvas saved to disk: ${health.durable_state_enabled ? 'yes' : 'no'}`);
    const mismatch = versionMismatch(cli, health.version, health.durable_state_enabled);
    if (mismatch) lines.push(`- versions differ: ${mismatch}`);
  } catch {
    lines.push('- daigram server: not running here');
  }
  return `## Diagnostics\n\n${lines.join('\n')}`;
}

const firstLine = (text: string): string => text.split('\n').find(line => line.trim())?.replace(/^#+\s*/, '').trim().slice(0, 80) ?? 'Feedback';

/**
 * Writes a report up for sending: the text, the diagnostics, a copy on this machine and a GitHub issue link with both filled
 * in. Nothing is sent: the person opens the link, reads it and decides.
 */
export async function prepareFeedback(text: string, title?: string, { diagnose = true }: { diagnose?: boolean } = {}): Promise<Feedback> {
  const heading = title?.trim() || firstLine(text);
  const body = `${text.trim()}${diagnose ? `\n\n${await diagnostics()}` : ''}\n`;

  let savedTo: string | undefined;
  try {
    const dir = path.join(os.homedir(), '.daigram', 'feedback');
    fs.mkdirSync(dir, { recursive: true });
    savedTo = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
    fs.writeFileSync(savedTo, `# ${heading}\n\n${body}`);
  } catch {
    savedTo = undefined;
  }

  const base = issuesUrl();
  if (!base) return { title: heading, body, savedTo, truncated: false };
  const fits = encodeURIComponent(body).length <= MAX_URL_BODY;
  const shown = fits ? body : `${body.slice(0, Math.floor(MAX_URL_BODY / 4))}\n\n[…cut: the whole report is in ${savedTo ?? 'the saved copy'}; paste it here]\n`;
  return { title: heading, body, savedTo, truncated: !fits, issueUrl: `${base}/new?title=${encodeURIComponent(heading)}&body=${encodeURIComponent(shown)}` };
}
