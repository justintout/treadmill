// Minimal Base proof-point & BLE/FTMS diagnostic view.
// Preserves the clean, transparent single-page layout while proving every internal subsystem works.

import type { AppController, AppState } from "../controller";
import { DEFAULT_SPEED_RANGE } from "../ftms";
import { WORKOUT_PROGRAMS, programTotalDuration } from "../programs";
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
  downloadTextFile,
  escapeHtml,
  formatBytes,
  pickJsonFile,
} from "./helpers";

export class BaseView {
  private root: HTMLElement;
  private controller: AppController;
  private selectedIds = new Set<number>();
  private openSession: Session | null = null;
  private sessionChart = new ManagedChart();
  private summaryChart = new ManagedChart();
  private lastUnitSystem: UnitSystem | null = null;
  private lastSessionsKey = "";
  private sliderDirty = false;
  private mounted = false;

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
    this.lastUnitSystem = null;
    this.lastSessionsKey = "";
  }

  private q<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`BaseView element missing: ${selector}`);
    return el;
  }

  private buildMarkup(): string {
    const programOptions = WORKOUT_PROGRAMS.map(
      (p) =>
        `<option value="${p.id}">${escapeHtml(p.name)} (${Math.round(
          programTotalDuration(p) / 60
        )}m)</option>`
    ).join("");

    return `
      <div class="base-shell">
        <header class="base-header">
          <div>
            <h1>Treadmill Controller</h1>
            <p class="base-subtitle">Minimal FTMS proof-point &amp; BLE diagnostic console</p>
          </div>
        </header>

        <div class="warn hidden" id="base-warn-ble">
          Web Bluetooth is unavailable in this browser. History, charts, settings, and the built-in
          virtual treadmill simulator still work. Use Chrome or Edge for physical BLE hardware.
        </div>

        <aside class="base-note">
          Built for the
          <a href="https://www.amazon.com/dp/B0CHHKC94J" target="_blank" rel="noreferrer">DBT Walking Pad (FITSHOW FS-BT-T4)</a>
          using the Bluetooth Fitness Machine Service (FTMS 1.0). Wake the treadmill with the remote before connecting.
        </aside>

        <section id="base-connection">
          <div class="base-section-body">
            <div class="base-conn-row">
              <span id="base-conn-dot" class="status-dot status-disconnected">●</span>
              <span>Device: <strong id="base-device-name">disconnected</strong></span>
              <span id="base-sim-badge" class="base-badge hidden">SIMULATOR</span>
            </div>
            <div id="base-conn-msg" class="base-conn-msg hidden"></div>
            <div class="base-btn-row">
              <button id="base-connect-ble">Connect BLE</button>
              <button id="base-connect-sim">Launch Simulator</button>
              <button id="base-disconnect" class="hidden">Disconnect</button>
              <button id="base-cancel-reconnect" class="hidden">Cancel Reconnect</button>
            </div>
            <div id="base-sim-bar" class="base-sim-bar hidden">
              <span>Sim speed:</span>
              <button type="button" class="base-sim-scale" data-scale="1">1x</button>
              <button type="button" class="base-sim-scale" data-scale="5">5x</button>
              <button type="button" class="base-sim-scale" data-scale="10">10x</button>
              <button type="button" id="base-sim-drop">Simulate Drop</button>
            </div>
          </div>
        </section>

        <section id="base-live" class="hidden">
          <div class="base-section-body">
            <div id="base-controls">
              <div class="base-speed-row">
                <span class="base-muted">Current:</span>
                <button id="base-dec-lg" class="speed-btn speed-btn-small">-.5</button>
                <button id="base-dec" class="speed-btn">-</button>
                <span id="base-speed" class="speed-display">0.0</span>
                <span class="base-speed-unit">mph</span>
                <button id="base-inc" class="speed-btn">+</button>
                <button id="base-inc-lg" class="speed-btn speed-btn-small">+.5</button>
              </div>

              <div class="base-target-row">
                <span class="base-muted">Target:</span>
                <input type="range" id="base-target-slider" min="0.6" max="4.0" step="0.1" value="0.6" />
                <span id="base-target-val" class="target-value">0.6</span>
                <span class="base-speed-unit-sm">mph</span>
                <button id="base-target-go" class="go-btn">Go</button>
              </div>

              <div class="base-workout-row">
                <button id="base-start" class="btn-start">Start</button>
                <button id="base-pause" class="btn-pause hidden">Pause</button>
                <button id="base-stop" class="btn-stop hidden">Stop</button>
              </div>

              <div class="base-program-row">
                <select id="base-program-select">
                  ${programOptions}
                </select>
                <button id="base-program-start">Run Program</button>
                <button id="base-program-skip" class="hidden">Skip Segment</button>
                <button id="base-program-stop" class="hidden">Cancel Program</button>
              </div>
              <div id="base-program-status" class="base-program-status hidden"></div>
            </div>

            <div class="base-metrics">
              <div>Status: <strong id="base-status">Idle</strong></div>
              <div>Pace: <strong id="base-pace">--:--</strong></div>
              <div>Total distance: <strong id="base-distance">0.00</strong> <span class="base-dist-unit">mi</span></div>
              <div>Elapsed time: <strong id="base-time">0:00:00</strong></div>
              <div>Steps: <strong id="base-steps">0</strong> <span id="base-cadence" class="base-muted"></span></div>
              <div>Expended energy: <strong id="base-kcal">0</strong> kcal <span id="base-kcal-src" class="base-muted"></span></div>
            </div>

            <div id="base-goals">
              <div class="goal-row">
                <label class="goal-input-label">
                  <span class="base-muted">Dist (<span class="base-dist-unit">mi</span>)</span>
                  <input type="number" id="base-goal-dist" min="0" step="0.1" placeholder="Goal" />
                </label>
                <div class="goal-progress">
                  <span id="base-goal-dist-label"><span id="base-goal-dist-cur">0.00</span> / <span id="base-goal-dist-tgt">0</span> <span class="base-dist-unit">mi</span></span>
                  <progress id="base-goal-dist-bar" value="0" max="100"></progress>
                </div>
              </div>
              <div class="goal-row">
                <label class="goal-input-label">
                  <span class="base-muted">Time (min)</span>
                  <input type="number" id="base-goal-dur" min="0" step="1" placeholder="Goal" />
                </label>
                <div class="goal-progress">
                  <span id="base-goal-dur-label"><span id="base-goal-dur-cur">0:00</span> / <span id="base-goal-dur-tgt">0:00</span></span>
                  <progress id="base-goal-dur-bar" value="0" max="100"></progress>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h2>
            <button class="base-toggle" data-target="base-diag-body" aria-expanded="false">
              BLE &amp; FTMS Diagnostics ▶
            </button>
          </h2>
          <div id="base-diag-body" class="base-section-body hidden">
            <div id="base-diag-info" class="base-diag-grid">Connect a device or simulator to inspect FTMS characteristics.</div>
            <div class="base-diag-quirk">
              <label>
                Speed command wire scaling (FITSHOW debug):
                <select id="base-scale-mode">
                  <option value="metric">Standard FTMS (km/h)</option>
                  <option value="fitshow-mph-as-kmph">FITSHOW quirk (send mph value in km/h field)</option>
                </select>
              </label>
            </div>
            <div class="base-raw-cmd">
              <input type="text" id="base-raw-hex" placeholder="Raw 0x2AD9 hex e.g. 02 96 00" />
              <button id="base-raw-send">Send 0x2AD9</button>
            </div>
            <div class="base-raw-cmd">
              <input type="text" id="base-vendor-hex" placeholder="Raw 0xFFF2 vendor hex e.g. 02 51 51 03" />
              <button id="base-vendor-send">Send 0xFFF2</button>
            </div>
            <pre id="base-diag-log" class="base-diag-log">No wire events yet.</pre>
          </div>
        </section>

        <section>
          <h2>
            <button class="base-toggle" data-target="base-history-body" aria-expanded="false">
              Session History ▶
            </button>
          </h2>
          <div id="base-history-body" class="base-section-body hidden">
            <div class="base-btn-row">
              <button id="base-hist-delete" disabled>Delete Selected</button>
              <button id="base-hist-csv">Export CSV</button>
              <button id="base-hist-json">Export JSON</button>
              <button id="base-hist-import">Import JSON</button>
              <button id="base-hist-seed">Seed Demo Data</button>
            </div>
            <div id="base-hist-list">
              <p id="base-hist-empty">No sessions recorded yet.</p>
            </div>
            <div id="base-hist-detail" class="hidden">
              <button id="base-hist-back">← Back to list</button>
              <div id="base-hist-detail-content"></div>
              <div class="chart-container" id="base-session-chart"></div>
            </div>
          </div>
        </section>

        <section>
          <h2>
            <button class="base-toggle" data-target="base-summary-body" aria-expanded="false">
              Summary Charts ▶
            </button>
          </h2>
          <div id="base-summary-body" class="base-section-body hidden">
            <div class="base-period-row">
              <button id="base-sum-weekly" class="active">Weekly (Calendar)</button>
              <button id="base-sum-monthly">Monthly (Calendar)</button>
            </div>
            <div class="base-summary-stats">
              <div>Current period sessions: <strong id="base-sum-sessions">0</strong></div>
              <div>Current period distance: <strong id="base-sum-dist">0.00</strong> <span class="base-dist-unit">mi</span></div>
              <div>Current period time: <strong id="base-sum-time">0:00</strong></div>
              <div>Current period steps: <strong id="base-sum-steps">0</strong></div>
              <div>Today's 10k goal: <strong id="base-sum-today-steps">0</strong> / 10,000</div>
              <div>Streak: <strong id="base-sum-streak">0</strong> days</div>
            </div>
            <div class="chart-container" id="base-summary-chart"></div>
          </div>
        </section>

        <section>
          <h2>
            <button class="base-toggle" data-target="base-settings-body" aria-expanded="false">
              Settings ▶
            </button>
          </h2>
          <div id="base-settings-body" class="base-section-body hidden">
            <div class="base-settings-form">
              <label>
                Units:
                <select id="base-set-units">
                  <option value="imperial">Imperial (mph / mi / lbs)</option>
                  <option value="metric">Metric (km/h / km / kg)</option>
                </select>
              </label>
              <label>
                Body weight (<span id="base-weight-unit">lbs</span>):
                <input type="number" id="base-set-weight" min="0" step="1" placeholder="e.g. 165" />
              </label>
              <label class="base-checkbox">
                <input type="checkbox" id="base-set-sound" /> Sound alerts
              </label>
              <label class="base-checkbox">
                <input type="checkbox" id="base-set-haptics" /> Haptic vibration
              </label>
              <p class="base-muted" id="base-storage-quota"></p>
              <button id="base-set-save">Save Settings</button>
            </div>
          </div>
        </section>
      </div>
    `;
  }

  private bindEvents() {
    // Collapsible sections
    this.root.querySelectorAll<HTMLButtonElement>(".base-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.target!;
        const body = this.q<HTMLElement>(`#${targetId}`);
        const expanded = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", String(!expanded));
        btn.textContent = btn.textContent?.replace(expanded ? "▼" : "▶", expanded ? "▶" : "▼") ?? "";
        body.classList.toggle("hidden", expanded);

        if (!expanded && targetId === "base-summary-body") {
          this.drawSummaryChart(this.controller.getState());
        }
      });
    });

    // Connection buttons
    this.q("#base-connect-ble").addEventListener("click", () => {
      void this.controller.connectBluetooth();
    });
    this.q("#base-connect-sim").addEventListener("click", () => {
      void this.controller.connectSimulator();
    });
    this.q("#base-disconnect").addEventListener("click", () => {
      void this.controller.disconnect();
    });
    this.q("#base-cancel-reconnect").addEventListener("click", () => {
      this.controller.cancelReconnect();
    });

    // Simulator bar
    this.root.querySelectorAll<HTMLButtonElement>(".base-sim-scale").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.controller.setSimTimeScale(Number(btn.dataset.scale || "1"));
      });
    });
    this.q("#base-sim-drop").addEventListener("click", () => {
      this.controller.simulateConnectionDrop();
    });

    // Speed controls
    const step = (displayDelta: number) => {
      const unit = this.controller.getState().settings.unitSystem;
      const kmphDelta = displaySpeedToKmph(displayDelta, unit);
      void this.controller.adjustSpeedKmph(kmphDelta);
    };
    this.q("#base-dec-lg").addEventListener("click", () => step(-0.5));
    this.q("#base-dec").addEventListener("click", () => step(-0.1));
    this.q("#base-inc").addEventListener("click", () => step(0.1));
    this.q("#base-inc-lg").addEventListener("click", () => step(0.5));

    const slider = this.q<HTMLInputElement>("#base-target-slider");
    slider.addEventListener("input", () => {
      this.sliderDirty = true;
      this.q("#base-target-val").textContent = Number(slider.value).toFixed(1);
    });
    this.q("#base-target-go").addEventListener("click", () => {
      this.sliderDirty = false;
      const unit = this.controller.getState().settings.unitSystem;
      const kmph = displaySpeedToKmph(Number(slider.value), unit);
      void this.controller.setSpeedKmph(kmph);
    });

    // Workout transport
    this.q("#base-start").addEventListener("click", () => void this.controller.start());
    this.q("#base-pause").addEventListener("click", () => void this.controller.pause());
    this.q("#base-stop").addEventListener("click", () => void this.controller.stop());

    // Programs
    this.q("#base-program-start").addEventListener("click", () => {
      const select = this.q<HTMLSelectElement>("#base-program-select");
      void this.controller.startProgram(select.value);
    });
    this.q("#base-program-skip").addEventListener("click", () => {
      this.controller.skipProgramSegment();
    });
    this.q("#base-program-stop").addEventListener("click", () => {
      this.controller.stopProgram();
    });

    // Goals
    const saveGoals = () => {
      const unit = this.controller.getState().settings.unitSystem;
      const distVal = parseFloat(this.q<HTMLInputElement>("#base-goal-dist").value);
      const durVal = parseInt(this.q<HTMLInputElement>("#base-goal-dur").value, 10);
      void this.controller.updateSettings({
        goalDistanceKm:
          Number.isFinite(distVal) && distVal > 0
            ? Math.round(displayDistanceToKm(distVal, unit) * 1000) / 1000
            : null,
        goalDurationMinutes: Number.isFinite(durVal) && durVal > 0 ? durVal : null,
      });
    };
    this.q("#base-goal-dist").addEventListener("change", saveGoals);
    this.q("#base-goal-dur").addEventListener("change", saveGoals);

    // Diagnostics
    this.q<HTMLSelectElement>("#base-scale-mode").addEventListener("change", (e) => {
      const val = (e.target as HTMLSelectElement).value as "metric" | "fitshow-mph-as-kmph";
      this.controller.setSpeedScaleMode(val);
    });
    this.q("#base-raw-send").addEventListener("click", () => {
      const input = this.q<HTMLInputElement>("#base-raw-hex");
      void this.controller.sendRawHex(input.value);
    });
    this.q("#base-vendor-send").addEventListener("click", () => {
      const input = this.q<HTMLInputElement>("#base-vendor-hex");
      void this.controller.sendRawVendorHex(input.value);
    });

    // History
    this.q("#base-hist-delete").addEventListener("click", async () => {
      if (this.selectedIds.size === 0) return;
      if (!confirm(`Delete ${this.selectedIds.size} session(s)?`)) return;
      await this.controller.deleteSessions([...this.selectedIds]);
      this.selectedIds.clear();
    });
    this.q("#base-hist-csv").addEventListener("click", () => {
      downloadTextFile(this.controller.exportSessionsCsv(), "treadmill-sessions.csv", "text/csv");
    });
    this.q("#base-hist-json").addEventListener("click", () => {
      downloadTextFile(
        this.controller.exportSessionsJson(),
        "treadmill-sessions.json",
        "application/json"
      );
    });
    this.q("#base-hist-import").addEventListener("click", async () => {
      const text = await pickJsonFile();
      if (!text) return;
      try {
        await this.controller.importSessionsJson(text);
      } catch (err) {
        this.controller.alerts.toast((err as Error).message, "error", 4000);
      }
    });
    this.q("#base-hist-seed").addEventListener("click", () => {
      void this.controller.seedDemoHistory();
    });
    this.q("#base-hist-back").addEventListener("click", () => {
      this.openSession = null;
      this.sessionChart.dispose();
      this.q("#base-hist-detail").classList.add("hidden");
      this.q("#base-hist-list").classList.remove("hidden");
    });

    // Summary period
    this.q("#base-sum-weekly").addEventListener("click", () => {
      this.controller.setSummaryPeriod("weekly");
    });
    this.q("#base-sum-monthly").addEventListener("click", () => {
      this.controller.setSummaryPeriod("monthly");
    });

    // Settings
    this.q<HTMLSelectElement>("#base-set-units").addEventListener("change", (e) => {
      const unit = (e.target as HTMLSelectElement).value as UnitSystem;
      void this.controller.setUnitSystem(unit);
    });
    this.q("#base-set-save").addEventListener("click", async () => {
      const unit = this.q<HTMLSelectElement>("#base-set-units").value as UnitSystem;
      const weightDisplay = parseFloat(this.q<HTMLInputElement>("#base-set-weight").value);
      const weightKg =
        Number.isFinite(weightDisplay) && weightDisplay > 0
          ? Math.round(displayWeightToKg(weightDisplay, unit) * 10) / 10
          : 0;
      const soundEnabled = this.q<HTMLInputElement>("#base-set-sound").checked;
      const hapticsEnabled = this.q<HTMLInputElement>("#base-set-haptics").checked;
      await this.controller.updateSettings({
        unitSystem: unit,
        weightKg,
        soundEnabled,
        hapticsEnabled,
      });
      this.controller.alerts.toast("Settings saved", "success");
    });
  }

  render(state: AppState) {
    if (!this.mounted) return;
    const unit = state.settings.unitSystem;
    const unitChanged = this.lastUnitSystem !== unit;
    this.lastUnitSystem = unit;

    // Web Bluetooth warning
    this.q("#base-warn-ble").classList.toggle("hidden", state.bluetoothAvailable);
    const connectBle = this.q<HTMLButtonElement>("#base-connect-ble");
    connectBle.disabled = !state.bluetoothAvailable || state.connectionState === "connecting";

    // Connection header
    const connected = state.connectionState === "connected";
    const active = state.connectionState !== "disconnected";
    this.q("#base-conn-dot").className = `status-dot status-${state.connectionState}`;
    this.q("#base-device-name").textContent = state.deviceInfo?.name ?? "disconnected";
    this.q("#base-sim-badge").classList.toggle("hidden", !state.isSimulated);

    connectBle.classList.toggle("hidden", active);
    this.q("#base-connect-sim").classList.toggle("hidden", active);
    this.q("#base-disconnect").classList.toggle("hidden", !active);
    this.q("#base-cancel-reconnect").classList.toggle(
      "hidden",
      state.connectionState !== "reconnecting"
    );

    const connMsg = this.q("#base-conn-msg");
    if (state.connectionState === "connecting") {
      connMsg.textContent = "Connecting...";
      connMsg.classList.remove("hidden");
    } else if (state.connectionState === "reconnecting") {
      connMsg.textContent = `Reconnecting... (attempt ${state.reconnectAttempt}/5)`;
      connMsg.classList.remove("hidden");
    } else {
      connMsg.classList.add("hidden");
    }

    // Sim bar
    const simBar = this.q("#base-sim-bar");
    simBar.classList.toggle("hidden", !state.isSimulated || !active);
    this.root.querySelectorAll<HTMLButtonElement>(".base-sim-scale").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.scale) === state.simTimeScale);
    });

    // Live panel
    this.q("#base-live").classList.toggle("hidden", !active);
    const hasCP = state.deviceInfo?.hasControlPoint ?? false;
    this.q("#base-controls").classList.toggle("hidden", !hasCP);

    // Update unit labels
    const sLabel = speedUnitLabel(unit);
    const dLabel = distanceUnitLabel(unit);
    this.root.querySelectorAll(".base-speed-unit, .base-speed-unit-sm").forEach((el) => {
      el.textContent = sLabel;
    });
    this.root.querySelectorAll(".base-dist-unit").forEach((el) => {
      el.textContent = dLabel;
    });

    // Live metrics
    this.q("#base-speed").textContent = formatSpeed(state.live.speedKmph, unit);
    this.q("#base-status").textContent = state.live.status;
    this.q("#base-pace").textContent = formatPace(state.live.speedKmph, unit);
    this.q("#base-distance").textContent = formatDistance(state.live.distanceKm, unit);
    this.q("#base-time").textContent = state.live.formattedTime;
    this.q("#base-steps").textContent = state.live.steps.toLocaleString();
    this.q("#base-cadence").textContent =
      state.live.cadenceSpm > 0 ? `(${state.live.cadenceSpm} spm)` : "";
    this.q("#base-kcal").textContent = String(state.live.kcal);
    this.q("#base-kcal-src").textContent =
      state.live.caloriesSource === "calculated" ? "(weight MET)" : "(device est.)";

    // Target slider & speed buttons
    const range = state.deviceInfo?.speedRange ?? DEFAULT_SPEED_RANGE;
    const minDisp = Math.round(kmphToDisplaySpeed(range.minKmph, unit) * 10) / 10;
    const maxDisp = Math.round(kmphToDisplaySpeed(range.maxKmph, unit) * 10) / 10;
    const slider = this.q<HTMLInputElement>("#base-target-slider");
    slider.min = minDisp.toFixed(1);
    slider.max = maxDisp.toFixed(1);
    slider.step = "0.1";
    if (unitChanged) {
      this.sliderDirty = false;
    }
    if (!this.sliderDirty) {
      const tgtDisp = kmphToDisplaySpeed(state.live.targetSpeedKmph, unit);
      slider.value = Math.max(minDisp, Math.min(maxDisp, tgtDisp)).toFixed(1);
      this.q("#base-target-val").textContent = Number(slider.value).toFixed(1);
    }

    const disableSpeed = !connected || state.speedCommandPending;
    for (const id of [
      "#base-dec-lg",
      "#base-dec",
      "#base-inc",
      "#base-inc-lg",
      "#base-target-slider",
      "#base-target-go",
    ]) {
      this.q<HTMLButtonElement | HTMLInputElement>(id).disabled = disableSpeed;
    }

    const isRunning = state.live.status === "Manual Mode (Quick Start)";
    this.q("#base-start").classList.toggle("hidden", isRunning);
    this.q("#base-pause").classList.toggle("hidden", !isRunning);
    this.q("#base-stop").classList.toggle("hidden", !isRunning && state.live.status !== "Pre-Workout");

    // Program status
    const progStatus = this.q("#base-program-status");
    const hasProg = state.activeProgram !== null;
    this.q("#base-program-skip").classList.toggle("hidden", !hasProg);
    this.q("#base-program-stop").classList.toggle("hidden", !hasProg);
    if (state.activeProgram) {
      const p = state.activeProgram;
      progStatus.classList.remove("hidden");
      progStatus.textContent = `Program: ${p.program.name} — ${p.currentSegment.label} (${formatSpeed(
        p.currentSegment.speedKmph,
        unit
      )} ${sLabel}) · Next change in ${formatDuration(p.secondsUntilNext)}`;
    } else {
      progStatus.classList.add("hidden");
    }

    // Goals
    const distGoalInput = this.q<HTMLInputElement>("#base-goal-dist");
    const durGoalInput = this.q<HTMLInputElement>("#base-goal-dur");
    if (unitChanged || document.activeElement !== distGoalInput) {
      distGoalInput.value =
        state.settings.goalDistanceKm && state.settings.goalDistanceKm > 0
          ? kmToDisplayDistance(state.settings.goalDistanceKm, unit).toFixed(2)
          : "";
    }
    if (document.activeElement !== durGoalInput) {
      durGoalInput.value =
        state.settings.goalDurationMinutes && state.settings.goalDurationMinutes > 0
          ? String(state.settings.goalDurationMinutes)
          : "";
    }

    this.q("#base-goal-dist-cur").textContent = formatDistance(state.live.distanceKm, unit);
    if (state.settings.goalDistanceKm && state.settings.goalDistanceKm > 0) {
      this.q("#base-goal-dist-tgt").textContent = formatDistance(
        state.settings.goalDistanceKm,
        unit,
        1
      );
      this.q<HTMLProgressElement>("#base-goal-dist-bar").value = Math.min(
        100,
        (state.live.distanceKm / state.settings.goalDistanceKm) * 100
      );
    } else {
      this.q("#base-goal-dist-tgt").textContent = "0";
      this.q<HTMLProgressElement>("#base-goal-dist-bar").value = 0;
    }
    this.q("#base-goal-dist-label").classList.toggle("goal-reached", state.distanceGoalReached);

    this.q("#base-goal-dur-cur").textContent = formatDuration(state.live.elapsedSeconds);
    if (state.settings.goalDurationMinutes && state.settings.goalDurationMinutes > 0) {
      this.q("#base-goal-dur-tgt").textContent = formatGoalMinutes(
        state.settings.goalDurationMinutes
      );
      this.q<HTMLProgressElement>("#base-goal-dur-bar").value = Math.min(
        100,
        (state.live.elapsedSeconds / (state.settings.goalDurationMinutes * 60)) * 100
      );
    } else {
      this.q("#base-goal-dur-tgt").textContent = "0:00";
      this.q<HTMLProgressElement>("#base-goal-dur-bar").value = 0;
    }
    this.q("#base-goal-dur-label").classList.toggle("goal-reached", state.durationGoalReached);

    // Diagnostics panel
    this.renderDiagnostics(state);

    // History list
    const sessionsKey = `${unit}:${state.sessions.map((s) => s.id).join(",")}`;
    if (sessionsKey !== this.lastSessionsKey) {
      this.lastSessionsKey = sessionsKey;
      this.renderHistoryList(state);
    }

    // Summary stats & chart
    this.q("#base-sum-weekly").classList.toggle("active", state.summaryPeriod === "weekly");
    this.q("#base-sum-monthly").classList.toggle("active", state.summaryPeriod === "monthly");
    this.q("#base-sum-sessions").textContent = String(state.summary.current.sessions);
    this.q("#base-sum-dist").textContent = formatDistance(
      state.summary.current.distanceKm,
      unit
    );
    this.q("#base-sum-time").textContent = formatDuration(state.summary.current.durationSec);
    this.q("#base-sum-steps").textContent = state.summary.current.steps.toLocaleString();
    this.q("#base-sum-today-steps").textContent = (
      state.summary.lifetime.todaySteps + state.live.steps
    ).toLocaleString();
    this.q("#base-sum-streak").textContent = String(state.summary.lifetime.currentStreakDays);
    if (!this.q("#base-summary-body").classList.contains("hidden")) {
      this.drawSummaryChart(state);
    }

    // Settings
    this.q<HTMLSelectElement>("#base-set-units").value = unit;
    this.q("#base-weight-unit").textContent = weightUnitLabel(unit);
    const weightInput = this.q<HTMLInputElement>("#base-set-weight");
    if (unitChanged || document.activeElement !== weightInput) {
      weightInput.value =
        state.settings.weightKg > 0
          ? String(Math.round(kgToDisplayWeight(state.settings.weightKg, unit)))
          : "";
    }
    this.q<HTMLInputElement>("#base-set-sound").checked = state.settings.soundEnabled;
    this.q<HTMLInputElement>("#base-set-haptics").checked = state.settings.hapticsEnabled;

    const quotaEl = this.q("#base-storage-quota");
    if (state.storageQuota) {
      quotaEl.textContent = `IndexedDB storage: ${formatBytes(
        state.storageQuota.usageBytes
      )} / ${formatBytes(state.storageQuota.quotaBytes)} (${state.storageQuota.percentUsed.toFixed(
        2
      )}%)`;
    } else {
      quotaEl.textContent = "";
    }
  }

  private renderDiagnostics(state: AppState) {
    const infoEl = this.q("#base-diag-info");
    if (state.deviceInfo) {
      const d = state.deviceInfo;
      const sr = d.speedRange;
      const rawRange =
        sr.rawMinKmph !== undefined
          ? `${sr.rawMinKmph}–${sr.rawMaxKmph} km/h (step ${sr.rawIncrementKmph})${
              sr.suspectedMphEncoded ? " ⚠ suspected mph-in-km/h" : ""
            }`
          : `${sr.minKmph}–${sr.maxKmph} km/h (default)`;
      infoEl.innerHTML = `
        <div><strong>Device:</strong> ${escapeHtml(d.name)}</div>
        <div><strong>Manufacturer / Model:</strong> ${escapeHtml(d.manufacturer ?? "—")} / ${escapeHtml(d.model ?? "—")}</div>
        <div><strong>HW / SW:</strong> ${escapeHtml(d.hardwareRevision ?? "—")} / ${escapeHtml(d.softwareRevision ?? "—")}</div>
        <div><strong>0x2AD4 Speed Range:</strong> ${escapeHtml(rawRange)}</div>
        <div><strong>Characteristics:</strong> CP=${d.hasControlPoint ? "yes" : "no"}, 0x2ADA=${d.hasFitnessMachineStatus ? "yes" : "no"}, 0xFFF0=${d.hasVendorService ? "yes" : "no"}</div>
        <div><strong>Last 0x2ADA Status:</strong> ${escapeHtml(state.lastMachineStatus?.name ?? "—")}</div>
        <div><strong>Last 0x2AD9 Response:</strong> ${
          state.lastControlResponse
            ? `op 0x${state.lastControlResponse.requestOpCode.toString(16).padStart(2, "0")} → ${escapeHtml(state.lastControlResponse.resultName)}`
            : "—"
        }</div>
        <div><strong>Features (0x2ACC):</strong> ${escapeHtml(
          d.features?.targetFeatures.join(", ") || "—"
        )}</div>
      `;
    } else {
      infoEl.textContent = "Connect a device or simulator to inspect FTMS characteristics.";
    }

    this.q<HTMLSelectElement>("#base-scale-mode").value = state.speedScaleMode;

    const logEl = this.q("#base-diag-log");
    if (state.logs.length === 0) {
      logEl.textContent = "No wire events yet.";
    } else {
      logEl.textContent = state.logs
        .slice(-40)
        .reverse()
        .map((l) => {
          const ts = new Date(l.timestamp).toTimeString().slice(0, 8);
          return `[${ts}] ${l.direction.toUpperCase()} ${l.tag}: ${l.message}${
            l.hex ? ` (${l.hex})` : ""
          }`;
        })
        .join("\n");
    }
  }

  private renderHistoryList(state: AppState) {
    const unit = state.settings.unitSystem;
    const list = this.q("#base-hist-list");
    const empty = this.q("#base-hist-empty");
    list.querySelectorAll(".session-item").forEach((el) => el.remove());

    // Prune stale selections
    const validIds = new Set(state.sessions.map((s) => s.id!).filter(Boolean));
    for (const id of [...this.selectedIds]) {
      if (!validIds.has(id)) this.selectedIds.delete(id);
    }
    this.q<HTMLButtonElement>("#base-hist-delete").disabled = this.selectedIds.size === 0;

    empty.classList.toggle("hidden", state.sessions.length > 0);
    if (state.sessions.length === 0) return;

    for (const session of state.sessions) {
      const item = document.createElement("div");
      item.className = "session-item";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = session.id !== undefined && this.selectedIds.has(session.id);
      checkbox.addEventListener("change", (e) => {
        e.stopPropagation();
        if (session.id === undefined) return;
        if (checkbox.checked) this.selectedIds.add(session.id);
        else this.selectedIds.delete(session.id);
        this.q<HTMLButtonElement>("#base-hist-delete").disabled = this.selectedIds.size === 0;
      });

      const info = document.createElement("div");
      info.className = "session-item-info";
      info.innerHTML = `
        <div class="session-item-date">${escapeHtml(new Date(session.started).toLocaleString())}${
          session.source === "sim" ? ' <span class="base-tag">SIM</span>' : ""
        }${session.partial ? ' <span class="base-tag">PARTIAL</span>' : ""}</div>
        <div class="session-item-stats">${formatDuration(session.duration)} · ${formatDistance(
          session.distance,
          unit
        )} ${distanceUnitLabel(unit)} · ${formatSpeed(session.averageSpeed, unit)} ${speedUnitLabel(
          unit
        )} avg${session.steps ? ` · ${session.steps.toLocaleString()} steps` : ""} · ${
          session.energyExpended
        } kcal</div>
      `;

      item.appendChild(checkbox);
      item.appendChild(info);
      item.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).tagName !== "INPUT") {
          void this.showSessionDetail(session);
        }
      });
      list.appendChild(item);
    }
  }

  private async showSessionDetail(session: Session) {
    this.openSession = session;
    const state = this.controller.getState();
    const unit = state.settings.unitSystem;
    const dUnit = distanceUnitLabel(unit);
    const sUnit = speedUnitLabel(unit);

    this.q("#base-hist-list").classList.add("hidden");
    this.q("#base-hist-detail").classList.remove("hidden");

    this.q("#base-hist-detail-content").innerHTML = `
      <div class="detail-row"><span>Date</span><span>${escapeHtml(new Date(session.started).toLocaleString())}</span></div>
      <div class="detail-row"><span>Duration</span><span>${formatDuration(session.duration)}</span></div>
      <div class="detail-row"><span>Distance</span><span>${formatDistance(session.distance, unit)} ${dUnit}</span></div>
      <div class="detail-row"><span>Average Speed</span><span>${formatSpeed(session.averageSpeed, unit)} ${sUnit}</span></div>
      <div class="detail-row"><span>Peak Speed</span><span>${formatSpeed(session.maxSpeed ?? session.averageSpeed, unit)} ${sUnit}</span></div>
      <div class="detail-row"><span>Steps (Footstrikes)</span><span>${(session.steps ?? 0).toLocaleString()}</span></div>
      <div class="detail-row"><span>Calories</span><span>${session.energyExpended} kcal</span></div>
      <div class="detail-row"><span>Source</span><span>${session.source === "sim" ? "Simulator" : "BLE"}</span></div>
    `;

    const points = await this.controller.loadSessionDataPoints(session);
    const chartEl = this.q("#base-session-chart");
    if (points.length >= 2) {
      chartEl.classList.remove("hidden");
      renderSessionChart(this.sessionChart, chartEl, points, unit, false);
    } else {
      chartEl.classList.add("hidden");
      this.sessionChart.dispose();
    }
  }

  private drawSummaryChart(state: AppState) {
    const chartEl = this.q("#base-summary-chart");
    renderSummaryChart(
      this.summaryChart,
      chartEl,
      state.summary.buckets,
      state.settings.unitSystem,
      false
    );
  }
}
