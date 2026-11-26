const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function qrPose(location, width, height) {
  const { topLeftCorner: a, topRightCorner: b, bottomRightCorner: c, bottomLeftCorner: d } = location;
  const dx = (b.x - a.x + c.x - d.x) / 2;
  const dy = (b.y - a.y + c.y - d.y) / 2;
  const roll = Math.atan2(dy, dx) * 180 / Math.PI;
  const tilt = ((roll + 270) % 180) - 90;
  const top = Math.hypot(b.x - a.x, b.y - a.y);
  const bottom = Math.hypot(c.x - d.x, c.y - d.y);
  const side = Math.hypot(d.x - a.x, d.y - a.y);
  const size = (top + bottom + side) / (3 * Math.min(width, height));
  return {
    x: clamp((0.5 - (a.x + b.x + c.x + d.x) / (4 * width)) * 150, -64, 64),
    y: clamp(((a.y + b.y + c.y + d.y) / (4 * height) - 0.5) * 95, -33, 33),
    tilt: clamp(-tilt, -22, 22),
    scale: clamp(0.84 + size * 0.45, 0.88, 1.13),
  };
}

const palmBase = [0, 1, 5, 9, 13, 17];
const fingers = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];

export function palmPaths(hand) {
  if (!hand?.points || hand.points.length !== 21) return null;
  const scale = 49 / hand.size;
  const centerX = 190 + (hand.x - 0.5) * 214;
  const centerY = 143 + (hand.y - 0.5) * 98;
  const path = indexes => indexes.map((index, i) => {
    const [x, y] = hand.points[index];
    return (i ? 'L' : 'M') + (centerX + (x - hand.x) * scale).toFixed(1) +
      ' ' + (centerY + (y - hand.y) * scale).toFixed(1);
  }).join(' ');
  return [path(palmBase) + ' Z', ...fingers.map(path)];
}
