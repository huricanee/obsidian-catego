/* ================================================================
   Ink on disk. A page of handwriting is ~100 000 points; written as
   `{"x":311.52,"y":229.72,"p":0.08}` each, a notebook is tens of megabytes
   that are re-serialised and re-synced on every save.

   In a `.catego` file a stroke therefore keeps its points as one string:

     { id, color, width, …, "pts": "<base64 VLQ>", "pr": 1 }

   · coordinates in 1/100 px, pressure in 1/1000 (what the pen records anyway),
   · every value is the difference from the previous point (small numbers),
   · zig-zag + VLQ in the base64 alphabet — the encoding of source maps.
   `pr: 1` — each point carries pressure (x, y, p triples), otherwise x, y pairs.

   In memory nothing changes: `unpackStroke` gives back `points: [{x, y, p?}]`.
   Stroke objects are immutable, so the packed form is cached per object and a
   save costs only the strokes that changed.
   ================================================================ */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_OF = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_OF[B64.charCodeAt(i)] = i;
const LIMIT = 2 ** 29; // values stay well inside 32-bit integer maths

const packedOf = new WeakMap(); // stroke → { pts, pr } | null (not packable)
const jsonOf = new WeakMap(); // stroke → JSON text of its on-disk form

function pushVlq(out, n) {
  let z = n < 0 ? (-n << 1) | 1 : n << 1;
  do {
    let d = z & 31;
    z >>>= 5;
    if (z) d |= 32;
    out.push(B64[d]);
  } while (z);
}

function encodePoints(points) {
  const n = points.length;
  if (!n) return null;
  const pr = points[0].p != null;
  const out = [];
  let px = 0, py = 0, pp = 0;
  for (let i = 0; i < n; i++) {
    const q = points[i];
    // Only plain {x, y} / {x, y, p} points are packed; anything else (a field
    // this version does not know) is stored as it is.
    let keys = 0;
    for (const k in q) { if (k !== 'x' && k !== 'y' && k !== 'p') return null; keys++; }
    if ((q.p != null) !== pr || keys !== (pr ? 3 : 2)) return null;
    const x = Math.round(q.x * 100), y = Math.round(q.y * 100);
    if (!(Math.abs(x) < LIMIT) || !(Math.abs(y) < LIMIT)) return null;
    pushVlq(out, x - px); pushVlq(out, y - py);
    px = x; py = y;
    if (pr) {
      const p = Math.round(q.p * 1000);
      if (!(Math.abs(p) < LIMIT)) return null;
      pushVlq(out, p - pp);
      pp = p;
    }
  }
  return { pts: out.join(''), pr };
}

function decodePoints(pts, pr) {
  const points = [];
  const vals = [0, 0, 0];
  const per = pr ? 3 : 2;
  let k = 0, v = 0, shift = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = B64_OF[pts.charCodeAt(i) & 127];
    if (d < 0) throw new Error('bad ink data');
    v |= (d & 31) << shift;
    if (d & 32) { shift += 5; continue; }
    vals[k] += v & 1 ? -(v >>> 1) : v >>> 1;
    v = 0; shift = 0;
    if (++k === per) {
      k = 0;
      points.push(pr ? { x: vals[0] / 100, y: vals[1] / 100, p: vals[2] / 1000 } : { x: vals[0] / 100, y: vals[1] / 100 });
    }
  }
  return points;
}

/** On-disk form of a stroke (the stroke itself when it can't be packed). */
export function packStroke(stroke) {
  if (!stroke || !Array.isArray(stroke.points)) return stroke;
  let enc = packedOf.get(stroke);
  if (enc === undefined) { enc = encodePoints(stroke.points); packedOf.set(stroke, enc); }
  if (!enc) return stroke;
  const { points, ...rest } = stroke; // eslint-disable-line no-unused-vars
  return enc.pr ? { ...rest, pts: enc.pts, pr: 1 } : { ...rest, pts: enc.pts };
}

/** In-memory form of a stroke read from a file (either form is accepted). */
export function unpackStroke(raw) {
  if (!raw || typeof raw.pts !== 'string') return raw;
  const { pts, pr, ...rest } = raw;
  const stroke = { ...rest, points: decodePoints(pts, !!pr) };
  packedOf.set(stroke, { pts, pr: !!pr }); // unchanged strokes are never re-encoded
  return stroke;
}

/** JSON text of an array of strokes in their on-disk form. */
export function strokesJson(strokes) {
  const parts = [];
  for (const st of strokes || []) {
    let j = st && typeof st === 'object' ? jsonOf.get(st) : undefined;
    if (j === undefined) {
      j = JSON.stringify(packStroke(st));
      if (st && typeof st === 'object') jsonOf.set(st, j);
    }
    parts.push(j);
  }
  return `[${parts.join(',')}]`;
}

export const unpackStrokes = (list) => (Array.isArray(list) ? list.map(unpackStroke) : []);
