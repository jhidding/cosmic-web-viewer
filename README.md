# Cosmic web viewer

A static, browser-only viewer for the adhesion-model cosmic web written by
`write_vtp` in [StructureFormation.jl](../StructureFormation.jl). Download a
`.vtp` file (e.g. from Zenodo), drop it on the page, and explore it in 3D or as
a Hammer sky map seen from the observer. Nothing is uploaded: the file is read
in a Web Worker and drawn with WebGL2.

It runs at <https://jhidding.github.io/cosmic-web-viewer/>, built and
deployed by `.github/workflows/pages.yml` on every push to `main`.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/, deployable anywhere (GitHub Pages, …)
node scripts/smoke.mjs path/to/web.vtp out/   # headless check + screenshots (needs a build)
node scripts/smoke_large.mjs path/to/large.vtp out/   # the same for a web loaded by selection
```

## What it does

- **Reads VTK PolyData** with appended raw data, uncompressed or zlib
  (`compress = true`), with UInt32 or UInt64 headers: nodes as verts,
  filaments as lines, walls as polygons, and the cell data `type`,
  `measure` (and `velocity`), and the field data `L`, `N`, `time`.
  The file is read a range at a time (`Blob.slice`), never whole.
- **Large webs are loaded by selection.** A web whose tables would not fit
  the GPU's textures or 1.5 GB (the full ALPT web of a 384³ box: 2 GB,
  37 M walls) opens with its clusters only. Applying a query then streams
  the walls and filaments from the file and keeps those with a vertex
  inside the selection (a filament segment with an end inside), which the
  shaders then cut exactly; a cell that crosses the edge of the selection
  with no vertex inside it is missed, which only matters for selections
  about a lattice cell across. On the 2 GB web, `dist < 40` (1.7 M walls)
  takes about 5 s and a 25° cone about 8 s; a query that selects too much
  is refused with a message, and the previous selection stays. Queries on
  the position alone are evaluated once per point.
- **3D view**: orbit (drag), pan (right/shift-drag), zoom (wheel), and a
  turntable that turns the camera about SGZ once a minute.
- **Sky map**: the Hammer projection of Scam's `Camera(observer, observer +
  centre, north)`, centred on any RA/Dec, l/b or SGL/SGB (drag to move, wheel
  to zoom, double-click to centre), with the frame's north up or the map
  turned about its centre (the rotate angle, or right/shift-drag around the
  centre; a change of frame keeps the map as it is), with the RA/Dec grid, galactic plane and
  zone of avoidance of the thesis maps. Primitives across the back seam are
  drawn on both sides of the map. The celestial poles are marked with a
  circled N and S, and the equator at 0h, 6h, 12h and 18h; zoomed in, the
  grid gets finer and its RA and Dec are labelled along the bottom and left
  edges of the view.
- **Slab map**: when the selection is a slab, a map of it face-on, without
  perspective, with a scale bar and the SG axes as they lie in the map (drag
  to pan, wheel to zoom about the pointer). Slabs across SGX, SGY and SGZ are
  seen with the axes of the atlas slices; "Other side" mirrors the map, and
  it can be turned about its centre (the rotate angle, or right/shift-drag).
  It follows the slab as it moves, and fits itself again when it turns. The
  box of the data and the selection's outline are not drawn there. A frame
  clips the map, as the axes of a plot, with its limits typed in or set by
  dragging and zooming; when the slab is across an axis and the map is turned
  by a multiple of 90°, the frame's edges are SG axes, labelled with ticks
  (coordinates relative to the observer), and the limits are SG coordinates.
- **Wall colours**: colour by density, by distance from the observer, or
  flat, in either view, with a choice of palette (optionally reversed): red to
  yellow (the default, made for the dark background), Tol's sunset (the
  red–yellow–blue `:tol_sunset` of the density plots), viridis, magma,
  inferno, plasma, cividis, a red-to-blue rainbow (the distance palette of
  `web_graphics.md`), and from `web_graphics.md` the classic blue
  `wall_material` and the thesis `wall_palette` (made for print on white:
  there darker means denser). Whatever the colour shows, brightness and
  opacity grow with surface density, so dense walls stand out. Walls are lit
  from the viewer's upper left, on both faces, so their tilt shows.
- **Other colours**: filaments, clusters, the two catalogues (markers and
  labels) and the named clusters each have a colour box that opens the
  colour picker. Filaments are bold or fine (the thesis style, opacity growing
  with cross-section), with logarithmic width; cluster markers are sized by
  `cbrt(mass)`.
- **Light or dark background**: on a light background, for figures in print,
  the grid, box and label halos turn dark, the colours still at their dark
  defaults move to darker ones (a colour of one's own stays), and the depth
  cue fades without darkening.
- **Depth cue**: farther walls, filaments and clusters lose their saturation,
  darken (on a dark background) and fade towards the background, and filaments
  thin, over the depth of the selection (from the eye in 3D, from the observer
  on the sky map).
- **Transparency** is order independent (weighted blended OIT, McGuire &
  Bavoil 2013), so millions of translucent walls need no sorting. Clusters
  are drawn first as opaque markers into a depth buffer that the walls and
  filaments are tested against, so nearer walls veil them and farther ones
  do not cover them; on the sky map the depth is the distance to the
  observer. In 3D, clusters are shaded spheres of a fifth of their
  Lagrangian radius (about the virial radius, at least 3 px), drawn in
  true perspective. "Draw on top of walls"
  restores the marker style of the thesis maps.
- **Selection builder**: a form for a sphere, a shell or a cone around the
  observer, or a slab (across an SG axis, through three points, or at a point
  with a normal), and which kinds of objects to include. A point is typed as
  `x, y, z` (SG, h⁻¹Mpc from the observer), the cone's direction as
  `lon, lat` in its frame, and either as a name, offered as you type:
  a well-known cluster, an Abell cluster, a 2MRS galaxy, an atlas void or a
  Tully et al. minimum, at its place in the view (catalogue objects in
  redshift space). The query holds the numbers; a comment line above it keeps
  the names, e.g. `-- slab through: Virgo; Perseus; Centaurus` or
  `-- cone towards: Coma`, and the form shows them again as long as they
  still give the same numbers.
  It writes the ADQL below, which stays what is applied, saved and shared; a
  query of the same form, typed or from the examples, is read back into the
  form. On a web loaded whole a change applies at once; on a large file it
  waits for Apply. The region is outlined in the view (a wire sphere, the
  spheres of a shell, a cone with its end rings, the slab as a box; the cone
  and a sphere seen from outside also on the sky map), so one can see what a
  selection takes in before streaming a large file for it.
- **Selection in ADQL**, compiled to GLSL and evaluated per pixel, so
  conditions on position cut walls and filaments exactly (`by = :cut`):

  ```sql
  SELECT * FROM web
  WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 54.62, -35.45, 20)) = 1
    AND dist BETWEEN 10 AND 40
    AND (type <> 'wall' OR qmeasure > 4)
  ```

  Columns: `sgx sgy sgz` (relative to the observer), `dist`, `ra dec`,
  `glon glat`, `sgl sgb`, `measure`, `qmeasure` (lattice units), `type`, `dim`.
- **Catalogues**: the 2MRS galaxies (Huchra et al. 2012) and the Abell
  clusters with a redshift (Abell, Corwin & Olowin 1989; redshifts from the
  HEASARC ABELL table), at d = cz/100 h⁻¹Mpc from the observer, in the Local
  Group frame by default (the frame of the KIGEN reconstruction, see the
  galaxies chapter of StructureFormation.jl), or heliocentric or CMB. They are
  in redshift space, so clusters show fingers of god. Galaxies are dots,
  Abell clusters rings; Abell clusters and named galaxies brighter than a
  chosen Kₛ are labelled, with overlapping labels left out. In the selection
  they are rows of type `'galaxy'` and `'abell'`, with cz as their measure,
  and the labels follow the selection too: the query is compiled to
  JavaScript as well as to GLSL.
- **Named voids** of the atlas in the author's thesis (Hidding 2018, appendix A),
  labelled after Fairall (1998): 24 ellipsoids in real space around the Local
  Group, each drawn as its three principal ellipses with its name, in 3D and
  on the sky map, when its centre is in the selection. They were read by eye
  from the labels of the atlas slices, so they are a first estimate; the
  catalogue (`public/catalogues/voids.json`) is a copy of
  StructureFormation.jl's `data/void_atlas.json`, which describes how it was
  made and checked (the chapter "A catalogue of named voids"). As a separate
  layer, the density minima in and around the Local Void of Tully et al.
  (2019), points with their names (`tully2019_minima.json`, from
  `data/tully2019_void_minima.json`).
- **Export**: PNG, and the view (camera, observer, query, style) as JSON, to
  redo a view at publication quality with Scam. The PNG is cut to the sky
  map's ellipse, or to the slab map's frame (or data). By default it holds
  the web alone on a transparent background, separated exactly by drawing it
  on black and on white; with "labels and decorations" it is the view as
  seen, with labels, grid labels, frame, axes and legend, on the background.
- **Saved views**: every setting of the panel, the selection, the observer
  and the cameras, saved by name in the browser (localStorage), or
  downloaded as a `.json` file and opened again, on another computer too.
  With "style and limits only", only the look is kept (walls, filaments,
  clusters and catalogues with their colours, ranges and limits, the depth
  cue and background), optionally with the camera: loading it on another web
  or selection keeps those as they are, for a fair comparison.

The catalogues are in `public/catalogues/` (1.5 MB, loaded when first shown);
`node scripts/fetch_catalogues.mjs` downloads and converts 2MRS and Abell
again (the voids and minima are copied from StructureFormation.jl by hand).

## How it is built

TypeScript, Vite and plain WebGL2; the only runtime dependency is `fflate`
(zlib). No Rust/wasm and no three.js: nearly all the work happens in shaders.

| file | role |
|---|---|
| `src/vtp.ts` | VTP reader: XML header, then any range of an appended array, raw or zlib |
| `src/build.ts` | fan-triangulates walls, splits polylines, packs texture tables; streams the selection of a large web |
| `src/worker.ts` | runs both off the main thread; keeps a large file open for the next selection |
| `src/shaders.ts` | projections, palettes, OIT; all geometry is fetched by `gl_VertexID` |
| `src/query.ts` | ADQL subset → GLSL `qSelect(pos, measure, type, dim)`, and the same in JavaScript |
| `src/builder.ts` | the selection form: sphere, shell, cone and slab queries, written and read back |
| `src/region.ts` | the outline of the selection form's region, in 3D and on the sky |
| `src/catalogues.ts`, `src/labels.ts` | 2MRS and Abell positions, label placement |
| `src/landmarks.ts`, `src/voids.ts` | named clusters; the named voids of the thesis atlas |
| `src/renderer.ts` | OIT pass, composite, overlays, nodes |
| `src/camera.ts`, `src/coords.ts`, `src/overlay.ts` | cameras, sky frames, grid lines |

The renderer has no vertex buffers: points, triangles (`a, b, c, face`),
faces (normal, measure, centroid, type), filaments and nodes are RGBA float/uint
textures 4096 texels wide, and each vertex shader looks its data up. The 66 MB
KIGEN slab (1.9 M points, 1.2 M walls → 3.6 M triangles, 408 k filaments)
takes about 140 MB of GPU memory and loads in about 1.5 s.

In the sky map, each wall pixel is placed exactly: the line of sight through
the pixel is intersected with the wall's plane, so queries, distances and
colours are right even for walls spanning many degrees.

## Not yet done

- **Coverage of large nearby walls on the sky map.** Their pixels are placed
  correctly, but a triangle drawn with straight edges on the map can miss part
  of its true, curved footprint. Fix: subdivide triangles larger than ~1° on
  the sky (once per observer, in the worker).
- **Offline compression / merging small faces.** A Julia step that merges
  coplanar neighbouring walls of similar density (never across a filament)
  and writes quantised, meshopt-compressed data would shrink files and
  overdraw. The viewer reads the plain VTP for now.
- **ADQL**: `BOX`, `POLYGON`, `INTERSECTS`, velocity columns, `TOP`; labels
  on the map; picking a structure to inspect it.
- Filaments on the sky map are straight in map space (fine for short segments).
