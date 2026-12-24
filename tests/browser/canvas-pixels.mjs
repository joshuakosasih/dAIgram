export async function paintedBox(page, rgb) {
  return page.evaluate(([r, g, b]) => {
    const canvas = document.querySelector('canvas.static');
    // Not there yet: the page asks the server what it may do before it draws.
    if (!canvas) return null;
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const origin = canvas.getBoundingClientRect();
    const scale = width / origin.width;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const i = (y * width + x) * 4;
        if (Math.abs(data[i] - r) < 6 && Math.abs(data[i + 1] - g) < 6 && Math.abs(data[i + 2] - b) < 6) {
          left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
      }
    }
    if (left === Infinity) return null;
    return {
      left: origin.left + left / scale, right: origin.left + right / scale,
      top: origin.top + top / scale, bottom: origin.top + bottom / scale,
    };
  }, rgb);
}

/** Waits until the shape of this colour stands still: the view may still be settling when it is first painted, and a click aimed at it would miss. */
export async function settled(page, rgb) {
  let last = null;
  for (let tries = 0; tries < 40; tries++) {
    const now = await paintedBox(page, rgb);
    if (now && last && ['left', 'top', 'right', 'bottom'].every(k => Math.abs(now[k] - last[k]) < 1)) return now;
    last = now;
    await page.waitForTimeout(250);
  }
  throw new Error('the shape did not settle');
}
