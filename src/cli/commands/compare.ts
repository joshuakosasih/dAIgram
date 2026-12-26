import fs from 'fs';
import path from 'path';
import { CliUsageError, parseArgs } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { decodeSceneInput } from '../../core/scene-input.js';
import { compareScenes } from '../../core/canvas-client.js';

// A file is read here (the canvas server may be elsewhere); any other name is a snapshot on the canvas.
function sceneRef(value: string): string | object[] {
  if (!/\.(excalidraw|excalidraw\.md|excalidraw\.png|json)$/i.test(value)) return value;
  const parsed = JSON.parse(decodeSceneInput(fs.readFileSync(value))) as { elements?: object[] } | object[];
  const elements = Array.isArray(parsed) ? parsed : parsed.elements;
  if (!elements) throw new CliUsageError(`${value} holds no elements`);
  return elements;
}

export async function compare(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { to: { takesValue: true }, out: { takesValue: true }, frame: { takesValue: true }, focus: { takesValue: false }, around: { takesValue: true } });
  if (positionals.length !== 1) throw new CliUsageError('Usage: daigram compare <snapshot|file.excalidraw> [--to <snapshot|file.excalidraw>] [--frame <name|id>] [--out <name> [--focus [--around <n>]]]');
  await ensureCanvasRunning();
  const out = typeof flags.out === 'string' ? flags.out : undefined;
  const { pictures, ...comparison } = await compareScenes({ before: sceneRef(positionals[0]!), ...(typeof flags.to === 'string' ? { after: sceneRef(flags.to) } : {}), ...(out ? { pictures: true } : {}), ...(flags.focus ? { focus: true } : {}), ...(typeof flags.around === 'string' ? { around: Number(flags.around) } : {}), ...(typeof flags.frame === 'string' ? { frame: flags.frame } : {}) });
  const written = pictures && (['before', 'after'] as const).map(side => {
    const file = `${out}-${side}.png`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(pictures[side], 'base64'));
    return file;
  });
  printJson({ ...comparison, ...(written ? { pictures: written } : {}) });
}
