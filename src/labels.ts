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
}

export function drawLabels(canvas: HTMLCanvasElement, labels: LabelCandidate[], max = 400) {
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
  let n = 0;
  for (const l of labels) {
    if (n >= max) break;
    ctx.font = `${l.italic ? "italic " : ""}11px system-ui, sans-serif`;
    const tw = ctx.measureText(l.text).width;
    const x = l.x + l.offset + 2, y = l.y;
    const box: [number, number, number, number] = [x - 2, y - 7, x + tw + 2, y + 7];
    if (box[2] < 0 || box[0] > canvas.clientWidth || box[3] < 0 || box[1] > canvas.clientHeight || overlaps(box)) continue;
    placed.push(box);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(11, 13, 18, 0.85)";
    ctx.strokeText(l.text, x, y);
    ctx.fillStyle = l.colour;
    ctx.fillText(l.text, x, y);
    n++;
  }
}
