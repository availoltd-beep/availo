import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The operations console (US-139). Desktop-first; not installed and not offline: every action needs the server.
export default defineConfig(({ mode }) => ({
  base: mode === "demo" ? "./" : "/",
  plugins: [react()],
  server: { port: 5175, strictPort: true },
  preview: { port: 4175, strictPort: true },
}));
