import { defineConfig } from "vite";

// On GitHub Pages the site lives under /<repo>/: CI sets VITE_BASE=/<repo>/ and
// SITE_URL=https://<owner>.github.io/<repo>/ (see .github/workflows/pages.yml).
const base = process.env.VITE_BASE ?? "/";
const siteUrl = process.env.SITE_URL ?? base;

export default defineConfig({
  base,
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  plugins: [
    {
      // Link previews (og:image, og:url) need absolute URLs.
      name: "site-url",
      transformIndexHtml: (html) => html.replaceAll("%SITE_URL%", siteUrl),
    },
  ],
});
