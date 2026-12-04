export async function paintedBox(page, rgb) {
  return page.evaluate(([r, g, b]) => {
    const canvas = document.querySelector('canvas.static');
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
