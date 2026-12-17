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
  glyph?: "diamond" | "star" | "cross";
}

/** The halo around text and glyphs that keeps them legible over the web: the background's colour. */
const halo = (light: boolean) => (light ? "rgba(255, 255, 255, 0.85)" : "rgba(11, 13, 18, 0.85)");

function drawGlyph(ctx: CanvasRenderingContext2D, l: LabelCandidate, light: boolean) {
  const r = l.offset, x = l.x, y = l.y;
  ctx.beginPath();
  if (l.glyph === "cross") {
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
