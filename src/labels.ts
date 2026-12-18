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

export function drawLabels(canvas: HTMLCanvasElement, labels: LabelCandidate[], light = false, max = 400) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const placed: [number, number, number, number][] = [];
  const overlaps = (b: [number, number, number, number]) =>
    placed.some(p => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
  // the glyphs first, so labels can avoid them
  for (const l of labels) if (l.glyph) {
    drawGlyph(ctx, l, light);
    placed.push([l.x - l.offset, l.y - l.offset, l.x + l.offset, l.y + l.offset]);
  }
  let n = 0;
  for (const l of labels) {
    if (n >= max) break;
    if (l.glyph === "circle") continue;                 // its text is inside the glyph
    ctx.font = `${l.italic ? "italic " : ""}${l.bold ? "600 12px" : "11px"} system-ui, sans-serif`;
    const tw = ctx.measureText(l.text).width;
    const x = l.centred ? l.x - tw / 2 : l.x + l.offset + 2, y = l.y;
    const box: [number, number, number, number] = [x - 2, y - 7, x + tw + 2, y + 7];
    if (box[2] < 0 || box[0] > canvas.clientWidth || box[3] < 0 || box[1] > canvas.clientHeight || overlaps(box)) continue;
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

/**
 * The slab map's scale bar, bottom left, and beside it the supergalactic axes
 * as they lie in the map (an axis along the line of sight shows as ⊙ when it
 * points at the viewer, ⊗ when away). `right` and `up` are the map's axes.
 */
export function drawScaleBar(canvas: HTMLCanvasElement, unitsPerPixel: number, right: number[], up: number[], light: boolean) {
  const ctx = canvas.getContext("2d")!;
  const ink = light ? "#111" : "#eee";
  const length = roundDown(140 * unitsPerPixel), px = length / unitsPerPixel;
  const x0 = 20, y0 = canvas.clientHeight - 40;
  ctx.save();
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  const stroke = (draw: () => void, colour: string, width: number) => {
    ctx.beginPath(); draw();
    ctx.lineWidth = width + 3; ctx.strokeStyle = halo(light); ctx.stroke();
    ctx.lineWidth = width; ctx.strokeStyle = colour; ctx.stroke();
  };
  stroke(() => { ctx.moveTo(x0, y0 - 5); ctx.lineTo(x0, y0); ctx.lineTo(x0 + px, y0); ctx.lineTo(x0 + px, y0 - 5); }, ink, 1.5);
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  const text = `${+length.toPrecision(3)} h⁻¹Mpc`;
  ctx.lineWidth = 3; ctx.strokeStyle = halo(light); ctx.strokeText(text, x0 + px / 2, y0 - 4);
  ctx.fillStyle = ink; ctx.fillText(text, x0 + px / 2, y0 - 4);

  // the compass
  const cx = x0 + px + 60, cy = y0 - 14, r = 24;
  const colours = light ? ["#c41a1a", "#1a8c1a", "#1a4dd9"] : ["#ff5a5a", "#5aff5a", "#6e9bff"];
  ctx.textBaseline = "middle";
  const taken: [number, number][] = [];
  /** A label position clear of the compass labels already placed: moved down a line while it is not. */
  const clear = (x: number, y: number): [number, number] => {
    while (taken.some(([a, b]) => Math.abs(a - x) < 30 && Math.abs(b - y) < 12)) y += 12;
    taken.push([x, y]);
    return [x, y];
  };
  ["SGX", "SGY", "SGZ"].forEach((name, k) => {
    const sx = right[k], sy = -up[k], inPlane = Math.hypot(sx, sy);
    ctx.font = "600 11px system-ui, sans-serif";
    if (inPlane < 0.2) {
      // along the line of sight: towards the viewer if it is not in the plane of right and up
      const towards = right[(k + 1) % 3] * up[(k + 2) % 3] - right[(k + 2) % 3] * up[(k + 1) % 3] > 0;
      stroke(() => { ctx.arc(cx, cy, 5, 0, 2 * Math.PI); }, colours[k], 1.5);
      if (towards) { ctx.beginPath(); ctx.arc(cx, cy, 1.5, 0, 2 * Math.PI); ctx.fillStyle = colours[k]; ctx.fill(); }
      else stroke(() => { ctx.moveTo(cx - 3.5, cy - 3.5); ctx.lineTo(cx + 3.5, cy + 3.5); ctx.moveTo(cx - 3.5, cy + 3.5); ctx.lineTo(cx + 3.5, cy - 3.5); }, colours[k], 1.5);
      ctx.textAlign = "left";
      const [lx, ly] = clear(cx + 9, cy + 12);
      ctx.lineWidth = 3; ctx.strokeStyle = halo(light); ctx.strokeText(name, lx, ly);
      ctx.fillStyle = colours[k]; ctx.fillText(name, lx, ly);
      return;
    }
    const ex = cx + r * sx, ey = cy + r * sy;
    stroke(() => { ctx.moveTo(cx, cy); ctx.lineTo(ex, ey); }, colours[k], 1.5);
    ctx.textAlign = "center";
    const [lx, ly] = clear(ex + (13 * sx) / inPlane, ey + (9 * sy) / inPlane);   // beyond the tip
    ctx.lineWidth = 3; ctx.strokeStyle = halo(light); ctx.strokeText(name, lx, ly);
    ctx.fillStyle = colours[k]; ctx.fillText(name, lx, ly);
  });
  ctx.restore();
}
