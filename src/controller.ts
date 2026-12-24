// UI-agnostic application controller and state store.
// Both the minimal Base diagnostic view and the Consumer PWA App view subscribe to this single controller.

import { AlertService } from "./alerts";
import {
  BluetoothTreadmillTransport,
  isWebBluetoothAvailable,
  requestTreadmillDevice,
} from "./bluetooth";
import { CalorieAccumulator, SummaryReport, computeSummaryReport } from "./calories";
import {
  ControlPointResponse,
  DEFAULT_SPEED_RANGE,
  FitnessMachineStatusEvent,
  SupportedTrainingStatus,
  parseHexInput,
} from "./ftms";
import {
  ActiveProgramState,
  WORKOUT_PROGRAMS,
  WorkoutProgram,
  clampSegmentSpeed,
  evaluateProgramAtElapsed,
} from "./programs";
import { SimulatedTreadmillTransport } from "./simulator";
import {
  DEFAULT_SETTINGS,
  Settings,
  StorageQuotaInfo,
  ThemePreference,
  TreadmillDatabase,
  ViewMode,
} from "./storage";
import type { StorageWorkerMessage } from "./storage-worker";
import {
  ConnectionState,
  DeviceInfo,
  DiagnosticLogEntry,
  Session,
  TrainingStatus,
  TransportCallbacks,
  TreadmillData,
  TreadmillTransport,
} from "./transport";
import { UnitSystem, formatClock, formatSpeed, speedUnitLabel } from "./units";

export type LiveTelemetry = {
  speedKmph: number;
  targetSpeedKmph: number;
  distanceKm: number;
  elapsedSeconds: number;
  formattedTime: string;
  kcal: number;
  caloriesSource: "calculated" | "device";
  steps: number;
  cadenceSpm: number;
  status: SupportedTrainingStatus;
  heartRate?: number;
};

export type AppState = {
  bluetoothAvailable: boolean;
  connectionState: ConnectionState;
  reconnectAttempt: number;
  isSimulated: boolean;
  simTimeScale: number;
  speedScaleMode: "metric" | "fitshow-mph-as-kmph";
  deviceInfo: DeviceInfo | null;
  live: LiveTelemetry;
  liveSparkline: number[]; // recent speedKmph samples (max 90)
  speedCommandPending: boolean;
  lastMachineStatus: FitnessMachineStatusEvent | null;
  lastControlResponse: ControlPointResponse | null;
  activeProgram: ActiveProgramState | null;
  distanceGoalReached: boolean;
  durationGoalReached: boolean;
  settings: Settings;
  sessions: Session[];
  summaryPeriod: "weekly" | "monthly";
  summary: SummaryReport;
  storageQuota: StorageQuotaInfo | null;
  logs: DiagnosticLogEntry[];
};

type StateListener = (state: AppState) => void;

const MAX_LOGS = 120;
const MAX_SPARKLINE = 90;

function emptyLive(): LiveTelemetry {
  return {
    speedKmph: 0,
    targetSpeedKmph: DEFAULT_SPEED_RANGE.minKmph,
    distanceKm: 0,
    elapsedSeconds: 0,
    formattedTime: "0:00:00",
    kcal: 0,
    caloriesSource: "device",
    steps: 0,
    cadenceSpm: 0,
    status: "Idle",
  };
}

export class AppController {
  readonly db = new TreadmillDatabase();
  readonly alerts = new AlertService();

  private worker: Worker | null = null;
  private transport: TreadmillTransport | null = null;
  private listeners = new Set<StateListener>();
  private calories = new CalorieAccumulator();

  // Active workout tracking (in memory so session finalization never depends on pending worker writes)
  private sessionStartedMs: number | null = null;
  private sessionSpeedSum = 0;
  private sessionSpeedSamples = 0;
  private sessionMaxSpeed = 0;
  private sessionSteps = 0;
  private lastData: TreadmillData | null = null;
  private lastCaloriesSource: "calculated" | "device" = "device";
  private sessionFinalized = false;
  private lastSpeedCommandAtMs = 0;

  // Program runner tracking
  private selectedProgram: WorkoutProgram | null = null;
  private programStartOffsetSeconds = 0;
  private lastAppliedProgramSegment = -1;

  private state: AppState = {
    bluetoothAvailable: false,
    connectionState: "disconnected",
    reconnectAttempt: 0,
    isSimulated: false,
    simTimeScale: 1,
    speedScaleMode: "metric",
    deviceInfo: null,
    live: emptyLive(),
    liveSparkline: [],
    speedCommandPending: false,
    lastMachineStatus: null,
    lastControlResponse: null,
    activeProgram: null,
    distanceGoalReached: false,
    durationGoalReached: false,
    settings: { ...DEFAULT_SETTINGS },
    sessions: [],
    summaryPeriod: "weekly",
    summary: computeSummaryReport([], "weekly"),
    storageQuota: null,
    logs: [],
  };

  getState(): AppState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private patch(partial: Partial<AppState>) {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  private appendLog(entry: DiagnosticLogEntry) {
    const logs = [...this.state.logs, entry];
    if (logs.length > MAX_LOGS) {
      logs.splice(0, logs.length - MAX_LOGS);
    }
    this.patch({ logs });

    // Forward diagnostic stream to local dev log collector when explicitly enabled via ?debuglog
    if (
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") &&
      window.location.search.includes("debuglog")
    ) {
      fetch("http://127.0.0.1:4174/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
        keepalive: true,
      }).catch(() => {});
    }
  }

  private postToWorker(msg: StorageWorkerMessage) {
    if (this.worker) {
      this.worker.postMessage(msg);
      return;
    }
    // Only if Worker unavailable in non-standard test context
    switch (msg.kind) {
      case "treadmillData":
        void this.db.treadmillData.put(msg.payload);
        break;
      case "trainingStatus":
        void this.db.trainingStatus.put(msg.payload);
        break;
      case "session":
        void this.db.session.put(msg.payload);
        break;
    }
  }

  async init(): Promise<void> {
    const [bluetoothAvailable, settings] = await Promise.all([
      isWebBluetoothAvailable(),
      this.db.getSettings(),
    ]);

    this.alerts.configure({
      soundEnabled: settings.soundEnabled,
      hapticsEnabled: settings.hapticsEnabled,
    });

    try {
      this.worker = new Worker(new URL("storage-worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (err) {
      console.error("Could not initialize storage worker:", err);
      this.worker = null;
    }

    this.patch({ bluetoothAvailable, settings });
    await this.refreshSessions();
    await this.refreshStorageQuota();
  }

  async refreshSessions(): Promise<Session[]> {
    const sessions = await this.db.session.orderBy("started").reverse().toArray();
    const summary = computeSummaryReport(sessions, this.state.summaryPeriod);
    this.patch({ sessions, summary });
    return sessions;
  }

  async refreshStorageQuota(): Promise<void> {
    const storageQuota = await this.db.getStorageQuota();
    this.patch({ storageQuota });
  }

  async loadSessionDataPoints(session: Session): Promise<TreadmillData[]> {
    return await this.db.treadmillData
      .where("timestamp")
      .between(session.started, session.ended, true, true)
      .toArray();
  }

  // --- Connection management ---

  private buildTransportCallbacks(): TransportCallbacks {
    return {
      onData: (data) => this.handleTreadmillData(data),
      onSteps: (steps) => this.handleSteps(steps),
      onTrainingStatus: (status) => this.handleTrainingStatus(status),
      onMachineStatus: (evt) => this.handleMachineStatus(evt),
      onControlResponse: (resp) => this.patch({ lastControlResponse: resp }),
      onConnectionState: (state, attempt) => this.handleConnectionState(state, attempt),
      onDeviceInfo: (info) =>
        this.patch({
          deviceInfo: info,
          speedScaleMode: this.transport?.speedScaleMode ?? this.state.speedScaleMode,
          live: {
            ...this.state.live,
            targetSpeedKmph: info.speedRange.minKmph,
          },
        }),
      onLog: (entry) => this.appendLog(entry),
    };
  }

  async connectBluetooth(): Promise<void> {
    if (this.transport) {
      await this.disconnect();
    }
    try {
      const device = await requestTreadmillDevice();
      const transport = new BluetoothTreadmillTransport(
        device,
        this.buildTransportCallbacks()
      );
      this.transport = transport;
      this.patch({
        isSimulated: false,
        speedScaleMode: transport.speedScaleMode,
        logs: [],
      });
      await transport.connect();
    } catch (err) {
      const message = (err as Error).message || "Could not connect to treadmill";
      // User cancelling the Web Bluetooth picker throws NotFoundError; avoid noisy error toast
      if (!message.toLowerCase().includes("cancel")) {
        this.alerts.toast(message, "error", 4000);
      }
      if (this.transport?.connectionState === "disconnected") {
        this.transport = null;
      }
    }
  }

  async connectSimulator(): Promise<void> {
    if (this.transport) {
      await this.disconnect();
    }
    const sim = new SimulatedTreadmillTransport(this.buildTransportCallbacks());
    sim.setTimeScale(this.state.simTimeScale);
    this.transport = sim;
    this.patch({
      isSimulated: true,
      speedScaleMode: sim.speedScaleMode,
      logs: [],
    });
    await sim.connect();
  }

  async disconnect(): Promise<void> {
    await this.finalizePartialSessionIfNeeded();
    const active = this.transport;
    this.transport = null;
    this.stopProgram();
    this.resetWorkoutTracking();
    if (active) {
      await active.disconnect();
    }
    this.patch({
      connectionState: "disconnected",
      reconnectAttempt: 0,
      isSimulated: false,
      deviceInfo: null,
      live: emptyLive(),
      liveSparkline: [],
      lastMachineStatus: null,
      lastControlResponse: null,
    });
  }

  cancelReconnect(): void {
    this.transport?.cancelReconnect();
    this.transport = null;
    this.stopProgram();
    this.resetWorkoutTracking();
    this.patch({
      connectionState: "disconnected",
      reconnectAttempt: 0,
      isSimulated: false,
      deviceInfo: null,
      live: emptyLive(),
      liveSparkline: [],
    });
  }

  setSimTimeScale(scale: number): void {
    const clamped = Math.max(1, Math.min(20, scale));
    if (this.transport instanceof SimulatedTreadmillTransport) {
      this.transport.setTimeScale(clamped);
    }
    this.patch({ simTimeScale: clamped });
  }

  simulateConnectionDrop(): void {
    if (this.transport instanceof SimulatedTreadmillTransport) {
      this.transport.simulateConnectionDrop();
    }
  }

  setSpeedScaleMode(mode: "metric" | "fitshow-mph-as-kmph"): void {
    this.transport?.setSpeedScaleMode(mode);
    this.patch({ speedScaleMode: mode });
  }

  // --- Treadmill commands ---

  async start(): Promise<boolean> {
    if (!this.transport) return false;
    return await this.transport.start();
  }

  async stop(): Promise<boolean> {
    if (!this.transport) return false;
    this.stopProgram();
    return await this.transport.stop();
  }

  async pause(): Promise<boolean> {
    if (!this.transport) return false;
    return await this.transport.pause();
  }

  async setSpeedKmph(speedKmph: number): Promise<boolean> {
    if (!this.transport) return false;
    this.patch({ speedCommandPending: true });
    try {
      const ok = await this.transport.setSpeed(speedKmph);
      if (ok) {
        this.lastSpeedCommandAtMs = Date.now();
      }
      this.patch({
        live: {
          ...this.state.live,
          targetSpeedKmph: this.transport.targetSpeedKmph,
        },
      });
      return ok;
    } finally {
      this.patch({ speedCommandPending: false });
    }
  }

  async adjustSpeedKmph(deltaKmph: number): Promise<boolean> {
    if (!this.transport) return false;
    // Use recent commanded target during rapid +/- taps (faster than 500ms 0x2ACD cadence),
    // otherwise use live belt speed so physical remote changes are respected.
    const recentlyCommanded = Date.now() - this.lastSpeedCommandAtMs < 1200;
    const baseSpeed =
      recentlyCommanded || this.state.live.speedKmph <= 0
        ? this.transport.targetSpeedKmph
        : this.state.live.speedKmph;
    this.appendLog({
      timestamp: Date.now(),
      direction: "info",
      tag: "UI",
      message: `adjustSpeed delta=${deltaKmph.toFixed(3)}km/h base=${baseSpeed.toFixed(2)}km/h -> ${(baseSpeed + deltaKmph).toFixed(2)}km/h (unit=${this.state.settings.unitSystem})`,
    });
    return await this.setSpeedKmph(baseSpeed + deltaKmph);
  }

  async sendRawHex(hexInput: string): Promise<boolean> {
    if (!this.transport) {
      this.alerts.toast("Connect a treadmill first", "warning");
      return false;
    }
    try {
      const bytes = parseHexInput(hexInput);
      return await this.transport.sendRawControlPoint(bytes);
    } catch (err) {
      this.alerts.toast((err as Error).message, "error");
      return false;
    }
  }

  async sendRawVendorHex(hexInput: string): Promise<boolean> {
    if (!this.transport) {
      this.alerts.toast("Connect a treadmill first", "warning");
      return false;
    }
    try {
      const bytes = parseHexInput(hexInput);
      return await this.transport.sendRawVendor(bytes);
    } catch (err) {
      this.alerts.toast((err as Error).message, "error");
      return false;
    }
  }

  // --- Structured programs ---

  async startProgram(programId: string): Promise<void> {
    const program = WORKOUT_PROGRAMS.find((p) => p.id === programId);
    if (!program) return;
    if (!this.transport || this.state.connectionState !== "connected") {
      this.alerts.toast("Connect your treadmill or simulator first", "warning");
      return;
    }

    this.selectedProgram = program;
    this.programStartOffsetSeconds = this.state.live.elapsedSeconds;
    this.lastAppliedProgramSegment = -1;

    const firstSpeed = clampSegmentSpeed(
      program.segments[0].speedKmph,
      this.transport.deviceInfo.speedRange
    );

    const activeProgram = evaluateProgramAtElapsed(program, 0);
    this.patch({ activeProgram });

    if (this.state.live.status !== "Manual Mode (Quick Start)") {
      await this.start();
    }
    await this.setSpeedKmph(firstSpeed);
    this.lastAppliedProgramSegment = 0;
    this.alerts.toast(`Started ${program.name}`, "success");
  }

  stopProgram(): void {
    if (!this.selectedProgram) return;
    this.selectedProgram = null;
    this.lastAppliedProgramSegment = -1;
    this.patch({ activeProgram: null });
  }

  skipProgramSegment(): void {
    if (!this.selectedProgram || !this.state.activeProgram) return;
    const nextIdx = this.state.activeProgram.segmentIndex + 1;
    if (nextIdx >= this.selectedProgram.segments.length) {
      this.stopProgram();
      this.alerts.toast("Program finished", "success");
      return;
    }
    let elapsedUpToNext = 0;
    for (let i = 0; i < nextIdx; i++) {
      elapsedUpToNext += this.selectedProgram.segments[i].durationSeconds;
    }
    this.programStartOffsetSeconds = this.state.live.elapsedSeconds - elapsedUpToNext;
    this.lastAppliedProgramSegment = -1;
    this.tickProgram(this.state.live.elapsedSeconds);
  }

  private tickProgram(elapsedSeconds: number) {
    if (!this.selectedProgram || !this.transport) return;
    const programElapsed = Math.max(0, elapsedSeconds - this.programStartOffsetSeconds);
    const evalState = evaluateProgramAtElapsed(this.selectedProgram, programElapsed);
    if (!evalState) {
      const name = this.selectedProgram.name;
      this.selectedProgram = null;
      this.lastAppliedProgramSegment = -1;
      this.patch({ activeProgram: null });
      this.alerts.toast(`${name} complete!`, "goal", 5000);
      void this.stop();
      return;
    }

    this.patch({ activeProgram: evalState });

    if (evalState.segmentIndex !== this.lastAppliedProgramSegment) {
      this.lastAppliedProgramSegment = evalState.segmentIndex;
      const targetKmph = clampSegmentSpeed(
        evalState.currentSegment.speedKmph,
        this.transport.deviceInfo.speedRange
      );
      void this.setSpeedKmph(targetKmph);
      const unit = this.state.settings.unitSystem;
      this.alerts.programSegmentChanged(
        evalState.currentSegment.label,
        `${formatSpeed(targetKmph, unit)} ${speedUnitLabel(unit)}`
      );
    }
  }

  // --- Telemetry & session lifecycle ---

  private resetWorkoutTracking() {
    this.sessionStartedMs = null;
    this.sessionSpeedSum = 0;
    this.sessionSpeedSamples = 0;
    this.sessionMaxSpeed = 0;
    this.sessionSteps = 0;
    this.lastData = null;
    this.sessionFinalized = false;
    this.calories.reset();
    this.patch({
      distanceGoalReached: false,
      durationGoalReached: false,
      liveSparkline: [],
    });
  }

  private handleConnectionState(next: ConnectionState, attempt = 0) {
    const prev = this.state.connectionState;
    this.patch({ connectionState: next, reconnectAttempt: attempt });

    if (next === "connected") {
      if (prev === "reconnecting") {
        this.alerts.reconnected();
      } else {
        this.alerts.toast(`Connected to ${this.transport?.name ?? "treadmill"}`, "success");
      }
    } else if (next === "reconnecting" && attempt === 1) {
      this.alerts.disconnected(true);
    } else if (next === "disconnected" && (prev === "connected" || prev === "reconnecting")) {
      void this.finalizePartialSessionIfNeeded();
      this.alerts.disconnected(false);
    }
  }

  private handleMachineStatus(evt: FitnessMachineStatusEvent) {
    const patch: Partial<AppState> = { lastMachineStatus: evt };
    if (evt.targetSpeedKmph !== undefined) {
      patch.live = {
        ...this.state.live,
        targetSpeedKmph: evt.targetSpeedKmph,
      };
    }
    this.patch(patch);
  }

  private handleTrainingStatus(status: TrainingStatus) {
    this.postToWorker({ kind: "trainingStatus", payload: status });

    const prevStatus = this.state.live.status;
    this.patch({
      live: {
        ...this.state.live,
        status: status.stringFromStatus,
      },
    });

    if (status.stringFromStatus === "Pre-Workout" && prevStatus === "Idle") {
      this.resetWorkoutTracking();
      this.sessionStartedMs = status.timestamp;
      this.alerts.workoutStarted();
    } else if (status.stringFromStatus === "Post-Workout") {
      void this.finalizeSession(status.timestamp, false);
    } else if (status.stringFromStatus === "Idle") {
      if (this.lastData && !this.sessionFinalized) {
        void this.finalizeSession(status.timestamp, false);
      }
      this.stopProgram();
      this.resetWorkoutTracking();
      this.patch({
        live: {
          ...emptyLive(),
          targetSpeedKmph:
            this.transport?.deviceInfo.speedRange.minKmph ?? DEFAULT_SPEED_RANGE.minKmph,
        },
      });
    }
  }

  private handleSteps(steps: number) {
    if (steps > this.sessionSteps) {
      this.sessionSteps = steps;
    }
    const elapsed = this.state.live.elapsedSeconds;
    const cadenceSpm = elapsed >= 5 ? Math.round((this.sessionSteps / elapsed) * 60) : 0;
    this.patch({
      live: {
        ...this.state.live,
        steps: this.sessionSteps,
        cadenceSpm,
      },
    });
  }

  private handleTreadmillData(data: TreadmillData) {
    // Ignore pure-idle zero frames
    if (this.state.live.status === "Idle" && data.speed === 0 && data.elapsedTime === 0) {
      return;
    }

    this.postToWorker({ kind: "treadmillData", payload: data });

    // If we connected mid-workout or machine skipped Pre-Workout, derive session start
    if (this.sessionStartedMs === null && (data.speed > 0 || data.elapsedTime > 0)) {
      this.sessionStartedMs = data.timestamp - data.elapsedTime * 1000;
      this.sessionFinalized = false;
    }

    this.lastData = data;
    if (data.steps && data.steps > this.sessionSteps) {
      this.sessionSteps = data.steps;
    }
    if (data.speed > 0) {
      this.sessionSpeedSum += data.speed;
      this.sessionSpeedSamples += 1;
      if (data.speed > this.sessionMaxSpeed) {
        this.sessionMaxSpeed = data.speed;
      }
    }

    const cal = this.calories.update(
      this.state.settings.weightKg,
      data.speed,
      data.elapsedTime,
      data.kcal
    );
    this.lastCaloriesSource = cal.source;

    const liveSparkline = [...this.state.liveSparkline, data.speed];
    if (liveSparkline.length > MAX_SPARKLINE) {
      liveSparkline.shift();
    }

    // Check goals
    let distanceGoalReached = this.state.distanceGoalReached;
    const goalDist = this.state.settings.goalDistanceKm;
    if (goalDist && goalDist > 0 && data.distance >= goalDist && !distanceGoalReached) {
      distanceGoalReached = true;
      this.alerts.goalReached("distance");
    }

    let durationGoalReached = this.state.durationGoalReached;
    const goalDur = this.state.settings.goalDurationMinutes;
    if (goalDur && goalDur > 0 && data.elapsedTime >= goalDur * 60 && !durationGoalReached) {
      durationGoalReached = true;
      this.alerts.goalReached("duration");
    }

    const cadenceSpm =
      data.elapsedTime >= 5 ? Math.round((this.sessionSteps / data.elapsedTime) * 60) : 0;

    this.patch({
      live: {
        speedKmph: data.speed,
        targetSpeedKmph:
          this.transport?.targetSpeedKmph ?? this.state.live.targetSpeedKmph,
        distanceKm: data.distance,
        elapsedSeconds: data.elapsedTime,
        formattedTime: formatClock(data.elapsedTime),
        kcal: cal.kcal,
        caloriesSource: cal.source,
        steps: this.sessionSteps,
        cadenceSpm,
        status:
          this.state.live.status === "Idle" && data.speed > 0
            ? "Manual Mode (Quick Start)"
            : this.state.live.status,
        heartRate: data.heartRate,
      },
      liveSparkline,
      distanceGoalReached,
      durationGoalReached,
    });

    if (this.selectedProgram) {
      this.tickProgram(data.elapsedTime);
    }
  }

  private async finalizePartialSessionIfNeeded(): Promise<void> {
    if (
      !this.sessionFinalized &&
      this.lastData &&
      (this.lastData.elapsedTime >= 5 || this.lastData.distance > 0.01)
    ) {
      await this.finalizeSession(Date.now(), true);
    }
  }

  private async finalizeSession(endedMs: number, partial: boolean): Promise<void> {
    if (this.sessionFinalized || !this.lastData) return;
    if (this.lastData.elapsedTime < 2 && this.lastData.distance <= 0) {
      this.sessionFinalized = true;
      return;
    }

    this.sessionFinalized = true;
    const started =
      this.sessionStartedMs ?? endedMs - this.lastData.elapsedTime * 1000;
    const duration = Math.max(
      1,
      this.lastData.elapsedTime || Math.round((endedMs - started) / 1000)
    );
    const avgSpeed =
      this.sessionSpeedSamples > 0
        ? this.sessionSpeedSum / this.sessionSpeedSamples
        : duration > 0
          ? (this.lastData.distance / duration) * 3600
          : 0;

    const kcal =
      this.state.settings.weightKg > 0
        ? this.calories.currentKcal
        : this.lastData.kcal;

    const session: Session = {
      started,
      ended: endedMs,
      duration,
      distance: Math.round(this.lastData.distance * 1000) / 1000,
      averageSpeed: Math.round(avgSpeed * 100) / 100,
      maxSpeed: Math.round(this.sessionMaxSpeed * 100) / 100,
      energyExpended: Math.round(kcal),
      steps: this.sessionSteps > 0 ? this.sessionSteps : undefined,
      caloriesSource: this.lastCaloriesSource,
      source: this.transport?.isSimulated ? "sim" : "ble",
      partial,
    };

    await this.db.session.put(session);
    await this.refreshSessions();
    await this.refreshStorageQuota();

    if (partial) {
      this.alerts.toast("Partial session saved after disconnect", "info", 4000);
    } else {
      this.alerts.workoutEnded();
    }
  }

  // --- Settings & preferences ---

  async updateSettings(patch: Partial<Omit<Settings, "id">>): Promise<void> {
    const settings = await this.db.saveSettings(patch);
    this.alerts.configure({
      soundEnabled: settings.soundEnabled,
      hapticsEnabled: settings.hapticsEnabled,
    });
    this.patch({ settings });
  }

  async setViewMode(viewMode: ViewMode): Promise<void> {
    await this.updateSettings({ viewMode });
  }

  async setUnitSystem(unitSystem: UnitSystem): Promise<void> {
    await this.updateSettings({ unitSystem });
  }

  async setTheme(theme: ThemePreference): Promise<void> {
    await this.updateSettings({ theme });
  }

  setSummaryPeriod(period: "weekly" | "monthly"): void {
    const summary = computeSummaryReport(this.state.sessions, period);
    this.patch({ summaryPeriod: period, summary });
  }

  // --- Session CRUD, Export, Import, Demo seeding ---

  async deleteSessions(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.session.bulkDelete(ids);
    await this.refreshSessions();
    await this.refreshStorageQuota();
    this.alerts.toast(`Deleted ${ids.length} session(s)`, "info");
  }

  exportSessionsCsv(): string {
    const headers = [
      "id",
      "started",
      "ended",
      "duration_sec",
      "distance_km",
      "average_speed_kmph",
      "max_speed_kmph",
      "energy_kcal",
      "steps",
      "source",
      "partial",
    ];
    const rows = this.state.sessions.map((s) => [
      s.id ?? "",
      new Date(s.started).toISOString(),
      new Date(s.ended).toISOString(),
      s.duration,
      s.distance.toFixed(3),
      s.averageSpeed.toFixed(2),
      (s.maxSpeed ?? s.averageSpeed).toFixed(2),
      s.energyExpended,
      s.steps ?? 0,
      s.source ?? "ble",
      s.partial ? "true" : "false",
    ]);
    return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  }

  exportSessionsJson(): string {
    return JSON.stringify(
      {
        version: 3,
        exportedAt: new Date().toISOString(),
        units: "metric (km, km/h, sec, kcal)",
        sessions: this.state.sessions,
      },
      null,
      2
    );
  }

  async importSessionsJson(rawJson: string): Promise<number> {
    const parsed = JSON.parse(rawJson) as unknown;
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && "sessions" in parsed && Array.isArray((parsed as { sessions: unknown[] }).sessions)
        ? (parsed as { sessions: unknown[] }).sessions
        : [];

    const valid: Session[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const started = Number(obj.started);
      const ended = Number(obj.ended);
      const duration = Number(obj.duration);
      const distance = Number(obj.distance);
      const averageSpeed = Number(obj.averageSpeed);
      const energyExpended = Number(obj.energyExpended);
      if (
        !Number.isFinite(started) ||
        !Number.isFinite(ended) ||
        !Number.isFinite(duration) ||
        !Number.isFinite(distance)
      ) {
        continue;
      }
      valid.push({
        started,
        ended,
        duration,
        distance,
        averageSpeed: Number.isFinite(averageSpeed) ? averageSpeed : 0,
        maxSpeed: Number.isFinite(Number(obj.maxSpeed)) ? Number(obj.maxSpeed) : undefined,
        energyExpended: Number.isFinite(energyExpended) ? energyExpended : 0,
        steps: Number.isFinite(Number(obj.steps)) && Number(obj.steps) > 0 ? Number(obj.steps) : undefined,
        source: obj.source === "sim" ? "sim" : "ble",
        partial: Boolean(obj.partial),
      });
    }

    if (valid.length === 0) {
      throw new Error("No valid sessions found in JSON file");
    }

    await this.db.session.bulkAdd(valid);
    await this.refreshSessions();
    await this.refreshStorageQuota();
    this.alerts.toast(`Imported ${valid.length} session(s)`, "success");
    return valid.length;
  }

  async seedDemoHistory(): Promise<void> {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    // Generate 10 realistic sessions spread across the past 3 weeks with telemetry points for charts
    const templates = [
      { daysAgo: 0, hour: 9, minutes: 28, avgKmph: 2.9, peakKmph: 3.4 },
      { daysAgo: 1, hour: 14, minutes: 35, avgKmph: 2.6, peakKmph: 3.2 },
      { daysAgo: 2, hour: 10, minutes: 22, avgKmph: 3.8, peakKmph: 5.2 },
      { daysAgo: 3, hour: 16, minutes: 40, avgKmph: 2.5, peakKmph: 2.9 },
      { daysAgo: 5, hour: 11, minutes: 25, avgKmph: 3.1, peakKmph: 4.0 },
      { daysAgo: 7, hour: 9, minutes: 30, avgKmph: 2.8, peakKmph: 3.5 },
      { daysAgo: 9, hour: 15, minutes: 45, avgKmph: 2.4, peakKmph: 3.0 },
      { daysAgo: 12, hour: 10, minutes: 20, avgKmph: 4.2, peakKmph: 5.4 },
      { daysAgo: 16, hour: 13, minutes: 32, avgKmph: 2.7, peakKmph: 3.2 },
      { daysAgo: 21, hour: 9, minutes: 38, avgKmph: 3.0, peakKmph: 3.8 },
    ];

    const sessionsToAdd: Session[] = [];
    const pointsToAdd: TreadmillData[] = [];

    for (const tpl of templates) {
      const startDate = new Date(now - tpl.daysAgo * dayMs);
      startDate.setHours(tpl.hour, 15, 0, 0);
      const started = startDate.getTime();
      const duration = tpl.minutes * 60;
      const ended = started + duration * 1000;
      const distance = Math.round(((tpl.avgKmph * duration) / 3600) * 1000) / 1000;
      const kcal = Math.round(distance * 62);
      const sessionSteps = Math.round(distance * 1380);

      sessionsToAdd.push({
        started,
        ended,
        duration,
        distance,
        averageSpeed: tpl.avgKmph,
        maxSpeed: tpl.peakKmph,
        energyExpended: kcal,
        steps: sessionSteps,
        caloriesSource: "calculated",
        source: "sim",
      });

      // Add 30 sample telemetry points so the detail ECharts line graph renders cleanly
      const steps = 30;
      let distAcc = 0;
      for (let i = 0; i <= steps; i++) {
        const frac = i / steps;
        const elapsed = Math.round(frac * duration);
        // Smooth warm-up -> middle wave -> cool-down profile
        const envelope = frac < 0.1 ? frac / 0.1 : frac > 0.9 ? (1 - frac) / 0.1 : 1;
        const wave = Math.sin(frac * Math.PI * 3) * 0.4;
        const speed = Math.max(
          1.2,
          Math.min(tpl.peakKmph, Math.round((tpl.avgKmph * (0.75 + 0.35 * envelope) + wave) * 10) / 10)
        );
        if (i > 0) {
          distAcc += (speed * (duration / steps)) / 3600;
        }
        pointsToAdd.push({
          timestamp: started + elapsed * 1000,
          speed,
          distance: Math.round(distAcc * 1000) / 1000,
          elapsedTime: elapsed,
          formattedTime: formatClock(elapsed),
          kcal: Math.round(distAcc * 62),
        });
      }
    }

    await this.db.session.bulkAdd(sessionsToAdd);
    await this.db.treadmillData.bulkPut(pointsToAdd);
    await this.refreshSessions();
    await this.refreshStorageQuota();
    this.alerts.toast(`Added ${sessionsToAdd.length} sample sessions`, "success");
  }
}
