/** Plain pixels, so the same code reads a photo on a phone and in a test. */
export interface Picture { data: Uint8ClampedArray | Uint8Array; width: number; height: number }

export interface Point { x: number; y: number }
/** Corners in reading position: top left, top right, bottom right, bottom left. */
export type Quad = [Point, Point, Point, Point];

export const between = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Cuts a tilted rectangle out of the picture into a `width` x `height` tensor
 * (three planes, -1 to 1). Averages the pixels under each output pixel, because
 * the dot that is an Arabic zero vanishes when pixels are skipped.
 */
export function cut(picture: Picture, quad: Quad, width: number, height: number, into: Float32Array, stride = width, order: readonly number[] = [2, 1, 0]): void {
  const { data, width: w, height: h } = picture;
  const [tl, tr, br, bl] = quad;
  const steps = Math.max(1, Math.min(4, Math.ceil(Math.max(between(tl, tr) / width, between(tl, bl) / height))));
  const weight = 1 / (steps * steps * 127.5);
  const plane = stride * height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < steps; sy++) {
        const v = (y + (sy + 0.5) / steps) / height;
        for (let sx = 0; sx < steps; sx++) {
          const u = (x + (sx + 0.5) / steps) / width;
          const px = Math.min(w - 1.001, Math.max(0, (1 - v) * ((1 - u) * tl.x + u * tr.x) + v * ((1 - u) * bl.x + u * br.x) - 0.5));
          const py = Math.min(h - 1.001, Math.max(0, (1 - v) * ((1 - u) * tl.y + u * tr.y) + v * ((1 - u) * bl.y + u * br.y) - 0.5));
          const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy;
          const a = (iy * w + ix) * 4, c = a + w * 4;
          const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
          r += data[a] * wa + data[a + 4] * wb + data[c] * wc + data[c + 4] * wd;
          g += data[a + 1] * wa + data[a + 5] * wb + data[c + 1] * wc + data[c + 5] * wd;
          b += data[a + 2] * wa + data[a + 6] * wb + data[c + 2] * wc + data[c + 6] * wd;
        }
      }
      const at = y * stride + x;
      const rgb = [r, g, b];
      into[at] = rgb[order[0]] * weight - 1;
      into[plane + at] = rgb[order[1]] * weight - 1;
      into[2 * plane + at] = rgb[order[2]] * weight - 1;
    }
  }
}

/** The same box, wider and higher on each side by a part of its height. */
export function grow([tl, tr, br, bl]: Quad, sides: number, ends: number): Quad {
  const high = Math.max(1, between(tl, bl)), wide = Math.max(1, between(tl, tr));
  const right = { x: ((tr.x - tl.x) / wide) * high * sides, y: ((tr.y - tl.y) / wide) * high * sides };
  const down = { x: (bl.x - tl.x) * ends, y: (bl.y - tl.y) * ends };
  const move = (p: Point, i: number, j: number) => ({ x: p.x + i * right.x + j * down.x, y: p.y + i * right.y + j * down.y });
  return [move(tl, -1, -1), move(tr, 1, -1), move(br, 1, 1), move(bl, -1, 1)];
}

/** Cuts a tall box where the paper shows through from side to side. `usual` is the height of one line. */
export function rowsOf(picture: Picture, quad: Quad, usual: number): Quad[] {
  const wide = 48, high = Math.min(480, Math.max(24, Math.round((between(quad[0], quad[3]) / usual) * 24)));
  const planes = new Float32Array(3 * wide * high);
  cut(picture, quad, wide, high, planes);
  const gray = (x: number, y: number) => (planes[y * wide + x] + planes[wide * high + y * wide + x] + planes[2 * wide * high + y * wide + x]) / 3;
  const all: number[] = [];
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) all.push(gray(x, y));
  all.sort((a, b) => a - b);
  const paper = all[all.length >> 1], most = Math.max(all[Math.floor(all.length * 0.98)] - paper, paper - all[Math.floor(all.length * 0.02)]);
  const inked = (y: number) => { for (let x = 0; x < wide; x++) if (Math.abs(gray(x, y) - paper) > 0.45 * most) return true; return false; };
  const [tl, tr, br, bl] = quad;
  const at = (a: Point, b: Point, part: number) => ({ x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part });
  const rows: Quad[] = [];
  let from = -1;
  for (let y = 0; y <= high; y++) {
    const ink = y < high && inked(y);
    if (ink && from < 0) from = y;
    if (ink || from < 0) continue;
    if (y - from >= 8) rows.push([at(tl, bl, from / high), at(tr, br, from / high), at(tr, br, y / high), at(tl, bl, y / high)]);
    from = -1;
  }
  return rows;
}
