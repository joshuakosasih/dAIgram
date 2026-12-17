import { generateId } from '../types.js';
import type { ServerElement } from '../types.js';
import { createElementStrict, deleteElementStrict, getElements, updateElementStrict } from './canvas-client.js';
import { reorderElements } from './bulk-ops.js';
import { CHAR_EM, extentOf } from './layout-check.js';
import { PALETTE } from './diagram-layout.js';
import type { ColorName } from './diagram-layout.js';

const PADDING = 24;
const TITLE_SIZE = 18;
const TITLE_BAND = 44;

export interface Container { containerId: string; titleId: string; groupId: string; members: string[]; x: number; y: number; width: number; height: number }

/**
 * A titled zone round some shapes: a backdrop with a title above them, all grouped with the shapes so that moving one moves
 * the lot. The shapes stay what they were, so an arrow can still be joined to one of them (or, with the zone's id, to all).
 */
export async function createContainer(ids: readonly string[], title: string, options: { padding?: number; color?: ColorName } = {}): Promise<Container> {
  const all = await getElements();
  const members = ids.map(id => all.find(e => e.id === id && !e.isDeleted) ?? (() => { throw new Error(`Element ${id} not found`); })());
  const frames = new Set(members.map(m => m.frameId ?? null));
  if (frames.size > 1) throw new Error('The elements are on different frames; a container holds shapes of one frame');
  const padding = options.padding ?? PADDING;
  const boxes = members.map(extentOf);
  const x = Math.min(...boxes.map(b => b.x)) - padding;
  const y = Math.min(...boxes.map(b => b.y)) - padding - TITLE_BAND;
  const width = Math.max(...boxes.map(b => b.x + b.w)) + padding - x;
  const height = Math.max(...boxes.map(b => b.y + b.h)) + padding - y;
  const color = PALETTE[options.color ?? 'gray'];
  const frameId = members[0]!.frameId;
  const [containerId, titleId, groupId] = [`container-${generateId()}`, `container-${generateId()}-title`, generateId()];
  const zone = await createElementStrict({ id: containerId, type: 'rectangle', x, y, width, height, backgroundColor: color.fill, strokeColor: color.stroke, fillStyle: 'solid', opacity: 40, strokeStyle: 'dashed', roughness: 0, groupIds: [groupId], ...(frameId ? { frameId } : {}), customData: { container: { title } } } as ServerElement);
  const label = await createElementStrict({ id: titleId, type: 'text', x: x + 14, y: y + 12, width: Math.ceil(title.length * TITLE_SIZE * CHAR_EM), height: Math.ceil(TITLE_SIZE * 1.25), text: title, fontSize: TITLE_SIZE, strokeColor: color.stroke, groupIds: [groupId], ...(frameId ? { frameId } : {}) } as ServerElement);
  try {
    // The group goes after any group a member is already in (a table, a shape of several pieces), so each still moves as one.
    for (const member of members) await updateElementStrict({ id: member.id, groupIds: [...(member.groupIds ?? []), groupId] });
    await reorderElements([zone.id, label.id], 'back');
    await reorderElements([zone.id], 'back');
  } catch (error) {
    // No half-made zone: the backdrop and its title go, and the members that were grouped go back to what they had.
    for (const member of members) await updateElementStrict({ id: member.id, groupIds: member.groupIds ?? [] }).catch(() => undefined);
    await deleteElementStrict(zone.id).catch(() => undefined);
    await deleteElementStrict(label.id).catch(() => undefined);
    throw error;
  }
  return { containerId, titleId, groupId, members: members.map(m => m.id), x, y, width, height };
}
