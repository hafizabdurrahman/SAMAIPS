import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import ComingSoon from "./ComingSoon";

// Apply the saved (or device) theme before the first render, so the loader matches too
let saved: string | null = null;
try { saved = localStorage.getItem("theme-choice"); } catch { /* storage unavailable */ }
document.documentElement.dataset.theme =
  saved ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ComingSoon />
  </StrictMode>
);