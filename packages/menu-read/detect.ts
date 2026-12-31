import type { Point, Quad } from './picture';

const INK = 0.3; // A pixel this likely to be text belongs to a line.
const SURE = 0.5; // A line has to be this likely on average.
const GROW = 1.7; // The model marks the core of a line; the letters reach further out.

/** Andrew's monotone chain. Points come sorted by x, then y. */
function hull(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const turn = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(points), ...half([...points].reverse())];
}

/** The smallest tilted rectangle around a line, read left to right, grown to cover its letters. */
function around(points: Point[]): { quad: Quad; width: number; height: number } | null {
  const edge = hull(points);
  let best: { area: number; angle: number; x0: number; x1: number; y0: number; y1: number } | null = null;
  for (let i = 0; i < edge.length; i++) {
    const a = edge[i], b = edge[(i + 1) % edge.length];
    let angle = Math.atan2(b.y - a.y, b.x - a.x);
    angle -= Math.round(angle / (Math.PI / 2)) * (Math.PI / 2); // Text runs across, not down.
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of edge) {
      const x = p.x * cos + p.y * sin, y = p.y * cos - p.x * sin;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (!best || area < best.area - 1e-6) best = { area, angle, x0, x1: x1 + 1, y0, y1: y1 + 1 };
  }
  if (!best) return null;
  let { x0, x1, y0, y1 } = best;
  const w = x1 - x0, h = y1 - y0;
  if (Math.min(w, h) < 3) return null;
  const grow = (w * h * GROW) / (2 * (w + h));
  x0 -= grow; x1 += grow; y0 -= grow; y1 += grow;
  const cos = Math.cos(best.angle), sin = Math.sin(best.angle);
  const at = (x: number, y: number): Point => ({ x: x * cos - y * sin, y: x * sin + y * cos });
  return { quad: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], width: x1 - x0, height: y1 - y0 };
}

/** Lines of text in the model's likelihood map, in the map's own pixels times `sx`, `sy`. */
export function findLines(map: Float32Array, width: number, height: number, sx: number, sy: number): Quad[] {
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const lines: Quad[] = [];
  for (let start = 0; start < map.length; start++) {
    if (seen[start] || map[start] <= INK) continue;
    seen[start] = 1;
    stack.push(start);
    // Only the first and last pixel of each row can be a corner.
    const left = new Map<number, number>(), right = new Map<number, number>();
    let total = 0, count = 0;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width, y = (at - x) / width;
      total += map[at];
      count++;
      if (x < (left.get(y) ?? Infinity)) left.set(y, x);
      if (x > (right.get(y) ?? -1)) right.set(y, x);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (!seen[next] && map[next] > INK) { seen[next] = 1; stack.push(next); }
      }
    }
    if (count < 8 || total / count < SURE) continue;
    const points: Point[] = [];
    for (const [y, x] of left) points.push({ x, y }, { x: right.get(y)!, y });
    points.sort((a, b) => a.x - b.x || a.y - b.y);
    const box = around(points);
    if (box) lines.push(box.quad.map(p => ({ x: p.x * sx, y: p.y * sy })) as Quad);
  }
  return lines;
}
