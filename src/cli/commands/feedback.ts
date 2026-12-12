import { parseArgs } from '../args.js';
import { printJson, readTextInput } from '../util.js';
import { prepareFeedback } from '../../core/feedback.js';

// Prepares a report to send: the same as the submit_feedback tool. Nothing is sent from here.
export async function feedback(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { title: { takesValue: true }, 'no-diagnostics': { takesValue: false } });
  const text = await readTextInput(positionals[0], 'feedback');
  const result = await prepareFeedback(text, typeof flags.title === 'string' ? flags.title : undefined, { diagnose: !flags['no-diagnostics'] });
  printJson({
    ...result,
    next: result.issueUrl
      ? `Nothing has been sent. Open issueUrl to read the report and send it as a GitHub issue${result.truncated ? ' (the link carries only the start; paste the saved copy)' : ''}.`
      : 'Nothing has been sent. Copy body into an issue at the project\'s repository.'
  });
}
