import { resolve } from "node:path";
import { defineConfig } from "vite";

// The home page, the two Parking pages and the two Health Safety pages.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        list: resolve(import.meta.dirname, "list-your-parking/index.html"),
        health: resolve(import.meta.dirname, "health/index.html"),
        training: resolve(import.meta.dirname, "health/enquire/index.html"),
      },
    },
  },
});
