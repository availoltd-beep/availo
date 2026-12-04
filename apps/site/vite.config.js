import { resolve } from "node:path";
import { defineConfig } from "vite";

// Two pages: the home page and the "List your parking" form.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        list: resolve(import.meta.dirname, "list-your-parking/index.html"),
      },
    },
  },
});
