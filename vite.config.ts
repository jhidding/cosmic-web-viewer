import { defineConfig } from "vite";

// `base: "./"` keeps the build relocatable, so dist/ can be served from any
// static host (GitHub Pages, a Zenodo-adjacent site, a local folder).
export default defineConfig({
  base: "./",
  worker: { format: "es" },
});
