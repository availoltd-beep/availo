import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@availo/ui/styles.css";
import { initErrorReporting } from "@availo/ui/errors";
import "./console.css";
import { App } from "./App.js";

function start() {
  createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
}

// The clickable demo (vite --mode demo) swaps the network for a stand-in server on the page around the app.
if (import.meta.env.VITE_DEMO) {
  void import("@availo/demo/shim").then(({ installDemo }) => {
    if (installDemo("console", (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, ""))) start();
  });
} else {
  void initErrorReporting("console", import.meta.env.VITE_SENTRY_DSN);
  start();
}
