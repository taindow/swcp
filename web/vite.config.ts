import { defineConfig } from "vite";

// On GitHub Pages the site lives under /<repo>/; set VITE_BASE=/swcp/ in CI.
export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
