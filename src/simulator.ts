// Virtual FTMS walking pad simulator that exercises the exact same binary packet encoders/parsers.

import {
  ControlPointOpCode,
  ControlPointResponse,
  ControlPointResult,
  SpeedRange,
  SupportedTrainingStatus,
  buildSetSpeedCommand,
  buildStartCommand,
  buildStopCommand,
  buildTrainingStatusPacket,
  buildTreadmillDataPacket,
  controlPointResultName,
  formatHex,
  normalizeTrainingStatus,
  parseControlPointResponse,
  parseFitnessMachineStatus,
  parseTrainingStatusNotification,
  parseTreadmillNotification,
} from "./ftms";
import {
  ConnectionState,
  DeviceInfo,
  DiagnosticLogEntry,
  TrainingStatus,
  TransportCallbacks,
  TreadmillData,
  TreadmillTransport,
} from "./transport";
import { formatClock, roundToIncrement } from "./units";

const SIM_SPEED_RANGE: SpeedRange = {
  minKmph: 1.0,
  maxKmph: 6.4,
  incrementKmph: 0.1,
  rawMinKmph: 1.0,
  rawMaxKmph: 6.4,
  rawIncrementKmph: 0.1,
  suspectedMphEncoded: false,
};

export class SimulatedTreadmillTransport implements TreadmillTransport {
  readonly isSimulated = true;

  private callbacks: TransportCallbacks;
  private _connectionState: ConnectionState = "disconnected";
  private _status: SupportedTrainingStatus = "Idle";
  private _targetSpeedKmph = 2.4;
  private _currentSpeedKmph = 0;
  private _speedCommandPending = false;
  private _speedScaleMode: "metric" | "fitshow-mph-as-kmph" = "metric";
  private _timeScale = 1;

  private elapsedSeconds = 0;
  private distanceMeters = 0;
  private deviceKcal = 0;
  private simSteps = 0;
  private tickTimer?: ReturnType<typeof setInterval>;
  private preWorkoutTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;

  private readonly _deviceInfo: DeviceInfo = {
    name: "FS-SIM-01 (Virtual Walking Pad)",
    manufacturer: "FITSHOW (Simulated)",
    model: "FS-BT-T4-SIM",
    hardwareRevision: "1.0",
    softwareRevision: "1.2.6-sim",
    hasControlPoint: true,
    hasFitnessMachineStatus: true,
    hasVendorService: true,
    features: {
      machineFlagsRaw: 0x1604,
      targetFlagsRaw: 0x0001,
      machineFeatures: ["Total Distance", "Expended Energy", "Elapsed Time"],
      targetFeatures: ["Speed Target"],
    },
    speedRange: { ...SIM_SPEED_RANGE },
  };

  constructor(callbacks: TransportCallbacks) {
    this.callbacks = callbacks;
  }

  get name(): string {
    return this._deviceInfo.name;
  }

  get connectionState(): ConnectionState {
    return this._connectionState;
  }

  get status(): SupportedTrainingStatus {
    return this._status;
  }

  get deviceInfo(): DeviceInfo {
    return this._deviceInfo;
  }

  get targetSpeedKmph(): number {
    return this._targetSpeedKmph;
  }

  get speedCommandPending(): boolean {
    return this._speedCommandPending;
  }

  get speedScaleMode(): "metric" | "fitshow-mph-as-kmph" {
    return this._speedScaleMode;
  }

  get timeScale(): number {
    return this._timeScale;
  }

  setTimeScale(scale: number) {
    this._timeScale = Math.max(1, Math.min(20, scale));
    this.log("info", "SIM", `Simulation speed set to ${this._timeScale}x`);
  }

  setSpeedScaleMode(mode: "metric" | "fitshow-mph-as-kmph"): void {
    this._speedScaleMode = mode;
    this.log("info", "SIM", `Scale mode: ${mode}`);
  }

  private log(
    direction: DiagnosticLogEntry["direction"],
    tag: string,
    message: string,
    hex?: string
  ) {
    this.callbacks.onLog({
      timestamp: Date.now(),
      direction,
      tag,
      message,
      hex,
    });
  }

  private setConnectionState(state: ConnectionState, attempt?: number) {
    this._connectionState = state;
    this.callbacks.onConnectionState(state, attempt);
  }

  private emitTrainingStatus(code: number) {
    const view = buildTrainingStatusPacket(code);
    const parsed = parseTrainingStatusNotification(view);
    const normalized = normalizeTrainingStatus(parsed.status, parsed.stringFromStatus);
    this._status = normalized;
    const status: TrainingStatus = {
      timestamp: Date.now(),
      status: parsed.status,
      stringFromStatus: normalized,
      rawString: parsed.stringFromStatus,
    };
    this.log("rx", "0x2AD3", `Training status: ${normalized}`, formatHex(new Uint8Array(view.buffer)));
    this.callbacks.onTrainingStatus(status);
  }

  private emitMachineStatus(bytes: number[]) {
    const buf = new ArrayBuffer(bytes.length);
    const arr = new Uint8Array(buf);
    arr.set(bytes);
    const evt = parseFitnessMachineStatus(new DataView(buf));
    this.log("rx", "0x2ADA", evt.name, formatHex(arr));
    this.callbacks.onMachineStatus(evt);
  }

  private emitControlResponse(requestOpCode: number, resultCode: number): ControlPointResponse {
    const buf = new ArrayBuffer(3);
    const view = new DataView(buf);
    view.setUint8(0, ControlPointOpCode.RESPONSE_CODE);
    view.setUint8(1, requestOpCode);
    view.setUint8(2, resultCode);
    const resp = parseControlPointResponse(view);
    this.log(
      "rx",
      "0x2AD9",
      `Response to 0x${requestOpCode.toString(16).padStart(2, "0")}: ${controlPointResultName(resultCode)}`,
      formatHex(new Uint8Array(buf))
    );
    this.callbacks.onControlResponse(resp);
    return resp;
  }

  async connect(): Promise<void> {
    this.setConnectionState("connecting");
    this.log("info", "SIM", "Connecting to virtual FTMS treadmill...");
    await new Promise((r) => setTimeout(r, 250));
    this.callbacks.onDeviceInfo(this._deviceInfo);
    this.setConnectionState("connected");
    this.emitTrainingStatus(0x01); // Idle
    this.startTickLoop();
    this.log("info", "SIM", "Virtual treadmill ready");
  }

  async disconnect(): Promise<void> {
    this.clearTimers();
    this._currentSpeedKmph = 0;
    this.setConnectionState("disconnected");
    this.log("info", "SIM", "Virtual treadmill disconnected");
  }

  cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.setConnectionState("disconnected");
    this.log("info", "SIM", "Simulated reconnect cancelled");
  }

  simulateConnectionDrop(): void {
    if (this._connectionState !== "connected") return;
    this.clearTickLoop();
    this.setConnectionState("reconnecting", 1);
    this.log("warn", "SIM", "Simulated BLE link drop — reconnecting in 2s...");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.setConnectionState("connected");
      this.startTickLoop();
      this.log("info", "SIM", "Simulated link restored");
    }, 2000);
  }

  private clearTickLoop() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  private clearTimers() {
    this.clearTickLoop();
    if (this.preWorkoutTimer) {
      clearTimeout(this.preWorkoutTimer);
      this.preWorkoutTimer = undefined;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private startTickLoop() {
    this.clearTickLoop();
    // 500ms tick = 2 Hz telemetry (mirrors real walking pad notification cadence)
    this.tickTimer = setInterval(() => {
      if (this._connectionState !== "connected") return;

      const dtSeconds = 0.5 * this._timeScale;

      if (this._status === "Manual Mode (Quick Start)") {
        // Belt accelerates/decelerates smoothly toward target speed (~0.8 km/h per second)
        const maxDelta = 0.8 * dtSeconds;
        const diff = this._targetSpeedKmph - this._currentSpeedKmph;
        if (Math.abs(diff) <= maxDelta) {
          this._currentSpeedKmph = this._targetSpeedKmph;
        } else {
          this._currentSpeedKmph += Math.sign(diff) * maxDelta;
        }

        // Tiny realistic belt jitter (+/- 0.02 km/h) when cruising
        const jitter = this._currentSpeedKmph > 0 ? (Math.random() - 0.5) * 0.04 : 0;
        const reportedSpeed = Math.max(0, Math.round((this._currentSpeedKmph + jitter) * 100) / 100);

        this.elapsedSeconds += dtSeconds;
        this.distanceMeters += (this._currentSpeedKmph / 3.6) * dtSeconds;
        // Naive device kcal estimate (~55 kcal/km) & realistic walking stride (~1.38 steps/meter)
        this.deviceKcal = (this.distanceMeters / 1000) * 55;
        const nextSteps = Math.floor(this.distanceMeters * 1.38);
        if (nextSteps !== this.simSteps) {
          this.simSteps = nextSteps;
          this.callbacks.onSteps(this.simSteps);
        }

        const packet = buildTreadmillDataPacket({
          instantaneousSpeedKmph: reportedSpeed,
          totalDistanceMeters: this.distanceMeters,
          totalEnergyKcal: this.deviceKcal,
          elapsedTimeSeconds: Math.floor(this.elapsedSeconds),
        });
        const parsed = parseTreadmillNotification(packet);
        const data: TreadmillData = {
          timestamp: Date.now(),
          speed: parsed.instantaneousSpeed,
          distance: parsed.totalDistance / 1000,
          elapsedTime: parsed.elapsedTime,
          formattedTime: formatClock(parsed.elapsedTime),
          kcal: parsed.totalEnergy,
          steps: this.simSteps,
        };
        this.callbacks.onData(data);
      } else if (this._currentSpeedKmph > 0) {
        // Decelerate belt to zero after stop/pause
        this._currentSpeedKmph = Math.max(0, this._currentSpeedKmph - 1.5 * dtSeconds);
      }
    }, 500);
  }

  async start(): Promise<boolean> {
    if (this._connectionState !== "connected") return false;
    const cmd = buildStartCommand();
    this.log("tx", "0x2AD9", "Start / Resume", formatHex(cmd));
    this.emitControlResponse(ControlPointOpCode.START_OR_RESUME, ControlPointResult.SUCCESS);

    if (this._status === "Idle" || this._status === "Post-Workout") {
      this.elapsedSeconds = 0;
      this.distanceMeters = 0;
      this.deviceKcal = 0;
      this.simSteps = 0;
      this._currentSpeedKmph = 0;
      if (this._targetSpeedKmph < SIM_SPEED_RANGE.minKmph) {
        this._targetSpeedKmph = 2.4;
      }
      this.emitTrainingStatus(0x0e); // Pre-Workout
      this.emitMachineStatus([0x04]); // Started or Resumed by User

      if (this.preWorkoutTimer) clearTimeout(this.preWorkoutTimer);
      this.preWorkoutTimer = setTimeout(() => {
        if (this._connectionState === "connected" && this._status === "Pre-Workout") {
          this.emitTrainingStatus(0x0d); // Manual Mode (Quick Start)
        }
      }, 900);
    } else if (this._status === "Pre-Workout") {
      this.emitTrainingStatus(0x0d);
    }
    return true;
  }

  async pause(): Promise<boolean> {
    if (this._connectionState !== "connected") return false;
    this.log("tx", "0x2AD9", "Pause", "0x08 0x02");
    this.emitControlResponse(ControlPointOpCode.STOP_OR_PAUSE, ControlPointResult.SUCCESS);
    this.emitMachineStatus([0x02, 0x02]); // Paused by User
    this._currentSpeedKmph = 0;
    this.emitTrainingStatus(0x0e); // Hold in Pre-Workout pause state without ending session
    return true;
  }

  async stop(): Promise<boolean> {
    if (this._connectionState !== "connected") return false;
    const cmd = buildStopCommand();
    this.log("tx", "0x2AD9", "Stop", formatHex(cmd));
    this.emitControlResponse(ControlPointOpCode.STOP_OR_PAUSE, ControlPointResult.SUCCESS);
    this.emitMachineStatus([0x02, 0x01]); // Stopped by User
    this._currentSpeedKmph = 0;

    if (this._status !== "Idle") {
      this.emitTrainingStatus(0x0f); // Post-Workout (triggers session save)
      setTimeout(() => {
        if (this._connectionState === "connected" && this._status === "Post-Workout") {
          this.emitTrainingStatus(0x01); // Idle
        }
      }, 600);
    }
    return true;
  }

  async setSpeed(speedKmph: number): Promise<boolean> {
    if (this._connectionState !== "connected" || this._speedCommandPending) return false;
    const clamped = Math.max(
      SIM_SPEED_RANGE.minKmph,
      Math.min(SIM_SPEED_RANGE.maxKmph, speedKmph)
    );
    const snapped = Math.round(roundToIncrement(clamped, SIM_SPEED_RANGE.incrementKmph) * 100) / 100;
    const cmd = buildSetSpeedCommand(snapped);
    this._speedCommandPending = true;
    try {
      this.log("tx", "0x2AD9", `Set Target Speed -> ${snapped.toFixed(1)} km/h`, formatHex(cmd));
      this._targetSpeedKmph = snapped;
      this.emitControlResponse(ControlPointOpCode.SET_TARGET_SPEED, ControlPointResult.SUCCESS);
      const rawSpeed = Math.round(snapped * 100);
      this.emitMachineStatus([0x05, rawSpeed & 0xff, (rawSpeed >> 8) & 0xff]);
      return true;
    } finally {
      this._speedCommandPending = false;
    }
  }

  async sendRawControlPoint(command: Uint8Array<ArrayBuffer>): Promise<boolean> {
    if (command.length === 0) return false;
    this.log("tx", "0x2AD9", "Raw command", formatHex(command));
    const op = command[0];
    if (op === ControlPointOpCode.SET_TARGET_SPEED && command.length >= 3) {
      const kmph = (command[1] | (command[2] << 8)) / 100;
      return this.setSpeed(kmph);
    }
    if (op === ControlPointOpCode.START_OR_RESUME) return this.start();
    if (op === ControlPointOpCode.STOP_OR_PAUSE) {
      return command[1] === 0x02 ? this.pause() : this.stop();
    }
    this.emitControlResponse(op, ControlPointResult.SUCCESS);
    return true;
  }

  async sendRawVendor(command: Uint8Array<ArrayBuffer>): Promise<boolean> {
    this.log("tx", "0xFFF2", `Sim vendor write (${command.length}B)`, formatHex(command));
    return true;
  }
}
