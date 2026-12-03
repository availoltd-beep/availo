import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// NFR-ARC-07: an installable web app with no native-only dependency.
export default defineConfig(({ mode }) => ({
  // The demo is served from a sub-folder of a hosted page, with no service worker.
  base: mode === "demo" ? "./" : "/",
  plugins: [
    react(),
    mode !== "demo" && VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      manifest: {
        name: "Availo",
        short_name: "Availo",
        description: "Choose a location and reserve parking.",
        start_url: "/",
        display: "standalone",
        background_color: "#F4F6FA",
        theme_color: "#0E1A36",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // The app shell and fonts are precached so an issued pass opens with no signal (NFR-OFF-06).
        globPatterns: ["**/*.{js,css,html,woff2,png,svg}"],
        navigateFallback: "index.html",
        // API responses are never cached by the service worker; the app keeps what it needs itself.
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
}));
