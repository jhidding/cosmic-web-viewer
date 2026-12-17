// Colour palettes for the walls: each is a function of x in [0, 1], sampled
// into RAMP_STOPS colours for the shader, which interpolates between them.
//
// The matplotlib maps (viridis, magma, inferno, plasma, cividis) are given by
// ten samples at x = 0, 1/9, …, 1; Tol's sunset by its eleven colours (Paul
// Tol, "Colour Schemes", SRON/EPS/TN/09-002), as `:tol_sunset` in the density
// plots of StructureFormation.jl.

export const RAMP_STOPS = 16;

type Rgb = [number, number, number];
type Ramp = (x: number) => Rgb;

function hsv(h: number, s: number, v: number): Rgb {
  const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}

function hex(...colours: string[]): Ramp {
  const rgb = colours.map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255) as Rgb);
  return x => {
    const t = Math.min(1, Math.max(0, x)) * (rgb.length - 1), i = Math.min(rgb.length - 2, Math.floor(t)), f = t - i;
    return [0, 1, 2].map(k => rgb[i][k] + f * (rgb[i + 1][k] - rgb[i][k])) as Rgb;
  };
}

/** How a palette is drawn: `generic` grows brightness and opacity with density; the others are web_graphics' own. */
export type WallStyle = "generic" | "classic" | "thesis";

export const PALETTES: { name: string; ramp: Ramp; style: WallStyle }[] = [
  // the red–yellow of the dark background: towards yellow and white as x grows
  { name: "red–yellow", ramp: x => hsv(60 * x, 1 - 0.6 * x * x, 1), style: "generic" },
  { name: "sunset (red–yellow–blue)", style: "generic",
    ramp: hex("#364B9A", "#4A7BB7", "#6EA6CD", "#98CAE1", "#C2E4EF", "#EAECCC", "#FEDA8B", "#FDB366", "#F67E4B", "#DD3D2D", "#A50026") },
  { name: "viridis", style: "generic",
    ramp: hex("#440154", "#482878", "#3E4989", "#31688E", "#26828E", "#1F9E89", "#35B779", "#6ECE58", "#B5DE2B", "#FDE725") },
  { name: "magma", style: "generic",
    ramp: hex("#000004", "#180F3D", "#440F76", "#721F81", "#9E2F7F", "#CD4071", "#F1605D", "#FD9668", "#FECA8D", "#FCFDBF") },
  { name: "inferno", style: "generic",
    ramp: hex("#000004", "#1B0C41", "#4A0C6B", "#781C6D", "#A52C60", "#CF4446", "#ED6925", "#FB9B06", "#F7D13D", "#FCFFA4") },
  { name: "plasma", style: "generic",
    ramp: hex("#0D0887", "#46039F", "#7201A8", "#9C179E", "#BD3786", "#D8576B", "#ED7953", "#FB9F3A", "#FDCA26", "#F0F921") },
  { name: "cividis", style: "generic",
    ramp: hex("#00224E", "#123570", "#3B496C", "#575D6D", "#707173", "#8A8779", "#A69D75", "#C4B56C", "#E4CF5B", "#FEE838") },
  // the hue from red to blue, the distance palette of web_graphics
  { name: "rainbow", ramp: x => hsv(240 * x, 1, 1), style: "generic" },
  // wall_material of web_graphics: dark to light blue, faint thin walls
  { name: "classic blue", ramp: hex("#1D3557", "#A8C5DA"), style: "classic" },
  // wall_palette of web_graphics, made for print: darker means denser
  { name: "thesis (for print)", ramp: x => hsv(60 + 120 * x, 0.5 + 0.3 * x, 1 - 0.5 * x), style: "thesis" },
];

/** The palette sampled at RAMP_STOPS points, as a flat array for a vec3 uniform array. */
export function rampStops(index: number, reverse: boolean): Float32Array {
  const p = PALETTES[index] ?? PALETTES[0];
  const out = new Float32Array(3 * RAMP_STOPS);
  for (let i = 0; i < RAMP_STOPS; i++) {
    const x = i / (RAMP_STOPS - 1);
    out.set(p.ramp(reverse ? 1 - x : x), 3 * i);
  }
  return out;
}

/** A CSS gradient of the palette, for a swatch. */
export function rampCss(index: number, reverse: boolean): string {
  const s = rampStops(index, reverse), stops: string[] = [];
  for (let i = 0; i < RAMP_STOPS; i++)
    stops.push(`rgb(${[0, 1, 2].map(k => Math.round(255 * s[3 * i + k])).join(", ")}) ${((100 * i) / (RAMP_STOPS - 1)).toFixed(1)}%`);
  return `linear-gradient(to right, ${stops.join(", ")})`;
}
