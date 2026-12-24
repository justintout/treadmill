// Toggleable consumer-grade mobile-first PWA view powered by the same AppController.

import type { AppController, AppState } from "../controller";
import { DEFAULT_SPEED_RANGE } from "../ftms";
import {
  WORKOUT_PROGRAMS,
  programEstimatedDistanceKm,
  programTotalDuration,
} from "../programs";
import type { ThemePreference } from "../storage";
import type { Session } from "../transport";
import {
  UnitSystem,
  displayDistanceToKm,
  displaySpeedToKmph,
  displayWeightToKg,
  distanceUnitLabel,
  formatDistance,
  formatDuration,
  formatGoalMinutes,
  formatPace,
  formatSpeed,
  kgToDisplayWeight,
  kmToDisplayDistance,
  kmphToDisplaySpeed,
  speedUnitLabel,
  weightUnitLabel,
} from "../units";
import { ManagedChart, renderSessionChart, renderSummaryChart } from "./charts";
import {
  computeMilestones,
  downloadTextFile,
  escapeHtml,
  formatBytes,
  formatShortDate,
  pickJsonFile,
  renderProgramProfileSvg,
  renderSparklineSvg,
  renderSpeedGaugeSvg,
} from "./helpers";

type AppTab = "walk" | "programs" | "history" | "insights" | "settings";

type PresetDef = {
  id: string;
  label: string;
  ratio: number;
};

const SPEED_PRESETS: PresetDef[] = [
  { id: "stroll", label: "Stroll", ratio: 0.2 },
  { id: "desk", label: "Desk", ratio: 0.42 },
  { id: "brisk", label: "Brisk", ratio: 0.7 },
  { id: "stride", label: "Stride", ratio: 0.94 },
];

export class AppView {
  private root: HTMLElement;
  private controller: AppController;
  private activeTab: AppTab = "walk";
  private selectedSession: Session | null = null;
  private sessionChart = new ManagedChart();
  private summaryChart = new ManagedChart();
  private mounted = false;
  private lastUnit: UnitSystem | null = null;
  private lastSessionsSig = "";
  private lastThemeDark: boolean | null = null;

  constructor(root: HTMLElement, controller: AppController) {
    this.root = root;
    this.controller = controller;
  }

  mount() {
    if (this.mounted) return;
    this.mounted = true;
    this.root.innerHTML = this.buildMarkup();
    this.bindEvents();
  }

  unmount() {
    if (!this.mounted) return;
    this.sessionChart.dispose();
    this.summaryChart.dispose();
    this.root.innerHTML = "";
    this.mounted = false;
    this.lastUnit = null;
    this.lastSessionsSig = "";
    this.lastThemeDark = null;
  }

  private q<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`AppView element missing: ${selector}`);
    return el;
  }

  private isDarkActive(theme: ThemePreference): boolean {
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  }

  private presetSpeedKmph(ratio: number, state: AppState): number {
    const range = state.deviceInfo?.speedRange ?? DEFAULT_SPEED_RANGE;
    const raw = range.minKmph + (range.maxKmph - range.minKmph) * ratio;
    return Math.round(raw * 10) / 10;
  }

  private buildMarkup(): string {
    return `
      <div class="pwa-shell">
        <header class="pwa-topbar">
          <div class="pwa-brand">
            <span class="pwa-logo-mark" aria-hidden="true"></span>
            <span class="pwa-brand-name">Stride</span>
          </div>
          <div class="pwa-conn-pill" id="pwa-conn-pill">
            <span class="status-dot status-disconnected" id="pwa-conn-dot"></span>
            <span id="pwa-conn-text">Offline</span>
          </div>
        </header>

        <main class="pwa-main">
          <!-- WALK TAB -->
          <section class="pwa-tab-panel" data-panel="walk">
            <div id="pwa-disconnected-hero" class="pwa-hero-card">
              <div class="pwa-hero-icon" aria-hidden="true">
                <svg viewBox="0 0 64 64" width="52" height="52">
                  <rect x="6" y="42" width="52" height="10" rx="5" fill="currentColor" opacity="0.2" />
                  <path d="M14 44 L44 44 L54 20" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none" />
                  <circle cx="16" cy="47" r="3" fill="currentColor" />
                  <circle cx="48" cy="47" r="3" fill="currentColor" />
                </svg>
              </div>
              <h2>Ready to walk</h2>
              <p class="pwa-hero-copy">
                Connect your FTMS walking pad over Bluetooth, or launch the built-in virtual treadmill to explore live controls, programs, and analytics.
              </p>
              <div class="pwa-hero-actions">
                <button id="pwa-connect-ble" class="pwa-btn pwa-btn-primary">Connect Treadmill</button>
                <button id="pwa-connect-sim" class="pwa-btn pwa-btn-secondary">Try Virtual Treadmill</button>
              </div>
              <p id="pwa-ble-note" class="pwa-micro-note hidden">
                Web Bluetooth requires Chrome or Edge. The virtual treadmill works in every browser.
              </p>
            </div>

            <div id="pwa-cockpit" class="pwa-cockpit hidden">
              <div id="pwa-reconnect-banner" class="pwa-banner hidden">
                <span id="pwa-reconnect-text">Reconnecting...</span>
                <button id="pwa-cancel-reconnect" class="pwa-btn-link">Cancel</button>
              </div>

              <div id="pwa-sim-strip" class="pwa-sim-strip hidden">
                <span class="pwa-sim-label">Virtual Belt</span>
                <div class="pwa-sim-controls">
                  <button class="pwa-chip sim-scale-btn" data-scale="1">1x</button>
                  <button class="pwa-chip sim-scale-btn" data-scale="5">5x</button>
                  <button class="pwa-chip sim-scale-btn" data-scale="10">10x</button>
                  <button class="pwa-chip" id="pwa-sim-drop">Drop Link</button>
                  <button class="pwa-chip pwa-chip-danger" id="pwa-disconnect-sim">Disconnect</button>
                </div>
              </div>

              <div id="pwa-ble-strip" class="pwa-sim-strip hidden">
                <span class="pwa-sim-label" id="pwa-ble-device-name">Treadmill</span>
                <button class="pwa-chip pwa-chip-danger" id="pwa-disconnect-ble">Disconnect</button>
              </div>

              <!-- Active Program HUD -->
              <div id="pwa-program-hud" class="pwa-program-hud hidden">
                <div class="pwa-program-hud-top">
                  <div>
                    <div class="pwa-program-hud-name" id="pwa-prog-name"></div>
                    <div class="pwa-program-hud-seg" id="pwa-prog-seg"></div>
                  </div>
                  <div class="pwa-program-hud-actions">
                    <button id="pwa-prog-skip" class="pwa-chip">Skip</button>
                    <button id="pwa-prog-stop" class="pwa-chip pwa-chip-danger">End</button>
                  </div>
                </div>
                <div class="pwa-progress-track">
                  <div class="pwa-progress-fill" id="pwa-prog-bar"></div>
                </div>
              </div>

              <!-- Instrument Speed Dial -->
              <div class="pwa-gauge-card">
                <div class="pwa-gauge-wrap">
                  <div id="pwa-gauge-svg"></div>
                  <div class="pwa-gauge-readout">
                    <div class="pwa-status-tag" id="pwa-live-status">Idle</div>
                    <div class="pwa-speed-num" id="pwa-live-speed">0.0</div>
                    <div class="pwa-speed-unit" id="pwa-live-speed-unit">mph</div>
                    <div class="pwa-target-chip">
                      Target <strong id="pwa-live-target">0.6</strong>
                    </div>
                  </div>
                </div>

                <!-- Speed Stepper + Presets -->
                <div id="pwa-speed-controls" class="pwa-speed-controls">
                  <div class="pwa-stepper-row">
                    <button id="pwa-step-down-lg" class="pwa-step-btn pwa-step-sm" aria-label="Decrease speed 0.5">−.5</button>
                    <button id="pwa-step-down" class="pwa-step-btn" aria-label="Decrease speed">−</button>
                    <button id="pwa-transport-main" class="pwa-transport-btn" data-action="start">Start</button>
                    <button id="pwa-step-up" class="pwa-step-btn" aria-label="Increase speed">+</button>
                    <button id="pwa-step-up-lg" class="pwa-step-btn pwa-step-sm" aria-label="Increase speed 0.5">+.5</button>
                  </div>

                  <div id="pwa-secondary-transport" class="pwa-secondary-transport hidden">
                    <button id="pwa-pause-btn" class="pwa-btn pwa-btn-ghost">Pause</button>
                    <button id="pwa-stop-btn" class="pwa-btn pwa-btn-danger-soft">Finish Workout</button>
                  </div>

                  <div class="pwa-presets-grid" id="pwa-presets-grid"></div>
                </div>
              </div>

              <!-- Live Telemetry Cards -->
              <div class="pwa-metrics-grid">
                <div class="pwa-metric-card">
                  <span class="pwa-metric-label">Distance</span>
                  <div class="pwa-metric-val">
                    <span id="pwa-m-dist">0.00</span>
                    <small id="pwa-m-dist-unit">mi</small>
                  </div>
                </div>
                <div class="pwa-metric-card">
                  <span class="pwa-metric-label">Elapsed</span>
                  <div class="pwa-metric-val" id="pwa-m-time">0:00:00</div>
                </div>
                <div class="pwa-metric-card">
                  <span class="pwa-metric-label">Steps <span id="pwa-m-cadence" class="pwa-muted"></span></span>
                  <div class="pwa-metric-val" id="pwa-m-steps">0</div>
                </div>
                <div class="pwa-metric-card">
                  <span class="pwa-metric-label">Pace</span>
                  <div class="pwa-metric-val pwa-metric-sm" id="pwa-m-pace">--:--</div>
                </div>
                <div class="pwa-metric-card pwa-metric-span2">
                  <span class="pwa-metric-label">Calories</span>
                  <div class="pwa-metric-val">
                    <span id="pwa-m-kcal">0</span>
                    <small>kcal</small>
                  </div>
                </div>
              </div>

              <!-- Real-time Speed Sparkline -->
              <div class="pwa-card pwa-sparkline-card">
                <div class="pwa-card-head">
                  <span>Live Pace Trace</span>
                  <span class="pwa-muted" id="pwa-sparkline-caption">Waiting for movement</span>
                </div>
                <div id="pwa-sparkline-wrap"></div>
              </div>

              <!-- Goals Progress -->
              <div class="pwa-card" id="pwa-goals-card">
                <div class="pwa-card-head">
                  <span>Session Goals</span>
                  <button class="pwa-btn-link" id="pwa-edit-goals-btn">Edit</button>
                </div>
                <div class="pwa-goal-list">
                  <div class="pwa-goal-item" id="pwa-goal-dist-item">
                    <div class="pwa-goal-row-top">
                      <span>Distance</span>
                      <span id="pwa-goal-dist-text">Not set</span>
                    </div>
                    <div class="pwa-progress-track">
                      <div class="pwa-progress-fill" id="pwa-goal-dist-fill"></div>
                    </div>
                  </div>
                  <div class="pwa-goal-item" id="pwa-goal-dur-item">
                    <div class="pwa-goal-row-top">
                      <span>Duration</span>
                      <span id="pwa-goal-dur-text">Not set</span>
                    </div>
                    <div class="pwa-progress-track">
                      <div class="pwa-progress-fill" id="pwa-goal-dur-fill"></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <!-- PROGRAMS TAB -->
          <section class="pwa-tab-panel hidden" data-panel="programs">
            <div class="pwa-section-head">
              <h2>Guided Routines</h2>
              <p class="pwa-muted">Automatic belt speed changes tailored for under-desk walking.</p>
            </div>
            <div class="pwa-programs-grid" id="pwa-programs-grid"></div>
          </section>

          <!-- HISTORY TAB -->
          <section class="pwa-tab-panel hidden" data-panel="history">
            <div id="pwa-history-overview">
              <div class="pwa-section-head pwa-section-head-row">
                <div>
                  <h2>Walk History</h2>
                  <p class="pwa-muted" id="pwa-history-count">0 sessions</p>
                </div>
                <div class="pwa-inline-actions">
                  <button class="pwa-chip" id="pwa-export-csv">CSV</button>
                  <button class="pwa-chip" id="pwa-export-json">JSON</button>
                  <button class="pwa-chip" id="pwa-import-json">Import</button>
                </div>
              </div>
              <div id="pwa-history-list" class="pwa-session-list"></div>
              <div id="pwa-history-empty" class="pwa-empty-card hidden">
                <p>No walks recorded yet. Start a session or populate sample walks to explore charts and insights.</p>
                <button id="pwa-seed-demo" class="pwa-btn pwa-btn-secondary">Add Sample History</button>
              </div>
            </div>

            <div id="pwa-history-detail" class="hidden">
              <div class="pwa-detail-bar">
                <button id="pwa-detail-back" class="pwa-btn-link">← All Walks</button>
                <button id="pwa-detail-delete" class="pwa-chip pwa-chip-danger">Delete</button>
              </div>
              <div id="pwa-detail-header" class="pwa-card"></div>
              <div class="pwa-card">
                <div class="pwa-card-head">
                  <span>Speed &amp; Distance</span>
                </div>
                <div class="chart-container" id="pwa-detail-chart"></div>
                <p id="pwa-detail-no-chart" class="pwa-muted hidden">No per-second telemetry stored for this session.</p>
              </div>
            </div>
          </section>

          <!-- INSIGHTS TAB -->
          <section class="pwa-tab-panel hidden" data-panel="insights">
            <div class="pwa-section-head">
              <h2>Insights</h2>
            </div>

            <div class="pwa-metrics-grid pwa-metrics-grid-4">
              <div class="pwa-metric-card pwa-metric-accent">
                <span class="pwa-metric-label">Streak</span>
                <div class="pwa-metric-val"><span id="pwa-ins-streak">0</span> <small>days</small></div>
              </div>
              <div class="pwa-metric-card">
                <span class="pwa-metric-label">Total Dist</span>
                <div class="pwa-metric-val"><span id="pwa-ins-dist">0.0</span> <small id="pwa-ins-dist-unit">mi</small></div>
              </div>
              <div class="pwa-metric-card">
                <span class="pwa-metric-label">Total Time</span>
                <div class="pwa-metric-val pwa-metric-sm" id="pwa-ins-time">0:00</div>
              </div>
              <div class="pwa-metric-card">
                <span class="pwa-metric-label">Sessions</span>
                <div class="pwa-metric-val" id="pwa-ins-count">0</div>
              </div>
            </div>

            <div class="pwa-card pwa-tenk-card" id="pwa-tenk-card">
              <div class="pwa-card-head">
                <span>Daily 10K Steps</span>
                <strong id="pwa-tenk-pct">0%</strong>
              </div>
              <div class="pwa-tenk-numbers">
                <span class="pwa-tenk-val" id="pwa-tenk-today">0</span>
                <span class="pwa-muted">/ 10,000 steps today</span>
              </div>
              <div class="pwa-progress-track pwa-tenk-track">
                <div class="pwa-progress-fill" id="pwa-tenk-bar"></div>
              </div>
              <div class="pwa-tenk-meta">
                <span>Best day: <strong id="pwa-tenk-best">0</strong></span>
                <span>10K days: <strong id="pwa-tenk-days">0</strong></span>
                <span>Lifetime: <strong id="pwa-tenk-total">0</strong></span>
              </div>
            </div>

            <div class="pwa-card">
              <div class="pwa-card-head">
                <span>Activity Trend</span>
                <div class="pwa-seg-control">
                  <button class="pwa-seg-btn active" id="pwa-period-weekly">Weekly</button>
                  <button class="pwa-seg-btn" id="pwa-period-monthly">Monthly</button>
                </div>
              </div>
              <div class="chart-container" id="pwa-insights-chart"></div>
            </div>

            <div class="pwa-card">
              <div class="pwa-card-head">
                <span>Milestones</span>
              </div>
              <div class="pwa-milestones-grid" id="pwa-milestones-grid"></div>
            </div>
          </section>

          <!-- SETTINGS TAB -->
          <section class="pwa-tab-panel hidden" data-panel="settings">
            <div class="pwa-section-head">
              <h2>Settings</h2>
            </div>

            <div class="pwa-card pwa-settings-card">
              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Units</div>
                  <div class="pwa-muted">Display speed, distance, and body weight</div>
                </div>
                <div class="pwa-seg-control">
                  <button class="pwa-seg-btn" id="pwa-unit-imperial">Imperial</button>
                  <button class="pwa-seg-btn" id="pwa-unit-metric">Metric</button>
                </div>
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Appearance</div>
                  <div class="pwa-muted">Light or dark instrument surface</div>
                </div>
                <div class="pwa-seg-control">
                  <button class="pwa-seg-btn" data-theme-choice="system">Auto</button>
                  <button class="pwa-seg-btn" data-theme-choice="light">Light</button>
                  <button class="pwa-seg-btn" data-theme-choice="dark">Dark</button>
                </div>
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Body Weight (<span id="pwa-set-weight-unit">lbs</span>)</div>
                  <div class="pwa-muted">Enables incremental MET calorie tracking</div>
                </div>
                <input type="number" id="pwa-set-weight" class="pwa-num-input" min="0" step="1" placeholder="165" />
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Distance Goal (<span id="pwa-set-dist-unit">mi</span>)</div>
                  <div class="pwa-muted">Target distance per workout</div>
                </div>
                <input type="number" id="pwa-set-goal-dist" class="pwa-num-input" min="0" step="0.1" placeholder="2.0" />
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Duration Goal (min)</div>
                  <div class="pwa-muted">Target active minutes per workout</div>
                </div>
                <input type="number" id="pwa-set-goal-dur" class="pwa-num-input" min="0" step="1" placeholder="30" />
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Sound Chimes</div>
                  <div class="pwa-muted">Audio feedback on goals and segment changes</div>
                </div>
                <input type="checkbox" id="pwa-set-sound" class="pwa-switch" />
              </div>

              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Haptic Feedback</div>
                  <div class="pwa-muted">Vibration alerts on supported phones</div>
                </div>
                <input type="checkbox" id="pwa-set-haptics" class="pwa-switch" />
              </div>
            </div>

            <div class="pwa-card pwa-settings-card">
              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Local Storage</div>
                  <div class="pwa-muted" id="pwa-storage-text">All data stays on this device.</div>
                </div>
                <button class="pwa-chip" id="pwa-settings-seed">Seed Demo</button>
              </div>
              <div class="pwa-setting-row">
                <div>
                  <div class="pwa-setting-title">Developer / BLE Console</div>
                  <div class="pwa-muted">Inspect raw FTMS packets &amp; control point hex</div>
                </div>
                <button class="pwa-chip" id="pwa-open-base">Open Base View</button>
              </div>
            </div>
          </section>
        </main>

        <nav class="pwa-bottom-nav" aria-label="Main navigation">
          <button class="pwa-nav-item active" data-tab="walk">
            <span class="pwa-nav-icon" aria-hidden="true">◉</span>
            <span>Walk</span>
          </button>
          <button class="pwa-nav-item" data-tab="programs">
            <span class="pwa-nav-icon" aria-hidden="true">▤</span>
            <span>Programs</span>
          </button>
          <button class="pwa-nav-item" data-tab="history">
            <span class="pwa-nav-icon" aria-hidden="true">◷</span>
            <span>History</span>
          </button>
          <button class="pwa-nav-item" data-tab="insights">
            <span class="pwa-nav-icon" aria-hidden="true">▲</span>
            <span>Insights</span>
          </button>
          <button class="pwa-nav-item" data-tab="settings">
            <span class="pwa-nav-icon" aria-hidden="true">⚙</span>
            <span>Settings</span>
          </button>
        </nav>
      </div>
    `;
  }

  private setTab(tab: AppTab) {
    this.activeTab = tab;
    this.root.querySelectorAll<HTMLElement>(".pwa-tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.dataset.panel !== tab);
    });
    this.root.querySelectorAll<HTMLButtonElement>(".pwa-nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    window.scrollTo(0, 0);
    if (tab === "insights") {
      this.drawInsightsChart(this.controller.getState());
    }
  }

  private bindEvents() {
    // Bottom nav
    this.root.querySelectorAll<HTMLButtonElement>(".pwa-nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.setTab(btn.dataset.tab as AppTab);
      });
    });

    // Connection
    this.q("#pwa-connect-ble").addEventListener("click", () => {
      void this.controller.connectBluetooth();
    });
    this.q("#pwa-connect-sim").addEventListener("click", () => {
      void this.controller.connectSimulator();
    });
    this.q("#pwa-disconnect-sim").addEventListener("click", () => {
      void this.controller.disconnect();
    });
    this.q("#pwa-disconnect-ble").addEventListener("click", () => {
      void this.controller.disconnect();
    });
    this.q("#pwa-cancel-reconnect").addEventListener("click", () => {
      this.controller.cancelReconnect();
    });

    // Sim strip
    this.root.querySelectorAll<HTMLButtonElement>(".sim-scale-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.controller.setSimTimeScale(Number(btn.dataset.scale || "1"));
      });
    });
    this.q("#pwa-sim-drop").addEventListener("click", () => {
      this.controller.simulateConnectionDrop();
    });

    // Speed steppers
    const adjust = (displayDelta: number) => {
      const unit = this.controller.getState().settings.unitSystem;
      void this.controller.adjustSpeedKmph(displaySpeedToKmph(displayDelta, unit));
    };
    this.q("#pwa-step-down-lg").addEventListener("click", () => adjust(-0.5));
    this.q("#pwa-step-down").addEventListener("click", () => adjust(-0.1));
    this.q("#pwa-step-up").addEventListener("click", () => adjust(0.1));
    this.q("#pwa-step-up-lg").addEventListener("click", () => adjust(0.5));

    // Transport buttons
    this.q("#pwa-transport-main").addEventListener("click", () => {
      const action = this.q("#pwa-transport-main").dataset.action;
      if (action === "start") {
        void this.controller.start();
      } else {
        void this.controller.pause();
      }
    });
    this.q("#pwa-pause-btn").addEventListener("click", () => void this.controller.pause());
    this.q("#pwa-stop-btn").addEventListener("click", () => void this.controller.stop());

    // Program HUD controls
    this.q("#pwa-prog-skip").addEventListener("click", () => {
      this.controller.skipProgramSegment();
    });
    this.q("#pwa-prog-stop").addEventListener("click", () => {
      this.controller.stopProgram();
    });

    // Goals shortcut
    this.q("#pwa-edit-goals-btn").addEventListener("click", () => {
      this.setTab("settings");
    });

    // History actions
    this.q("#pwa-export-csv").addEventListener("click", () => {
      downloadTextFile(this.controller.exportSessionsCsv(), "stride-walks.csv", "text/csv");
    });
    this.q("#pwa-export-json").addEventListener("click", () => {
      downloadTextFile(
        this.controller.exportSessionsJson(),
        "stride-walks.json",
        "application/json"
      );
    });
    this.q("#pwa-import-json").addEventListener("click", async () => {
      const text = await pickJsonFile();
      if (!text) return;
      try {
        await this.controller.importSessionsJson(text);
      } catch (err) {
        this.controller.alerts.toast((err as Error).message, "error", 4000);
      }
    });
    this.q("#pwa-seed-demo").addEventListener("click", () => {
      void this.controller.seedDemoHistory();
    });
    this.q("#pwa-settings-seed").addEventListener("click", () => {
      void this.controller.seedDemoHistory();
    });
    this.q("#pwa-detail-back").addEventListener("click", () => {
      this.selectedSession = null;
      this.sessionChart.dispose();
      this.q("#pwa-history-detail").classList.add("hidden");
      this.q("#pwa-history-overview").classList.remove("hidden");
    });
    this.q("#pwa-detail-delete").addEventListener("click", async () => {
      if (!this.selectedSession?.id) return;
      if (!confirm("Delete this session?")) return;
      await this.controller.deleteSessions([this.selectedSession.id]);
      this.selectedSession = null;
      this.sessionChart.dispose();
      this.q("#pwa-history-detail").classList.add("hidden");
      this.q("#pwa-history-overview").classList.remove("hidden");
    });

    // Insights period
    this.q("#pwa-period-weekly").addEventListener("click", () => {
      this.controller.setSummaryPeriod("weekly");
    });
    this.q("#pwa-period-monthly").addEventListener("click", () => {
      this.controller.setSummaryPeriod("monthly");
    });

    // Settings
    this.q("#pwa-unit-imperial").addEventListener("click", () => {
      void this.controller.setUnitSystem("imperial");
    });
    this.q("#pwa-unit-metric").addEventListener("click", () => {
      void this.controller.setUnitSystem("metric");
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void this.controller.setTheme(btn.dataset.themeChoice as ThemePreference);
      });
    });

    this.q<HTMLInputElement>("#pwa-set-weight").addEventListener("change", (e) => {
      const unit = this.controller.getState().settings.unitSystem;
      const val = parseFloat((e.target as HTMLInputElement).value);
      const weightKg =
        Number.isFinite(val) && val > 0
          ? Math.round(displayWeightToKg(val, unit) * 10) / 10
          : 0;
      void this.controller.updateSettings({ weightKg });
      this.controller.alerts.toast("Weight updated", "success", 2000);
    });
    this.q<HTMLInputElement>("#pwa-set-goal-dist").addEventListener("change", (e) => {
      const unit = this.controller.getState().settings.unitSystem;
      const val = parseFloat((e.target as HTMLInputElement).value);
      const goalDistanceKm =
        Number.isFinite(val) && val > 0
          ? Math.round(displayDistanceToKm(val, unit) * 1000) / 1000
          : null;
      void this.controller.updateSettings({ goalDistanceKm });
      this.controller.alerts.toast("Distance goal updated", "success", 2000);
    });
    this.q<HTMLInputElement>("#pwa-set-goal-dur").addEventListener("change", (e) => {
      const val = parseInt((e.target as HTMLInputElement).value, 10);
      const goalDurationMinutes = Number.isFinite(val) && val > 0 ? val : null;
      void this.controller.updateSettings({ goalDurationMinutes });
      this.controller.alerts.toast("Duration goal updated", "success", 2000);
    });
    this.q<HTMLInputElement>("#pwa-set-sound").addEventListener("change", (e) => {
      void this.controller.updateSettings({
        soundEnabled: (e.target as HTMLInputElement).checked,
      });
    });
    this.q<HTMLInputElement>("#pwa-set-haptics").addEventListener("change", (e) => {
      void this.controller.updateSettings({
        hapticsEnabled: (e.target as HTMLInputElement).checked,
      });
    });
    this.q("#pwa-open-base").addEventListener("click", () => {
      void this.controller.setViewMode("base");
    });
  }

  render(state: AppState) {
    if (!this.mounted) return;
    const unit = state.settings.unitSystem;
    const unitChanged = this.lastUnit !== unit;
    this.lastUnit = unit;
    const isDark = this.isDarkActive(state.settings.theme);
    const themeChanged = this.lastThemeDark !== isDark;
    this.lastThemeDark = isDark;

    // Topbar connection pill
    this.q("#pwa-conn-dot").className = `status-dot status-${state.connectionState}`;
    this.q("#pwa-conn-text").textContent =
      state.connectionState === "connected"
        ? state.isSimulated
          ? "Virtual Pad"
          : state.deviceInfo?.name ?? "Connected"
        : state.connectionState === "reconnecting"
          ? `Reconnecting (${state.reconnectAttempt})`
          : state.connectionState === "connecting"
            ? "Connecting..."
            : "Disconnected";

    // Disconnected hero vs cockpit
    const active = state.connectionState !== "disconnected";
    const connected = state.connectionState === "connected";
    this.q("#pwa-disconnected-hero").classList.toggle("hidden", active);
    this.q("#pwa-cockpit").classList.toggle("hidden", !active);

    const bleBtn = this.q<HTMLButtonElement>("#pwa-connect-ble");
    bleBtn.disabled = !state.bluetoothAvailable;
    this.q("#pwa-ble-note").classList.toggle("hidden", state.bluetoothAvailable);

    // Strips & banners
    this.q("#pwa-reconnect-banner").classList.toggle(
      "hidden",
      state.connectionState !== "reconnecting"
    );
    this.q("#pwa-reconnect-text").textContent = `Connection lost — retry ${state.reconnectAttempt}/5`;

    this.q("#pwa-sim-strip").classList.toggle("hidden", !state.isSimulated);
    this.q("#pwa-ble-strip").classList.toggle("hidden", state.isSimulated);
    this.q("#pwa-ble-device-name").textContent = state.deviceInfo?.name ?? "Treadmill";

    this.root.querySelectorAll<HTMLButtonElement>(".sim-scale-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.scale) === state.simTimeScale);
    });

    // Speed gauge
    const range = state.deviceInfo?.speedRange ?? DEFAULT_SPEED_RANGE;
    this.q("#pwa-gauge-svg").innerHTML = renderSpeedGaugeSvg(
      state.live.speedKmph,
      state.live.targetSpeedKmph,
      range.minKmph,
      range.maxKmph
    );

    const sUnit = speedUnitLabel(unit);
    const dUnit = distanceUnitLabel(unit);
    this.q("#pwa-live-status").textContent =
      state.live.status === "Manual Mode (Quick Start)" ? "Walking" : state.live.status;
    this.q("#pwa-live-speed").textContent = formatSpeed(state.live.speedKmph, unit);
    this.q("#pwa-live-speed-unit").textContent = sUnit;
    this.q("#pwa-live-target").textContent = `${formatSpeed(state.live.targetSpeedKmph, unit)} ${sUnit}`;

    // Controls
    const isRunning = state.live.status === "Manual Mode (Quick Start)";
    const mainBtn = this.q<HTMLButtonElement>("#pwa-transport-main");
    mainBtn.textContent = isRunning ? "Pause" : state.live.status === "Pre-Workout" ? "Resume" : "Start";
    mainBtn.dataset.action = isRunning ? "pause" : "start";
    mainBtn.classList.toggle("is-running", isRunning);
    mainBtn.disabled = !connected;

    const showSecondary = isRunning || state.live.status === "Pre-Workout";
    this.q("#pwa-secondary-transport").classList.toggle("hidden", !showSecondary);

    const disableSpeed = !connected || state.speedCommandPending;
    for (const sel of [
      "#pwa-step-down-lg",
      "#pwa-step-down",
      "#pwa-step-up",
      "#pwa-step-up-lg",
    ]) {
      this.q<HTMLButtonElement>(sel).disabled = disableSpeed;
    }

    // Pace presets
    const presetsGrid = this.q("#pwa-presets-grid");
    presetsGrid.innerHTML = SPEED_PRESETS.map((preset) => {
      const kmph = this.presetSpeedKmph(preset.ratio, state);
      const isSelected = Math.abs(state.live.targetSpeedKmph - kmph) < 0.15;
      return `<button class="pwa-preset-btn${isSelected ? " active" : ""}" data-kmph="${kmph}" ${
        disableSpeed ? "disabled" : ""
      }>
        <span class="pwa-preset-name">${preset.label}</span>
        <span class="pwa-preset-val">${formatSpeed(kmph, unit)} ${sUnit}</span>
      </button>`;
    }).join("");
    presetsGrid.querySelectorAll<HTMLButtonElement>(".pwa-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        void this.controller.setSpeedKmph(Number(btn.dataset.kmph));
      });
    });

    // Program HUD
    const progHud = this.q("#pwa-program-hud");
    if (state.activeProgram) {
      const ap = state.activeProgram;
      progHud.classList.remove("hidden");
      this.q("#pwa-prog-name").textContent = ap.program.name;
      this.q("#pwa-prog-seg").textContent = `${ap.currentSegment.label} · ${formatSpeed(
        ap.currentSegment.speedKmph,
        unit
      )} ${sUnit} · Next in ${formatDuration(ap.secondsUntilNext)}`;
      const pct = Math.min(100, (ap.totalElapsedSeconds / ap.totalDurationSeconds) * 100);
      this.q("#pwa-prog-bar").style.width = `${pct.toFixed(1)}%`;
    } else {
      progHud.classList.add("hidden");
    }

    // Telemetry cards
    this.q("#pwa-m-dist").textContent = formatDistance(state.live.distanceKm, unit);
    this.q("#pwa-m-dist-unit").textContent = dUnit;
    this.q("#pwa-m-time").textContent = state.live.formattedTime;
    this.q("#pwa-m-steps").textContent = state.live.steps.toLocaleString();
    this.q("#pwa-m-cadence").textContent =
      state.live.cadenceSpm > 0 ? `· ${state.live.cadenceSpm} spm` : "";
    this.q("#pwa-m-pace").textContent = formatPace(state.live.speedKmph, unit);
    this.q("#pwa-m-kcal").textContent = String(state.live.kcal);

    // Sparkline
    this.q("#pwa-sparkline-wrap").innerHTML = renderSparklineSvg(
      state.liveSparkline,
      range.maxKmph,
      unit
    );
    this.q("#pwa-sparkline-caption").textContent =
      state.liveSparkline.length > 1
        ? `Peak ${formatSpeed(Math.max(...state.liveSparkline), unit)} ${sUnit}`
        : "Waiting for movement";

    // Goals
    const distGoal = state.settings.goalDistanceKm;
    if (distGoal && distGoal > 0) {
      const pct = Math.min(100, (state.live.distanceKm / distGoal) * 100);
      this.q("#pwa-goal-dist-text").textContent = `${formatDistance(
        state.live.distanceKm,
        unit
      )} / ${formatDistance(distGoal, unit, 1)} ${dUnit}`;
      this.q("#pwa-goal-dist-fill").style.width = `${pct.toFixed(1)}%`;
      this.q("#pwa-goal-dist-item").classList.toggle("reached", state.distanceGoalReached);
    } else {
      this.q("#pwa-goal-dist-text").textContent = "Not set";
      this.q("#pwa-goal-dist-fill").style.width = "0%";
      this.q("#pwa-goal-dist-item").classList.remove("reached");
    }

    const durGoal = state.settings.goalDurationMinutes;
    if (durGoal && durGoal > 0) {
      const pct = Math.min(100, (state.live.elapsedSeconds / (durGoal * 60)) * 100);
      this.q("#pwa-goal-dur-text").textContent = `${formatDuration(
        state.live.elapsedSeconds
      )} / ${formatGoalMinutes(durGoal)}`;
      this.q("#pwa-goal-dur-fill").style.width = `${pct.toFixed(1)}%`;
      this.q("#pwa-goal-dur-item").classList.toggle("reached", state.durationGoalReached);
    } else {
      this.q("#pwa-goal-dur-text").textContent = "Not set";
      this.q("#pwa-goal-dur-fill").style.width = "0%";
      this.q("#pwa-goal-dur-item").classList.remove("reached");
    }

    // Programs catalog
    this.renderPrograms(state);

    // History & Insights
    const sessionsSig = `${unit}:${state.summaryPeriod}:${isDark}:${state.live.steps}:${state.sessions
      .map((s) => s.id)
      .join(",")}`;
    if (sessionsSig !== this.lastSessionsSig || themeChanged) {
      this.lastSessionsSig = sessionsSig;
      this.renderHistory(state);
      this.renderInsights(state);
    }

    // Settings inputs
    this.q("#pwa-unit-imperial").classList.toggle("active", unit === "imperial");
    this.q("#pwa-unit-metric").classList.toggle("active", unit === "metric");
    this.root.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.themeChoice === state.settings.theme);
    });

    this.q("#pwa-set-weight-unit").textContent = weightUnitLabel(unit);
    this.q("#pwa-set-dist-unit").textContent = dUnit;

    const wInput = this.q<HTMLInputElement>("#pwa-set-weight");
    if (unitChanged || document.activeElement !== wInput) {
      wInput.value =
        state.settings.weightKg > 0
          ? String(Math.round(kgToDisplayWeight(state.settings.weightKg, unit)))
          : "";
    }
    const gdInput = this.q<HTMLInputElement>("#pwa-set-goal-dist");
    if (unitChanged || document.activeElement !== gdInput) {
      gdInput.value =
        state.settings.goalDistanceKm && state.settings.goalDistanceKm > 0
          ? kmToDisplayDistance(state.settings.goalDistanceKm, unit).toFixed(1)
          : "";
    }
    const gtInput = this.q<HTMLInputElement>("#pwa-set-goal-dur");
    if (document.activeElement !== gtInput) {
      gtInput.value =
        state.settings.goalDurationMinutes && state.settings.goalDurationMinutes > 0
          ? String(state.settings.goalDurationMinutes)
          : "";
    }
    this.q<HTMLInputElement>("#pwa-set-sound").checked = state.settings.soundEnabled;
    this.q<HTMLInputElement>("#pwa-set-haptics").checked = state.settings.hapticsEnabled;

    if (state.storageQuota) {
      this.q("#pwa-storage-text").textContent = `Using ${formatBytes(
        state.storageQuota.usageBytes
      )} of ${formatBytes(state.storageQuota.quotaBytes)} on device`;
    }
  }

  private renderPrograms(state: AppState) {
    const unit = state.settings.unitSystem;
    const dUnit = distanceUnitLabel(unit);
    const connected = state.connectionState === "connected";
    const grid = this.q("#pwa-programs-grid");

    grid.innerHTML = WORKOUT_PROGRAMS.map((prog) => {
      const mins = Math.round(programTotalDuration(prog) / 60);
      const estDist = formatDistance(programEstimatedDistanceKm(prog), unit, 1);
      const isRunningThis = state.activeProgram?.program.id === prog.id;

      return `
        <article class="pwa-program-card${isRunningThis ? " active" : ""}">
          <div class="pwa-program-meta">
            <span class="pwa-program-cat">${prog.category}</span>
            <span class="pwa-muted">${mins} min · ~${estDist} ${dUnit}</span>
          </div>
          <h3>${escapeHtml(prog.name)}</h3>
          <p class="pwa-muted">${escapeHtml(prog.tagline)}</p>
          ${renderProgramProfileSvg(prog)}
          <div class="pwa-program-footer">
            <button class="pwa-btn ${
              isRunningThis ? "pwa-btn-danger-soft" : "pwa-btn-primary"
            } pwa-prog-action" data-prog-id="${prog.id}">
              ${
                isRunningThis
                  ? "Stop Program"
                  : connected
                    ? "Start Routine"
                    : "Run in Virtual Pad"
              }
            </button>
          </div>
        </article>
      `;
    }).join("");

    grid.querySelectorAll<HTMLButtonElement>(".pwa-prog-action").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const progId = btn.dataset.progId!;
        if (this.controller.getState().activeProgram?.program.id === progId) {
          this.controller.stopProgram();
          return;
        }
        if (this.controller.getState().connectionState !== "connected") {
          await this.controller.connectSimulator();
        }
        await this.controller.startProgram(progId);
        this.setTab("walk");
      });
    });
  }

  private renderHistory(state: AppState) {
    const unit = state.settings.unitSystem;
    const dUnit = distanceUnitLabel(unit);
    const sUnit = speedUnitLabel(unit);

    this.q("#pwa-history-count").textContent = `${state.sessions.length} ${
      state.sessions.length === 1 ? "session" : "sessions"
    }`;

    const listEl = this.q("#pwa-history-list");
    const emptyEl = this.q("#pwa-history-empty");
    emptyEl.classList.toggle("hidden", state.sessions.length > 0);
    listEl.innerHTML = "";

    for (const session of state.sessions) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "pwa-session-card";
      card.innerHTML = `
        <div class="pwa-session-top">
          <span class="pwa-session-date">${escapeHtml(formatShortDate(session.started))}</span>
          <span class="pwa-session-badges">
            ${session.source === "sim" ? '<span class="pwa-pill-tag">Virtual</span>' : ""}
            ${session.partial ? '<span class="pwa-pill-tag">Partial</span>' : ""}
          </span>
        </div>
        <div class="pwa-session-stats">
          <div><strong>${formatDistance(session.distance, unit)}</strong> <span>${dUnit}</span></div>
          <div><strong>${formatDuration(session.duration)}</strong> <span>time</span></div>
          <div><strong>${(session.steps ?? 0).toLocaleString()}</strong> <span>steps</span></div>
          <div><strong>${session.energyExpended}</strong> <span>kcal</span></div>
        </div>
      `;
      card.addEventListener("click", () => void this.openSessionDetail(session));
      listEl.appendChild(card);
    }
  }

  private async openSessionDetail(session: Session) {
    this.selectedSession = session;
    const state = this.controller.getState();
    const unit = state.settings.unitSystem;
    const dUnit = distanceUnitLabel(unit);
    const sUnit = speedUnitLabel(unit);

    this.q("#pwa-history-overview").classList.add("hidden");
    this.q("#pwa-history-detail").classList.remove("hidden");

    this.q("#pwa-detail-header").innerHTML = `
      <div class="pwa-detail-date">${escapeHtml(new Date(session.started).toLocaleString())}</div>
      <div class="pwa-metrics-grid pwa-detail-grid">
        <div>
          <span class="pwa-metric-label">Distance</span>
          <div class="pwa-metric-val">${formatDistance(session.distance, unit)} <small>${dUnit}</small></div>
        </div>
        <div>
          <span class="pwa-metric-label">Duration</span>
          <div class="pwa-metric-val">${formatDuration(session.duration)}</div>
        </div>
        <div>
          <span class="pwa-metric-label">Avg / Peak</span>
          <div class="pwa-metric-val pwa-metric-sm">${formatSpeed(session.averageSpeed, unit)} / ${formatSpeed(
            session.maxSpeed ?? session.averageSpeed,
            unit
          )} <small>${sUnit}</small></div>
        </div>
        <div>
          <span class="pwa-metric-label">Steps</span>
          <div class="pwa-metric-val">${(session.steps ?? 0).toLocaleString()}</div>
        </div>
        <div>
          <span class="pwa-metric-label">Calories</span>
          <div class="pwa-metric-val">${session.energyExpended} <small>kcal</small></div>
        </div>
      </div>
    `;

    const points = await this.controller.loadSessionDataPoints(session);
    const chartEl = this.q("#pwa-detail-chart");
    const noChartEl = this.q("#pwa-detail-no-chart");
    if (points.length >= 2) {
      chartEl.classList.remove("hidden");
      noChartEl.classList.add("hidden");
      renderSessionChart(
        this.sessionChart,
        chartEl,
        points,
        unit,
        this.isDarkActive(state.settings.theme)
      );
    } else {
      chartEl.classList.add("hidden");
      noChartEl.classList.remove("hidden");
      this.sessionChart.dispose();
    }
  }

  private renderInsights(state: AppState) {
    const unit = state.settings.unitSystem;
    const dUnit = distanceUnitLabel(unit);

    this.q("#pwa-ins-streak").textContent = String(state.summary.lifetime.currentStreakDays);
    this.q("#pwa-ins-dist").textContent = formatDistance(
      state.summary.lifetime.distanceKm,
      unit,
      1
    );
    this.q("#pwa-ins-dist-unit").textContent = dUnit;
    this.q("#pwa-ins-time").textContent = formatDuration(state.summary.lifetime.durationSec);
    this.q("#pwa-ins-count").textContent = String(state.summary.lifetime.sessions);

    // 10K Daily Steps card (includes live session steps in progress)
    const todayTotal = state.summary.lifetime.todaySteps + state.live.steps;
    const bestDay = Math.max(state.summary.lifetime.bestDaySteps, todayTotal);
    const totalSteps = state.summary.lifetime.steps + state.live.steps;
    const pct = Math.min(100, Math.round((todayTotal / 10000) * 100));
    this.q("#pwa-tenk-today").textContent = todayTotal.toLocaleString();
    this.q("#pwa-tenk-pct").textContent = `${pct}%`;
    this.q("#pwa-tenk-bar").style.width = `${pct}%`;
    this.q("#pwa-tenk-card").classList.toggle("reached", todayTotal >= 10000);
    this.q("#pwa-tenk-best").textContent = bestDay.toLocaleString();
    this.q("#pwa-tenk-days").textContent = String(state.summary.lifetime.tenKStepDays);
    this.q("#pwa-tenk-total").textContent = totalSteps.toLocaleString();

    this.q("#pwa-period-weekly").classList.toggle("active", state.summaryPeriod === "weekly");
    this.q("#pwa-period-monthly").classList.toggle("active", state.summaryPeriod === "monthly");

    const milestones = computeMilestones(
      state.sessions,
      state.summary.lifetime.currentStreakDays,
      unit,
      bestDay,
      totalSteps
    );
    this.q("#pwa-milestones-grid").innerHTML = milestones
      .map(
        (m) => `
      <div class="pwa-milestone${m.unlocked ? " unlocked" : ""}">
        <span class="pwa-milestone-dot">${m.unlocked ? "✓" : "○"}</span>
        <div>
          <div class="pwa-milestone-name">${escapeHtml(m.label)}</div>
          <div class="pwa-muted">${escapeHtml(m.detail)}</div>
        </div>
      </div>
    `
      )
      .join("");

    if (this.activeTab === "insights") {
      this.drawInsightsChart(state);
    }
  }

  private drawInsightsChart(state: AppState) {
    const chartEl = this.q("#pwa-insights-chart");
    renderSummaryChart(
      this.summaryChart,
      chartEl,
      state.summary.buckets,
      state.settings.unitSystem,
      this.isDarkActive(state.settings.theme)
    );
  }
}
