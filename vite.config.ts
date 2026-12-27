import { defineConfig } from "vite";

// Discord proxies the Activity iframe from the app origin at `/`. Relative URLs
// keep the same asset paths working both under that proxy and on GitHub Pages.
export default defineConfig({
  base: "./",
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    target: "es2022",
  },
});
