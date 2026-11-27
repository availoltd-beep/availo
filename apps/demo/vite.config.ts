import { resolve } from "node:path";
import { defineConfig } from "vite";

/**
 * The clickable demo page: the driver and gate apps side by side, built in demo
 * mode into driver/ and gate/ beside this page, with a stand-in server here.
 */
export default defineConfig({
  base: "./",
  build: {
    rollupOptions: { input: { index: resolve(import.meta.dirname, "index.html"), pay: resolve(import.meta.dirname, "pay.html") } },
  },
  preview: { port: 4180, strictPort: true },
});
