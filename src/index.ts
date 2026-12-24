// Application entry point: initializes AppController, switches between Base and Consumer PWA views,
// manages theme + toast notifications, and registers the offline Service Worker.

import { AppController, AppState } from "./controller";
import type { ThemePreference, ViewMode } from "./storage";
import { AppView } from "./ui/app-view";
import { BaseView } from "./ui/base-view";

const rootEl = document.getElementById("app-root")!;
const toastContainer = document.getElementById("toast-container")!;
const modeBaseBtn = document.getElementById("mode-base-btn") as HTMLButtonElement;
const modeAppBtn = document.getElementById("mode-app-btn") as HTMLButtonElement;

const controller = new AppController();
const baseView = new BaseView(rootEl, controller);
const appView = new AppView(rootEl, controller);

let currentMode: ViewMode | null = null;

function applyTheme(mode: ViewMode, theme: ThemePreference) {
  document.documentElement.dataset.viewMode = mode;
  if (mode === "base") {
    document.documentElement.dataset.theme = "light";
    return;
  }
  const resolved =
    theme === "system"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  document.documentElement.dataset.theme = resolved;
}

function render(state: AppState) {
  const mode = state.settings.viewMode;
  applyTheme(mode, state.settings.theme);

  modeBaseBtn.classList.toggle("active", mode === "base");
  modeAppBtn.classList.toggle("active", mode === "app");

  if (mode !== currentMode) {
    if (currentMode === "base") baseView.unmount();
    if (currentMode === "app") appView.unmount();
    currentMode = mode;
    if (mode === "base") baseView.mount();
    if (mode === "app") appView.mount();
  }

  if (mode === "base") {
    baseView.render(state);
  } else {
    appView.render(state);
  }
}

// Toast presentation shared across views
controller.alerts.onToast((toast) => {
  const el = document.createElement("div");
  el.className = `toast toast-${toast.type}`;
  el.textContent = toast.message;
  toastContainer.appendChild(el);

  setTimeout(() => {
    el.classList.add("toast-fade-out");
    setTimeout(() => el.remove(), 280);
  }, toast.durationMs);
});

modeBaseBtn.addEventListener("click", () => {
  void controller.setViewMode("base");
});
modeAppBtn.addEventListener("click", () => {
  void controller.setViewMode("app");
});

// React to OS theme changes when theme === "system"
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
  render(controller.getState());
});

// Allow ?mode=app or ?mode=base URL override on launch
async function boot() {
  controller.subscribe(render);
  await controller.init();

  const urlMode = new URLSearchParams(window.location.search).get("mode");
  if (urlMode === "app" || urlMode === "base") {
    await controller.setViewMode(urlMode);
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register(new URL("sw.js", import.meta.url), { type: "module" })
      .catch((err: Error) => {
        console.warn("Service Worker registration skipped:", err.message);
      });
  }
}

void boot();
