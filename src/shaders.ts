// GLSL sources. Every program shares COMMON: the two projections (a perspective
// camera, or a Hammer sky map seen from the observer) and the texture layout.

import { TEX_WIDTH } from "./build";
import { QUERY_PRELUDE } from "./query";
import { RAMP_STOPS } from "./palettes";

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform int uMode;          // 0: a camera (perspective, or orthographic on the slab map), 1: sky map
uniform mat4 uViewProj;
uniform float uFocal;       // 1 / tan(fov / 2) of the perspective camera
uniform vec3 uCamPos;
uniform vec3 uOrthoDir;     // slab map: the unit normal towards the viewer; zero for a perspective camera
uniform vec3 uObserver;
uniform mat3 uSkyRot;       // world → camera frame (right, up, forward)
uniform vec3 uSkyView;      // map centre x, y and zoom
uniform vec2 uViewport;     // pixels
uniform float uSide;        // sky pass: -1 draws everything, +1 redraws primitives across the back seam
uniform float uDepthScale;
uniform float uSkyFar;      // sky map: the distance put at the far end of the depth range
uniform float uDepthCue;    // strength of the depth cue, 0 (off) to 1
uniform vec2 uDepthRange;   // distances (from the eye in 3D, the observer on the sky map) over which it acts
uniform vec3 uBackground;
uniform float uBackgroundLight;   // how light the theme's background is: sets how the depth cue darkens and fades

const float SQRT2 = 1.4142135623730951;
const float PI = 3.141592653589793;
const vec4 CULLED = vec4(2.0, 2.0, 2.0, 1.0);
const int TEXW = ${TEX_WIDTH};

ivec2 texel(int i) { return ivec2(i % TEXW, i / TEXW); }

vec3 skyFrame(vec3 p) { return uSkyRot * (p - uObserver); }
float skyLon(vec3 c) { return atan(c.x, c.z); }
vec2 hammer(float l, vec3 c) {
  float phi = atan(c.y, length(c.xz));
  float s = sqrt(1.0 + cos(phi) * cos(0.5 * l));
  return vec2(2.0 * SQRT2 * cos(phi) * sin(0.5 * l) / s, SQRT2 * sin(phi) / s);
}
// Shift the longitude l of a vertex of a primitive spanning [lmin, lmax]; false
// if the primitive is not drawn in this pass. A primitive across the back seam
// is drawn twice, once on each side of the map, like Scam's project(::Hammer).
bool unwrap(inout float l, float lmin, float lmax) {
  if (lmax - lmin <= PI) return uSide < 0.0;
  if (uSide < 0.0 && l > 0.5 * PI) l -= 2.0 * PI;
  if (uSide > 0.0 && l < -0.5 * PI) l += 2.0 * PI;
  return true;
}
vec2 mapScale() { return vec2(uSkyView.z * uViewport.y / uViewport.x, uSkyView.z); }
vec4 mapToClip(vec2 m) { return vec4((m - uSkyView.xy) * mapScale(), 0.0, 1.0); }
// depth on the sky map: the distance to the observer (NDC, and window coordinates)
float skyZ(float r) { return 1.999 * clamp(r / uSkyFar, 0.0, 1.0) - 0.9995; }
float skyDepth(float r) { return 0.5 * skyZ(r) + 0.5; }
vec2 clipToMap(vec2 c) { return c / mapScale() + uSkyView.xy; }
// the world direction seen at map position m (inverse Hammer projection)
vec3 mapDirection(vec2 m) {
  float z = sqrt(max(0.0, 1.0 - m.x * m.x / 16.0 - m.y * m.y / 4.0));
  float l = 2.0 * atan(z * m.x, 2.0 * (2.0 * z * z - 1.0));
  float phi = asin(clamp(z * m.y, -1.0, 1.0));
  return transpose(uSkyRot) * vec3(cos(phi) * sin(l), sin(phi), cos(phi) * cos(l));
}
// Depth cueing (aerial perspective): farther things lose their saturation,
// darken and fade towards the background, linearly over the depth of the selection.
// On a light background they do not darken, and fade further instead.
float depthCueT(float r) {
  return uDepthCue * clamp((r - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-6), 0.0, 1.0);
}
vec3 depthCue(vec3 c, float r) {
  float t = depthCueT(r);
  c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), t);   // desaturate
  float light = uBackgroundLight;
  c *= 1.0 - 0.5 * t * (1.0 - light);                           // darken
  return mix(c, uBackground, (0.4 + 0.25 * light) * t);         // and fade towards the background
}
// distance from the eye in 3D, from the observer on the sky map
// (along the line of sight on the slab map, where all rays are parallel)
bool ortho() { return uMode == 0 && dot(uOrthoDir, uOrthoDir) > 0.5; }
float viewDistance(vec3 p) { return ortho() ? dot(uCamPos - p, uOrthoDir) : distance(p, uMode == 0 ? uCamPos : uObserver); }
bool outsideMap(vec2 m) { vec2 e = m / vec2(2.0 * SQRT2, SQRT2); return dot(e, e) > 1.0; }
`;

const OIT_OUT = /* glsl */ `
layout(location = 0) out vec4 oAccum;
layout(location = 1) out vec4 oReveal;
uniform float uWeightMax;
// Weighted blended order-independent transparency (McGuire & Bavoil 2013):
// nearer fragments weigh more.
void writeOIT(vec4 c, float r) {
  float d = clamp(r / uDepthScale, 0.0, 1.0);
  float w = c.a * clamp(pow(1.0 - 0.9 * d, 4.0) * uWeightMax, 1e-2, uWeightMax);
  oAccum = vec4(c.rgb * w, c.a);
  oReveal = vec4(w, 0.0, 0.0, 0.0);
}
`;

const PALETTE = /* glsl */ `
uniform int uColourBy;        // 0: density, 1: distance from the observer, 2: flat
uniform int uWallStyle;       // 0: generic, 1: classic blue (wall_material), 2: thesis (wall_palette, for print)
uniform vec3 uRamp[${RAMP_STOPS}];      // the palette, sampled at equal steps
uniform vec2 uDensityRange;   // surface density range (h⁻¹Mpc): brightness and opacity, and colour by density
uniform vec2 uDistanceRange;  // distance range for colour by distance (h⁻¹Mpc)
uniform float uWallOpacity;
uniform float uWallShading;   // 0: unlit, 1: fully shaded
uniform vec3 uLightDir;       // towards the light, world space: from the viewer's upper left

// A wall lit from the upper left, on both faces: its tilt shows as brightness.
float wallShade(vec3 n) {
  float k = abs(dot(n, uLightDir));
  return mix(1.0, 0.35 + 0.9 * k, uWallShading);
}

float logScale(float v, float lo, float hi) { return clamp(log(v / lo) / log(hi / lo), 0.0, 1.0); }

vec3 ramp(float x) {
  float t = clamp(x, 0.0, 1.0) * float(${RAMP_STOPS - 1});
  int i = min(int(t), ${RAMP_STOPS - 2});
  return mix(uRamp[i], uRamp[i + 1], t - float(i));
}

// The colour comes from the palette at x, which follows the density, the
// distance, or is the middle of the palette (flat). Brightness and opacity grow
// with the surface density t, so dense walls stand out and thin ones recede
// whatever the colour shows; face-on walls (u = 1) stay faint, edge-on walls
// show. The classic and thesis styles keep the rules of wall_material and
// wall_palette in StructureFormation.jl's web_graphics.
vec4 wallColour(float sigma, float cosT, float r) {
  float t = clamp((sigma - uDensityRange.x) / (uDensityRange.y - uDensityRange.x), 0.0, 1.0);
  float u = clamp(abs(cosT), 0.0, 1.0);
  float logT = logScale(sigma / uDq, 2.0, 30.0);   // wall_material's own density scale
  float x = uColourBy == 0 ? (uWallStyle == 1 ? logT : t)
          : uColourBy == 1 ? clamp((r - uDistanceRange.x) / (uDistanceRange.y - uDistanceRange.x), 0.0, 1.0)
          : 0.5;
  vec3 c = ramp(x);
  if (uWallStyle == 1) return vec4((0.55 + 0.45 * u) * c, 0.03 + 0.5 * logT * logT);
  if (uWallStyle == 2) return vec4(c, 0.5 * (1.0 + t - u));
  return vec4(c * (0.45 + 0.55 * t), (0.2 + 0.8 * t) * (1.0 - 0.7 * u));
}
`;

// ---------------------------------------------------------------- walls

const WALL_VS = COMMON + /* glsl */ `
uniform sampler2D uPoints;
uniform usampler2D uTris;
uniform sampler2D uFaces;
uniform float uMinWall;
out vec3 vPos;
out vec2 vMap;
flat out vec4 vFace;
flat out float vType;
flat out vec3 vA, vB, vC;

vec3 point(uint i) { return texelFetch(uPoints, texel(int(i)), 0).xyz; }

void main() {
  int tri = gl_VertexID / 3, k = gl_VertexID - 3 * tri;
  uvec4 t = texelFetch(uTris, texel(tri), 0);
  int face = int(t.w);
  vFace = texelFetch(uFaces, texel(2 * face), 0);
  vType = texelFetch(uFaces, texel(2 * face + 1), 0).w;
  vA = point(t.x); vB = point(t.y); vC = point(t.z);
  vec3 p = k == 0 ? vA : (k == 1 ? vB : vC);
  vPos = p;
  vMap = vec2(0.0);
  if (vFace.w < uMinWall) { gl_Position = CULLED; return; }
  if (uMode == 0) { gl_Position = uViewProj * vec4(p, 1.0); return; }
  float la = skyLon(skyFrame(vA)), lb = skyLon(skyFrame(vB)), lc = skyLon(skyFrame(vC));
  vec3 c = skyFrame(p);
  float l = skyLon(c);
  if (!unwrap(l, min(la, min(lb, lc)), max(la, max(lb, lc)))) { gl_Position = CULLED; return; }
  vMap = hammer(l, c);
  gl_Position = mapToClip(vMap);
  gl_Position.z = skyZ(length(c));
}
`;

const wallFS = (query: string) => COMMON + QUERY_PRELUDE + PALETTE + OIT_OUT + query + /* glsl */ `
in vec3 vPos;
in vec2 vMap;
flat in vec4 vFace;
flat in float vType;
flat in vec3 vA, vB, vC;

void main() {
  vec3 pos = vPos;
  if (uMode == 1) {
    if (outsideMap(vMap)) discard;
    // A triangle drawn with straight edges on the map covers the wrong part of
    // the sky when it spans many degrees: find the true point on the triangle
    // along this line of sight, and drop pixels that miss it.
    vec3 n = vFace.xyz, dir = mapDirection(vMap);
    float den = dot(n, dir);
    if (abs(den) > 1e-6) {
      float t = dot(n, vA - uObserver) / den;
      if (t <= 0.0) discard;
      pos = uObserver + t * dir;
      float tol = -1e-4 * dot(vB - vA, vB - vA);
      if (dot(cross(vB - vA, pos - vA), n) < tol || dot(cross(vC - vB, pos - vB), n) < tol ||
          dot(cross(vA - vC, pos - vC), n) < tol) discard;
    }
  }
  if (!qSelect(pos, vFace.w, vType, 2.0)) discard;
  // the depth test against the clusters uses the true distance on the sky map
  gl_FragDepth = uMode == 1 ? skyDepth(distance(pos, uObserver)) : gl_FragCoord.z;
  vec3 d = pos - (uMode == 0 ? uCamPos : uObserver);
  float r = length(d);
  vec3 v = d / r;
  if (ortho()) { r = viewDistance(pos); v = -uOrthoDir; }
  vec4 c = wallColour(vFace.w, dot(vFace.xyz, v), distance(pos, uObserver));
  c.rgb = depthCue(c.rgb * wallShade(vFace.xyz), r);
  c.a = clamp(c.a * uWallOpacity, 0.0, 1.0);
  if (c.a < 1e-3) discard;
  writeOIT(c, r);
}
`;

// ---------------------------------------------------------------- filaments

const FILAMENT_VS = COMMON + /* glsl */ `
uniform sampler2D uFilaments;
uniform float uMinFilament;
uniform vec2 uFilRange;       // line density range of the width/opacity scale
uniform vec2 uFilWidth;       // width in px: w0 + w1 * x
uniform vec2 uFilAlpha;       // opacity: mix(a0, a1, x)
out vec3 vPos;
out vec2 vMap;
out float vSide;
flat out float vHalfWidth;
flat out float vAlpha;
flat out vec2 vCell;          // measure, type

float logScale(float v, float lo, float hi) { return clamp(log(v / lo) / log(hi / lo), 0.0, 1.0); }

void main() {
  int f = gl_VertexID / 6, k = gl_VertexID - 6 * f;
  vec4 a = texelFetch(uFilaments, texel(2 * f), 0);
  vec4 b = texelFetch(uFilaments, texel(2 * f + 1), 0);
  vCell = vec2(a.w, b.w);
  float t = (k == 1 || k == 4 || k == 5) ? 1.0 : 0.0;
  float s = (k == 2 || k == 3 || k == 5) ? 1.0 : -1.0;
  vSide = s;
  float x = logScale(a.w, uFilRange.x, uFilRange.y);
  // thinner with distance: a perspective size gradient, part of the depth cue
  vHalfWidth = 0.5 * (uFilWidth.x + uFilWidth.y * x) * (1.0 - 0.5 * depthCueT(viewDistance(0.5 * (a.xyz + b.xyz))));
  vAlpha = mix(uFilAlpha.x, uFilAlpha.y, x);
  vPos = mix(a.xyz, b.xyz, t);
  vMap = vec2(0.0);
  if (a.w < uMinFilament) { gl_Position = CULLED; return; }

  vec4 A, B;
  if (uMode == 0) {
    A = uViewProj * vec4(a.xyz, 1.0);
    B = uViewProj * vec4(b.xyz, 1.0);
    const float EPS = 1e-4;
    if (A.w < EPS && B.w < EPS) { gl_Position = CULLED; return; }
    if (A.w < EPS) A = mix(A, B, (EPS - A.w) / (B.w - A.w));
    if (B.w < EPS) B = mix(B, A, (EPS - B.w) / (A.w - B.w));
  } else {
    vec3 ca = skyFrame(a.xyz), cb = skyFrame(b.xyz);
    float la = skyLon(ca), lb = skyLon(cb), lo = min(la, lb), hi = max(la, lb);
    if (!unwrap(la, lo, hi) || !unwrap(lb, lo, hi)) { gl_Position = CULLED; return; }
    A = mapToClip(hammer(la, ca));
    B = mapToClip(hammer(lb, cb));
    A.z = skyZ(length(ca));
    B.z = skyZ(length(cb));
  }
  vec2 half_ = 0.5 * uViewport;
  vec2 sa = A.xy / A.w * half_, sb = B.xy / B.w * half_;
  vec2 dir = sb - sa;
  dir = length(dir) > 1e-6 ? normalize(dir) : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  vec4 Q = t > 0.5 ? B : A;
  float px = vHalfWidth + 1.0;                       // one pixel extra for antialiasing
  Q.xy += normal * s * px / half_ * Q.w;
  gl_Position = Q;
  if (uMode == 1) vMap = clipToMap(Q.xy);
}
`;

const filamentFS = (query: string) => COMMON + QUERY_PRELUDE + OIT_OUT + query + /* glsl */ `
uniform vec3 uFilColour;
in vec3 vPos;
in vec2 vMap;
in float vSide;
flat in float vHalfWidth;
flat in float vAlpha;
flat in vec2 vCell;

void main() {
  if (uMode == 1 && outsideMap(vMap)) discard;
  if (!qSelect(vPos, vCell.x, vCell.y, 1.0)) discard;
  float edge = clamp((1.0 - abs(vSide)) * (vHalfWidth + 1.0), 0.0, 1.0);
  float a = vAlpha * edge;
  if (a < 1e-3) discard;
  float r = viewDistance(vPos);
  writeOIT(vec4(depthCue(uFilColour, r), a), r);
}
`;

// ---------------------------------------------------------------- nodes

const NODE_VS = COMMON + /* glsl */ `
uniform sampler2D uNodes;
uniform float uMinNode;
uniform vec3 uNodeSize;       // px: a + b * cbrt(measure / m0)
uniform float uNodeWorld;     // 3D: radius in units of the Lagrangian radius cbrt(3m / 4π); 0 for pixel sizes
uniform float uMaxPointSize;
out vec3 vPos;
flat out vec2 vCell;
flat out float vSize;
flat out float vDepth;        // 3D: window depth of the sphere's front, so walls through the cluster don't slice it

void main() {
  vec4 a = texelFetch(uNodes, texel(2 * gl_VertexID), 0);
  vec4 b = texelFetch(uNodes, texel(2 * gl_VertexID + 1), 0);
  vPos = a.xyz;
  vCell = vec2(a.w, b.w);
  vSize = uNodeSize.x + uNodeSize.y * pow(max(a.w, 0.0) / uNodeSize.z, 1.0 / 3.0);
  if (a.w < uMinNode) { gl_Position = CULLED; return; }
  if (uMode == 0) {
    gl_Position = uViewProj * vec4(a.xyz, 1.0);
    if (uNodeWorld > 0.0) {
      // a sphere of fixed size in space: far clusters are drawn smaller
      float radius = uNodeWorld * pow(3.0 * max(a.w, 0.0) / (4.0 * PI), 1.0 / 3.0);
      // the projected diameter in pixels: perspective, 1 / (distance along the view axis)
      vSize = max(uNodeSize.x, radius * uFocal / max(gl_Position.w, 1e-6) * uViewport.y);
      vec4 front = uViewProj * vec4(a.xyz + radius * (ortho() ? uOrthoDir : normalize(uCamPos - a.xyz)), 1.0);
      vDepth = clamp(0.5 * front.z / front.w + 0.5, 0.0, 1.0);
    } else {
      vDepth = 0.5 * gl_Position.z / gl_Position.w + 0.5;
    }
  } else {
    vec3 c = skyFrame(a.xyz);
    vec2 m = hammer(skyLon(c), c);
    gl_Position = outsideMap(m) ? CULLED : mapToClip(m);
    gl_Position.z = skyZ(length(c));
  }
  vSize = min(vSize, uMaxPointSize - 2.0);
  gl_PointSize = vSize + 2.0;
}
`;

const nodeFS = (query: string) => COMMON + QUERY_PRELUDE + query + /* glsl */ `
uniform vec4 uNodeColour;
in vec3 vPos;
flat in vec2 vCell;
flat in float vSize;
flat in float vDepth;
out vec4 oColour;

void main() {
  if (!qSelect(vPos, vCell.x, vCell.y, 0.0)) discard;
  float r = length(gl_PointCoord - 0.5) * (vSize + 2.0);   // px from the centre
  float R = 0.5 * vSize;
  if (r > R + 0.5) discard;
  float outline = clamp(0.2 * vSize, 0.4, 1.0);            // thin black outline, as in the thesis maps
  float fill = clamp(R - outline - r + 0.5, 0.0, 1.0);
  float cover = clamp(R - r + 0.5, 0.0, 1.0);
  gl_FragDepth = uMode == 0 ? vDepth : gl_FragCoord.z;
  vec3 colour = uNodeColour.rgb;
  if (uMode == 0) {
    // shade the disc as a sphere lit from the viewer's upper left
    vec2 q = clamp(r / max(R, 1e-3), 0.0, 1.0) * normalize(gl_PointCoord - 0.5 + 1e-6);
    vec3 n = vec3(q.x, -q.y, sqrt(max(0.0, 1.0 - dot(q, q))));
    colour *= 0.55 + 0.45 * max(0.0, dot(n, normalize(vec3(-0.4, 0.5, 0.75))));
  }
  oColour = vec4(depthCue(mix(vec3(0.0), colour, fill), viewDistance(vPos)), uNodeColour.a * cover);
}
`;

// ---------------------------------------------------------------- catalogue markers

const CATALOGUE_VS = COMMON + /* glsl */ `
uniform sampler2D uCatalogue;
uniform vec2 uMarkerSize;     // px: a + b * size
out vec3 vPos;
flat out vec2 vCell;          // cz, type
flat out float vSize;

void main() {
  vec4 a = texelFetch(uCatalogue, texel(2 * gl_VertexID), 0);
  vec4 b = texelFetch(uCatalogue, texel(2 * gl_VertexID + 1), 0);
  vPos = a.xyz;
  vCell = vec2(a.w, b.y);
  vSize = uMarkerSize.x + uMarkerSize.y * b.x;
  gl_PointSize = vSize + 2.0;
  if (uMode == 0) { gl_Position = uViewProj * vec4(a.xyz, 1.0); return; }
  vec3 c = skyFrame(a.xyz);
  vec2 m = hammer(skyLon(c), c);
  gl_Position = outsideMap(m) ? CULLED : mapToClip(m);
  gl_Position.z = skyZ(length(c));
}
`;

const catalogueFS = (query: string) => COMMON + QUERY_PRELUDE + query + /* glsl */ `
uniform vec4 uMarkerColour;
uniform int uRing;            // 0: filled dot, 1: ring
in vec3 vPos;
flat in vec2 vCell;
flat in float vSize;
out vec4 oColour;

void main() {
  if (!qSelect(vPos, vCell.x, vCell.y, -1.0)) discard;
  float r = length(gl_PointCoord - 0.5) * (vSize + 2.0);   // px from the centre
  float R = 0.5 * vSize;
  float cover = clamp(R - r + 0.5, 0.0, 1.0);
  if (uRing == 1) cover *= clamp(r - (R - 1.6) + 0.5, 0.0, 1.0);   // a 1.6 px ring
  if (cover <= 0.0) discard;
  oColour = vec4(depthCue(uMarkerColour.rgb, viewDistance(vPos)), uMarkerColour.a * cover);
}
`;

// ---------------------------------------------------------------- overlay lines

const OVERLAY_VS = COMMON + /* glsl */ `
in vec3 aPos;
in vec3 aOther;
in vec4 aColour;
uniform int uSpace;           // 0: world points, 1: sky directions, 2: map coordinates
out vec4 vColour;
out vec2 vMap;

void main() {
  vColour = aColour;
  vMap = vec2(0.0);
  if (uSpace == 0) { gl_Position = uViewProj * vec4(aPos, 1.0); return; }
  if (uSpace == 2) { vMap = aPos.xy; gl_Position = mapToClip(aPos.xy); return; }
  vec3 c = uSkyRot * aPos, o = uSkyRot * aOther;
  float l = skyLon(c), lo = skyLon(o);
  if (!unwrap(l, min(l, lo), max(l, lo))) { gl_Position = CULLED; return; }
  vMap = hammer(l, c);
  gl_Position = mapToClip(vMap);
}
`;

const OVERLAY_FS = COMMON + /* glsl */ `
uniform int uSpace;
in vec4 vColour;
in vec2 vMap;
out vec4 oColour;
void main() {
  if (uSpace == 1 && outsideMap(vMap * 0.9995)) discard;
  oColour = vColour;
}
`;

// ---------------------------------------------------------------- composite

const COMPOSITE_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uAccum;
uniform sampler2D uReveal;
uniform sampler2D uOpaque;    // background and clusters
out vec4 oColour;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 accum = texelFetch(uAccum, p, 0);
  float weight = texelFetch(uReveal, p, 0).r;
  float reveal = accum.a;                        // product of (1 - alpha)
  vec3 colour = accum.rgb / max(weight, 1e-6);
  oColour = vec4(mix(colour, texelFetch(uOpaque, p, 0).rgb, reveal), 1.0);
}
`;

export const shaders = {
  wall: (q: string) => [WALL_VS, wallFS(q)] as const,
  filament: (q: string) => [FILAMENT_VS, filamentFS(q)] as const,
  node: (q: string) => [NODE_VS, nodeFS(q)] as const,
  catalogue: (q: string) => [CATALOGUE_VS, catalogueFS(q)] as const,
  overlay: () => [OVERLAY_VS, OVERLAY_FS] as const,
  composite: () => [COMPOSITE_VS, COMPOSITE_FS] as const,
};
