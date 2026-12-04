export const MAIN_CANVAS_ID = 'main';

const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const isCanvasId = (id: string): boolean => ID_PATTERN.test(id);

export const invalidCanvasIdMessage = (id: string): string =>
  `"${id}" is not a canvas id: use lowercase letters, digits and hyphens (up to 40)`;
