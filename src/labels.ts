// Text labels on a 2D canvas over the WebGL one. Candidates come in priority
// order; each is placed to the right of its marker unless it would overlap a
// label already placed.

export interface LabelCandidate {
  x: number;              // CSS pixels
  y: number;
  text: string;
  colour: string;
  offset: number;         // CSS pixels from the anchor (the marker radius)
  italic?: boolean;
  bold?: boolean;
  /** centred on the anchor, as the void names of the atlas, instead of beside it */
  centred?: boolean;
  /** a marker drawn with the label, whether or not the label fits */
  /** a circle carries its text inside it, as the N and S of the celestial poles */
  glyph?: "diamond" | "star" | "cross" | "circle";
}

/** The halo around text and glyphs that keeps them legible over the web: the background's colour. */
const halo = (light: boolean) => (light ? "rgba(255, 255, 255, 0.85)" : "rgba(11, 13, 18, 0.85)");

function drawGlyph(ctx: CanvasRenderingContext2D, l: LabelCandidate, light: boolean) {
  const r = l.offset, x = l.x, y = l.y;
  ctx.beginPath();
  if (l.glyph === "circle") {
    ctx.arc(x, y, r, 0, 2 * Math.PI);
  } else if (l.glyph === "cross") {
    const d = r * Math.SQRT1_2;
    ctx.moveTo(x - d, y - d); ctx.lineTo(x + d, y + d); ctx.moveTo(x - d, y + d); ctx.lineTo(x + d, y - d);
  } else if (l.glyph === "diamond") {
    ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
  } else {
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5, q = k % 2 ? 0.45 * r : r;
      ctx[k ? "lineTo" : "moveTo"](x + q * Math.cos(a), y + q * Math.sin(a));
    }
    ctx.closePath();
  }
  if (l.glyph === "circle") {
    // a grid mark, as light as the grid: the circle drawn as the equator is (one device pixel wide, at half
    // opacity, in the ink of the background), the letter like the hour labels
    ctx.lineWidth = 1 / ctx.getTransform().a;
    ctx.strokeStyle = light ? "rgba(0, 0, 0, 0.5)" : "rgba(255, 255, 255, 0.5)";
    ctx.stroke();
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 3;
    ctx.strokeStyle = halo(light);
    ctx.strokeText(l.text, x, y + 0.5);
    ctx.fillStyle = l.colour;
    ctx.fillText(l.text, x, y + 0.5);
    ctx.textAlign = "start";
    return;
  }
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = halo(light);
  ctx.stroke();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = l.colour;
  ctx.stroke();
}

type Rect = { x0: number; y0: number; x1: number; y1: number };

/**
 * Draw the labels that fit. With `bounds` (the slab map's frame) a label, or
 * a marker drawn with it, must lie wholly inside; `reserved` areas (the
 * legend) are kept clear.
 */
export function drawLabels(canvas: HTMLCanvasElement, labels: LabelCandidate[], light = false, max = 400,
                           bounds: Rect | null = null, reserved: Rect[] = []) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const placed: [number, number, number, number][] = reserved.map(r => [r.x0, r.y0, r.x1, r.y1]);
  const overlaps = (b: [number, number, number, number]) =>
    placed.some(p => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
  const within = (b: [number, number, number, number]) =>
    bounds ? b[0] >= bounds.x0 && b[2] <= bounds.x1 && b[1] >= bounds.y0 && b[3] <= bounds.y1
           : !(b[2] < 0 || b[0] > canvas.clientWidth || b[3] < 0 || b[1] > canvas.clientHeight);
  // the glyphs first, so labels can avoid them; a glyph that does not fit leaves out its label too
  const skipped = new Set<LabelCandidate>();
  for (const l of labels) if (l.glyph) {
    const g: [number, number, number, number] = [l.x - l.offset - 1, l.y - l.offset - 1, l.x + l.offset + 1, l.y + l.offset + 1];
    if (!within(g) || reserved.some(r => g[0] < r.x1 && g[2] > r.x0 && g[1] < r.y1 && g[3] > r.y0)) { skipped.add(l); continue; }
    drawGlyph(ctx, l, light);
    placed.push([l.x - l.offset, l.y - l.offset, l.x + l.offset, l.y + l.offset]);
  }
  let n = 0;
  for (const l of labels) {
    if (n >= max) break;
    if (l.glyph === "circle" || skipped.has(l)) continue;   // its text is inside the glyph, or it was left out
    ctx.font = `${l.italic ? "italic " : ""}${l.bold ? "600 12px" : "11px"} system-ui, sans-serif`;
    const tw = ctx.measureText(l.text).width;
    const x = l.centred ? l.x - tw / 2 : l.x + l.offset + 2, y = l.y;
    const box: [number, number, number, number] = [x - 2, y - 7, x + tw + 2, y + 7];
    if (!within(box) || overlaps(box)) continue;
    placed.push(box);
    ctx.lineWidth = 3;
    ctx.strokeStyle = halo(light);
    ctx.strokeText(l.text, x, y);
    ctx.fillStyle = l.colour;
    ctx.fillText(l.text, x, y);
    n++;
  }
}

/** 1, 2 or 5 times a power of ten, at most x. */
function roundDown(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

/** The compass: the length of its arrows, and how far its labels reach from its middle, across and up. */
const COMPASS = { r: 18, across: 44, up: 33 };

/**
 * Where the compass and, to its right, the scale bar go, in an area whose
 * bottom left corner is (`left`, `bottom`): the bar's length, the compass's
 * middle, the bar's left end and line, and the area they take.
 */
export function legendLayout(unitsPerPixel: number, left: number, bottom: number) {
  const length = roundDown(140 * unitsPerPixel), px = length / unitsPerPixel, pad = 8;
  const cx = left + pad + COMPASS.across, cy = bottom - pad - COMPASS.up;
  const bx = cx + COMPASS.across + 14, by = cy + 10;
  return { length, px, cx, cy, bx, by,
           box: { x0: left, y0: cy - COMPASS.up - pad, x1: bx + Math.max(px, 80) + pad, y1: bottom } };
}

/**
 * The slab map's legend: the supergalactic axes as they lie in the map (an
 * axis along the line of sight shows as ⊙ when it points at the viewer, ⊗
 * when away), and a scale bar. `right` and `up` are the map's axes.
 */
export function drawScaleBar(canvas: HTMLCanvasElement, layout: ReturnType<typeof legendLayout>, right: number[], up: number[], light: boolean) {
  const ctx = canvas.getContext("2d")!;
  const ink = light ? "#111" : "#eee";
  const { length, px, cx, cy, bx, by, box } = layout;
  ctx.save();
  // a backing in the background's colour, so that the legend reads over a busy web
  ctx.fillStyle = light ? "rgba(255, 255, 255, 0.8)" : "rgba(11, 13, 18, 0.75)";
  ctx.beginPath();
  ctx.roundRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, 4);
  ctx.fill();
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  const stroke = (draw: () => void, colour: string, width: number) => {
    ctx.beginPath(); draw();
    ctx.lineWidth = width + 3; ctx.strokeStyle = halo(light); ctx.stroke();
    ctx.lineWidth = width; ctx.strokeStyle = colour; ctx.stroke();
  };
  const text = (t: string, x: number, y: number, colour: string) => {
    ctx.lineWidth = 3; ctx.strokeStyle = halo(light); ctx.strokeText(t, x, y);
    ctx.fillStyle = colour; ctx.fillText(t, x, y);
  };

  // the compass; its labels stay within COMPASS.across and COMPASS.up of its middle
  const { r } = COMPASS;
  const colours = light ? ["#c41a1a", "#1a8c1a", "#1a4dd9"] : ["#ff5a5a", "#5aff5a", "#6e9bff"];
  ctx.textBaseline = "middle";
  ctx.font = "600 11px system-ui, sans-serif";
  // the labels go on an ellipse beyond the arrows (which are at most r long), in their arrow's direction, or
  // around it from there if that place is taken; so they never sit on an arrow, and stay within the legend
  const ringX = r + 13, ringY = r + 9;
  const taken: [number, number][] = [];
  const place = (angle: number): [number, number] => {
    let first: [number, number] | null = null;
    for (const d of [0, 30, -30, 60, -60, 90, -90, 120, -120]) {
      const a = angle + (d * Math.PI) / 180, p: [number, number] = [cx + ringX * Math.cos(a), cy + ringY * Math.sin(a)];
      first ??= p;
      if (!taken.some(([x, y]) => Math.abs(x - p[0]) < 28 && Math.abs(y - p[1]) < 12)) { taken.push(p); return p; }
    }
    taken.push(first!);
    return first!;
  };
  ["SGX", "SGY", "SGZ"].forEach((name, k) => {
    const sx = right[k], sy = -up[k], inPlane = Math.hypot(sx, sy);
    if (inPlane < 0.2) {
      // along the line of sight: towards the viewer if it is not in the plane of right and up
      const towards = right[(k + 1) % 3] * up[(k + 2) % 3] - right[(k + 2) % 3] * up[(k + 1) % 3] > 0;
      stroke(() => { ctx.arc(cx, cy, 5, 0, 2 * Math.PI); }, colours[k], 1.5);
      if (towards) { ctx.beginPath(); ctx.arc(cx, cy, 1.5, 0, 2 * Math.PI); ctx.fillStyle = colours[k]; ctx.fill(); }
      else stroke(() => { ctx.moveTo(cx - 3.5, cy - 3.5); ctx.lineTo(cx + 3.5, cy + 3.5); ctx.moveTo(cx - 3.5, cy + 3.5); ctx.lineTo(cx + 3.5, cy - 3.5); }, colours[k], 1.5);
      ctx.textAlign = "center";
      const [lx, ly] = place(Math.PI / 3);      // below right, unless taken
      text(name, lx, ly, colours[k]);
      return;
    }
    const ex = cx + r * sx, ey = cy + r * sy;
    stroke(() => { ctx.moveTo(cx, cy); ctx.lineTo(ex, ey); }, colours[k], 1.5);
    ctx.textAlign = "center";
    const [lx, ly] = place(Math.atan2(sy, sx));
    text(name, lx, ly, colours[k]);
  });

  // the scale bar, to the right
  stroke(() => { ctx.moveTo(bx, by - 5); ctx.lineTo(bx, by); ctx.lineTo(bx + px, by); ctx.lineTo(bx + px, by - 5); }, ink, 1.5);
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  text(`${+length.toPrecision(3)} h⁻¹Mpc`, bx + px / 2, by - 4, ink);
  ctx.restore();
}

/** 1, 2 or 5 times a power of ten, near x. */
function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return (m >= 7 ? 10 : m >= 3.5 ? 5 : m >= 1.5 ? 2 : 1) * p;
}

const AXIS_NAMES = ["SGX", "SGY", "SGZ"];

/**
 * The slab map's frame: a rectangle around the clipped view, and, when the
 * map's right and up are SG axes, ticks inside its edges with their values
 * (relative to the observer) outside, and the axes' names.
 */
export function drawFrame(canvas: HTMLCanvasElement, rect: { x0: number; y0: number; x1: number; y1: number },
                          limits: { u: [number, number]; v: [number, number] },
                          axes: [{ axis: number; sign: number }, { axis: number; sign: number }] | null, light: boolean) {
  const ctx = canvas.getContext("2d")!;
  const ink = light ? "#111" : "#ddd";
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  const { x0, y0, x1, y1 } = rect;
  ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
  if (!axes) { ctx.restore(); return; }
  ctx.font = "11px system-ui, sans-serif";
  // one tick step for both axes, as the scale is the same
  const step = niceStep(Math.max(limits.u[1] - limits.u[0], limits.v[1] - limits.v[0]) / 6);
  const digits = step >= 1 ? 0 : Math.ceil(-Math.log10(step));
  const label = (v: number) => (Math.abs(v) < step * 1e-6 ? "0" : v.toFixed(digits).replace("-", "−"));
  const ticks = ([a, b]: [number, number], sign: number) => {
    // the SG coordinate runs from sign * a to sign * b
    const lo = Math.min(sign * a, sign * b), hi = Math.max(sign * a, sign * b), out: [number, number][] = [];
    for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++) out.push([k * step, (sign * k * step - a) / (b - a)]);
    return out;                                        // [value, fraction along the edge]
  };
  const T = 5;
  ctx.beginPath();
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const [value, f] of ticks(limits.u, axes[0].sign)) {
    const x = Math.round(x0 + f * (x1 - x0)) + 0.5;
    ctx.moveTo(x, y1); ctx.lineTo(x, y1 - T); ctx.moveTo(x, y0); ctx.lineTo(x, y0 + T);
    ctx.fillText(label(value), x, y1 + 5);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const [value, f] of ticks(limits.v, axes[1].sign)) {
    const y = Math.round(y1 - f * (y1 - y0)) + 0.5;
    ctx.moveTo(x0, y); ctx.lineTo(x0 + T, y); ctx.moveTo(x1, y); ctx.lineTo(x1 - T, y);
    ctx.fillText(label(value), x0 - 5, y);
  }
  ctx.stroke();
  // the axes' names, with the unit
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${AXIS_NAMES[axes[0].axis]} (h⁻¹Mpc)`, (x0 + x1) / 2, y1 + 22);
  ctx.translate(x0 - 44, (y0 + y1) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = "bottom";
  ctx.fillText(`${AXIS_NAMES[axes[1].axis]} (h⁻¹Mpc)`, 0, 0);
  ctx.restore();
}
