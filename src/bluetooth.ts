// Real Web Bluetooth FTMS transport implementation.

import {
  ControlPointOpCode,
  ControlPointResponse,
  ControlPointResult,
  DEFAULT_SPEED_RANGE,
  DeviceInformationService,
  DeviceNameCharacteristic,
  FitnessMachineControlPointCharacteristic,
  FitnessMachineFeatureCharacteristic,
  FitnessMachineService,
  FitnessMachineStatusCharacteristic,
  FitshowNotifyCharacteristic,
  FitshowVendorService,
  FitshowWriteCharacteristic,
  GenericAccessService,
  HardwareRevisionCharacteristic,
  ManufacturerNameCharacteristic,
  ModelNumberCharacteristic,
  SoftwareRevisionCharacteristic,
  SpeedRange,
  SupportedSpeedRangeCharacteristic,
  SupportedTrainingStatus,
  TrainingStatusCharacteristic,
  TreadmillDataCharacteristic,
  buildPauseCommand,
  buildRequestControlCommand,
  buildSetSpeedCommand,
  buildStartCommand,
  buildStopCommand,
  formatHex,
  normalizeTrainingStatus,
  parseControlPointResponse,
  parseFitnessMachineFeature,
  parseFitnessMachineStatus,
  parseFitshowVendorFrame,
  parseSupportedSpeedRange,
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

const KM_PER_MILE = 1.609344;
const CONTROL_POINT_TIMEOUT_MS = 3500;
const MAX_RECONNECT_ATTEMPTS = 5;

export async function isWebBluetoothAvailable(): Promise<boolean> {
  if (!navigator?.bluetooth) return false;
  try {
    return await navigator.bluetooth.getAvailability();
  } catch {
    return false;
  }
}

export async function requestTreadmillDevice(): Promise<BluetoothDevice> {
  if (!navigator?.bluetooth) {
    throw new Error("Web Bluetooth is not available in this browser");
  }
  return await navigator.bluetooth.requestDevice({
    filters: [{ services: [FitnessMachineService] }],
    optionalServices: [
      GenericAccessService,
      DeviceInformationService,
      FitshowVendorService,
    ],
  });
}

type DiscoveredProfile = {
  fitnessMachine: BluetoothRemoteGATTService;
  treadmillData: BluetoothRemoteGATTCharacteristic;
  trainingStatus: BluetoothRemoteGATTCharacteristic;
  fitnessMachineStatus?: BluetoothRemoteGATTCharacteristic;
  controlPoint?: BluetoothRemoteGATTCharacteristic;
  feature?: BluetoothRemoteGATTCharacteristic;
  supportedSpeedRange?: BluetoothRemoteGATTCharacteristic;
  vendorNotify?: BluetoothRemoteGATTCharacteristic;
  vendorWrite?: BluetoothRemoteGATTCharacteristic;
  hasVendorService: boolean;
};

export class BluetoothTreadmillTransport implements TreadmillTransport {
  readonly isSimulated = false;

  private device: BluetoothDevice;
  private callbacks: TransportCallbacks;
  private gatt?: BluetoothRemoteGATTServer;
  private profile?: DiscoveredProfile;

  private _connectionState: ConnectionState = "disconnected";
  private _status: SupportedTrainingStatus = "Idle";
  private _targetSpeedKmph = DEFAULT_SPEED_RANGE.minKmph;
  private _speedCommandPending = false;
  private _speedScaleMode: "metric" | "fitshow-mph-as-kmph" = "metric";
  private _deviceInfo: DeviceInfo;

  private wasConnected = false;
  private reconnectAttempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private hasControl = false;

  // Pending control point indication resolver
  private pendingControlWaiter?: {
    expectedOpCode: number;
    resolve: (res: ControlPointResponse) => void;
    timer: ReturnType<typeof setTimeout>;
  };

  // Bound event listeners so they can be cleanly removed on disconnect/reconnect
  private readonly handleGattDisconnected = () => this.onUnexpectedDisconnect();
  private readonly handleTreadmillData = (e: Event) => this.onTreadmillDataEvent(e);
  private readonly handleTrainingStatus = (e: Event) => this.onTrainingStatusEvent(e);
  private readonly handleMachineStatus = (e: Event) => this.onMachineStatusEvent(e);
  private readonly handleControlIndication = (e: Event) => this.onControlIndicationEvent(e);
  private readonly handleVendorNotify = (e: Event) => this.onVendorNotifyEvent(e);
  private lastLoggedSpeed = -1;
  private dataPacketCount = 0;
  private lastVendorHex = "";
  private latestSteps = 0;

  constructor(device: BluetoothDevice, callbacks: TransportCallbacks) {
    this.device = device;
    this.callbacks = callbacks;
    this._deviceInfo = {
      name: device.name || "Unknown Treadmill",
      hasControlPoint: false,
      hasFitnessMachineStatus: false,
      hasVendorService: false,
      speedRange: { ...DEFAULT_SPEED_RANGE },
    };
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

  setSpeedScaleMode(mode: "metric" | "fitshow-mph-as-kmph"): void {
    this._speedScaleMode = mode;
    this.log(
      "info",
      "FTMS",
      `Speed command scale mode set to ${mode === "fitshow-mph-as-kmph" ? "FITSHOW (mph value in km/h field)" : "Standard FTMS (km/h)"}`
    );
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

  async connect(): Promise<void> {
    this.setConnectionState("connecting");
    this.device.removeEventListener("gattserverdisconnected", this.handleGattDisconnected);
    this.device.addEventListener("gattserverdisconnected", this.handleGattDisconnected);

    if (!this.device.gatt) {
      this.setConnectionState("disconnected");
      throw new Error("Device does not expose a GATT server");
    }

    try {
      this.log("info", "BLE", `Connecting to ${this.name}...`);
      this.gatt = await this.device.gatt.connect();
      await this.discoverAndSubscribe(this.gatt);
      this.wasConnected = true;
      this.reconnectAttempts = 0;
      this.setConnectionState("connected");
      this.log("info", "BLE", `Connected to ${this.name}`);
    } catch (err) {
      this.setConnectionState("disconnected");
      this.log("error", "BLE", `Connect failed: ${(err as Error).message}`);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.cancelReconnectTimer();
    this.wasConnected = false;
    this.hasControl = false;
    await this.detachCharacteristics();
    this.device.removeEventListener("gattserverdisconnected", this.handleGattDisconnected);
    if (this.device.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.setConnectionState("disconnected");
    this.log("info", "BLE", "Disconnected by user");
  }

  cancelReconnect(): void {
    this.cancelReconnectTimer();
    this.wasConnected = false;
    this.reconnectAttempts = 0;
    this.setConnectionState("disconnected");
    this.log("info", "BLE", "Reconnection cancelled");
  }

  private cancelReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private onUnexpectedDisconnect() {
    this.hasControl = false;
    this.clearPendingControlWaiter();
    if (this.wasConnected && this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      this.scheduleReconnect();
    } else {
      this.setConnectionState("disconnected");
      this.log("warn", "BLE", "Device disconnected");
    }
  }

  private scheduleReconnect() {
    this.reconnectAttempts++;
    this.setConnectionState("reconnecting", this.reconnectAttempts);
    const delayMs = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 16000);
    this.log(
      "warn",
      "BLE",
      `Connection lost; retrying (${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}) in ${delayMs / 1000}s`
    );

    this.reconnectTimer = setTimeout(async () => {
      try {
        if (!this.device.gatt) {
          throw new Error("GATT server unavailable");
        }
        this.gatt = await this.device.gatt.connect();
        await this.discoverAndSubscribe(this.gatt);
        this.reconnectAttempts = 0;
        this.setConnectionState("connected");
        this.log("info", "BLE", "Reconnected successfully");
      } catch (err) {
        this.log("error", "BLE", `Reconnect attempt failed: ${(err as Error).message}`);
        if (this.wasConnected && this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          this.scheduleReconnect();
        } else {
          this.wasConnected = false;
          this.setConnectionState("disconnected");
        }
      }
    }, delayMs);
  }

  private async detachCharacteristics() {
    const p = this.profile;
    if (!p) return;
    p.treadmillData.removeEventListener("characteristicvaluechanged", this.handleTreadmillData);
    p.trainingStatus.removeEventListener("characteristicvaluechanged", this.handleTrainingStatus);
    p.fitnessMachineStatus?.removeEventListener(
      "characteristicvaluechanged",
      this.handleMachineStatus
    );
    p.controlPoint?.removeEventListener(
      "characteristicvaluechanged",
      this.handleControlIndication
    );
    p.vendorNotify?.removeEventListener(
      "characteristicvaluechanged",
      this.handleVendorNotify
    );
    try {
      if (this.device.gatt?.connected) {
        await Promise.allSettled([
          p.treadmillData.stopNotifications(),
          p.trainingStatus.stopNotifications(),
          p.fitnessMachineStatus?.stopNotifications(),
          p.controlPoint?.stopNotifications(),
          p.vendorNotify?.stopNotifications(),
        ]);
      }
    } catch {
      // Ignore cleanup errors when GATT already dropped
    }
    this.profile = undefined;
  }

  private async readOptionalString(
    service: BluetoothRemoteGATTService,
    uuid: number
  ): Promise<string | undefined> {
    try {
      const char = await service.getCharacteristic(uuid);
      const val = await char.readValue();
      return new TextDecoder().decode(val).replace(/\0/g, "").trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async discoverAndSubscribe(gatt: BluetoothRemoteGATTServer) {
    await this.detachCharacteristics();

    const fitnessMachine = await gatt.getPrimaryService(FitnessMachineService);
    const treadmillData = await fitnessMachine.getCharacteristic(TreadmillDataCharacteristic);
    const trainingStatus = await fitnessMachine.getCharacteristic(TrainingStatusCharacteristic);

    const optionalChar = async (uuid: number) => {
      try {
        return await fitnessMachine.getCharacteristic(uuid);
      } catch {
        return undefined;
      }
    };

    const [fitnessMachineStatus, controlPoint, feature, supportedSpeedRange] = await Promise.all([
      optionalChar(FitnessMachineStatusCharacteristic),
      optionalChar(FitnessMachineControlPointCharacteristic),
      optionalChar(FitnessMachineFeatureCharacteristic),
      optionalChar(SupportedSpeedRangeCharacteristic),
    ]);

    let hasVendorService = false;
    let vendorNotify: BluetoothRemoteGATTCharacteristic | undefined;
    let vendorWrite: BluetoothRemoteGATTCharacteristic | undefined;
    try {
      const vendorSvc = await gatt.getPrimaryService(FitshowVendorService);
      hasVendorService = true;
      try {
        vendorNotify = await vendorSvc.getCharacteristic(FitshowNotifyCharacteristic);
      } catch {
        // Optional
      }
      try {
        vendorWrite = await vendorSvc.getCharacteristic(FitshowWriteCharacteristic);
      } catch {
        // Optional
      }
      this.log(
        "info",
        "0xFFF0",
        `Detected FITSHOW vendor service (0xFFF1=${!!vendorNotify}, 0xFFF2=${!!vendorWrite})`
      );
    } catch {
      // Not present
    }

    // Optional Device Information (0x180A) & Generic Access (0x1800)
    let name = this.device.name || "Unknown Treadmill";
    let manufacturer: string | undefined;
    let model: string | undefined;
    let hardwareRevision: string | undefined;
    let softwareRevision: string | undefined;

    try {
      const gap = await gatt.getPrimaryService(GenericAccessService);
      const gapName = await this.readOptionalString(gap, DeviceNameCharacteristic);
      if (gapName) name = gapName;
    } catch {
      // Optional
    }

    try {
      const dis = await gatt.getPrimaryService(DeviceInformationService);
      [manufacturer, model, hardwareRevision, softwareRevision] = await Promise.all([
        this.readOptionalString(dis, ManufacturerNameCharacteristic),
        this.readOptionalString(dis, ModelNumberCharacteristic),
        this.readOptionalString(dis, HardwareRevisionCharacteristic),
        this.readOptionalString(dis, SoftwareRevisionCharacteristic),
      ]);
    } catch {
      // Optional
    }

    // Parse Supported Speed Range (0x2AD4)
    let speedRange: SpeedRange = { ...DEFAULT_SPEED_RANGE };
    if (supportedSpeedRange) {
      try {
        const raw = await supportedSpeedRange.readValue();
        speedRange = parseSupportedSpeedRange(raw);
        if (speedRange.suspectedMphEncoded) {
          this._speedScaleMode = "fitshow-mph-as-kmph";
        }
        this.log(
          "rx",
          "0x2AD4",
          `Supported speed range: ${speedRange.minKmph.toFixed(2)}–${speedRange.maxKmph.toFixed(2)} km/h (raw ${speedRange.rawMinKmph}–${speedRange.rawMaxKmph}, step ${speedRange.rawIncrementKmph})${
            speedRange.suspectedMphEncoded ? " [auto-enabled FITSHOW mph-in-km/h mode]" : ""
          }`,
          formatHex(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))
        );
      } catch (e) {
        this.log("warn", "0x2AD4", `Could not read speed range: ${(e as Error).message}`);
      }
    }

    // Parse Fitness Machine Features (0x2ACC)
    let features;
    if (feature) {
      try {
        const raw = await feature.readValue();
        features = parseFitnessMachineFeature(raw);
        this.log(
          "rx",
          "0x2ACC",
          `Features: ${features.machineFeatures.length} machine, ${features.targetFeatures.length} target`,
          formatHex(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))
        );
      } catch (e) {
        this.log("warn", "0x2ACC", `Could not read features: ${(e as Error).message}`);
      }
    }

    this.profile = {
      fitnessMachine,
      treadmillData,
      trainingStatus,
      fitnessMachineStatus,
      controlPoint,
      feature,
      supportedSpeedRange,
      vendorNotify,
      vendorWrite,
      hasVendorService,
    };

    this._deviceInfo = {
      name,
      manufacturer,
      model,
      hardwareRevision,
      softwareRevision,
      hasControlPoint: !!controlPoint,
      hasFitnessMachineStatus: !!fitnessMachineStatus,
      hasVendorService,
      features,
      speedRange,
    };
    this._targetSpeedKmph = speedRange.minKmph;
    this.callbacks.onDeviceInfo(this._deviceInfo);

    // Subscribe to notifications / indications
    treadmillData.addEventListener("characteristicvaluechanged", this.handleTreadmillData);
    await treadmillData.startNotifications();

    trainingStatus.addEventListener("characteristicvaluechanged", this.handleTrainingStatus);
    await trainingStatus.startNotifications();

    if (fitnessMachineStatus) {
      fitnessMachineStatus.addEventListener(
        "characteristicvaluechanged",
        this.handleMachineStatus
      );
      await fitnessMachineStatus.startNotifications();
      this.log("info", "0x2ADA", "Subscribed to Fitness Machine Status");
    }

    if (controlPoint && (controlPoint.properties.indicate || controlPoint.properties.notify)) {
      controlPoint.addEventListener(
        "characteristicvaluechanged",
        this.handleControlIndication
      );
      await controlPoint.startNotifications();
      this.log("info", "0x2AD9", "Subscribed to Control Point indications");
    }

    if (vendorNotify && (vendorNotify.properties.notify || vendorNotify.properties.indicate)) {
      try {
        vendorNotify.addEventListener("characteristicvaluechanged", this.handleVendorNotify);
        await vendorNotify.startNotifications();
        this.log("info", "0xFFF1", "Subscribed to FITSHOW vendor notifications");
      } catch (e) {
        this.log("warn", "0xFFF1", `Could not subscribe to 0xFFF1: ${(e as Error).message}`);
      }
    }

    // Read initial training status
    try {
      const initialRaw = await trainingStatus.readValue();
      this.processTrainingStatusView(initialRaw);
    } catch (e) {
      this.log("warn", "0x2AD3", `Initial status read skipped: ${(e as Error).message}`);
    }
  }

  private onTreadmillDataEvent(e: Event) {
    const target = e.target as BluetoothRemoteGATTCharacteristic;
    const view = target.value;
    if (!view) return;
    try {
      const parsed = parseTreadmillNotification(view);
      this.dataPacketCount++;
      if (
        this.dataPacketCount <= 3 ||
        parsed.instantaneousSpeed !== this.lastLoggedSpeed ||
        this.dataPacketCount % 10 === 0
      ) {
        this.lastLoggedSpeed = parsed.instantaneousSpeed;
        this.log(
          "rx",
          "0x2ACD",
          `pkt#${this.dataPacketCount} speed=${parsed.instantaneousSpeed.toFixed(2)}km/h dist=${parsed.totalDistance}m time=${parsed.elapsedTime}s kcal=${parsed.totalEnergy}`,
          formatHex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
        );
      }
      const data: TreadmillData = {
        timestamp: Date.now(),
        speed: parsed.instantaneousSpeed,
        distance: parsed.totalDistance / 1000,
        elapsedTime: parsed.elapsedTime,
        formattedTime: formatClock(parsed.elapsedTime),
        kcal: parsed.totalEnergy,
        steps: this.latestSteps || undefined,
        heartRate: parsed.heartRate || undefined,
        inclination: parsed.inclination || undefined,
      };
      this.callbacks.onData(data);
    } catch (err) {
      this.log("error", "0x2ACD", `Failed to parse data: ${(err as Error).message}`);
    }
  }

  private onTrainingStatusEvent(e: Event) {
    const target = e.target as BluetoothRemoteGATTCharacteristic;
    if (!target.value) return;
    this.processTrainingStatusView(target.value);
  }

  private processTrainingStatusView(view: DataView) {
    try {
      const parsed = parseTrainingStatusNotification(view);
      const normalized = normalizeTrainingStatus(parsed.status, parsed.stringFromStatus);
      this._status = normalized;
      const status: TrainingStatus = {
        timestamp: Date.now(),
        status: parsed.status,
        stringFromStatus: normalized,
        rawString: parsed.stringFromStatus,
      };
      this.log(
        "rx",
        "0x2AD3",
        `Training status: ${parsed.stringFromStatus}${
          normalized !== parsed.stringFromStatus ? ` (mapped -> ${normalized})` : ""
        }`,
        formatHex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      );
      this.callbacks.onTrainingStatus(status);
    } catch (err) {
      this.log("error", "0x2AD3", `Failed to parse status: ${(err as Error).message}`);
    }
  }

  private onMachineStatusEvent(e: Event) {
    const target = e.target as BluetoothRemoteGATTCharacteristic;
    const view = target.value;
    if (!view) return;
    try {
      const evt = parseFitnessMachineStatus(view);
      if (evt.opCode === 0xff) {
        this.hasControl = false;
      }
      if (evt.targetSpeedKmph !== undefined) {
        this._targetSpeedKmph = evt.targetSpeedKmph;
      }
      this.log(
        "rx",
        "0x2ADA",
        evt.name,
        formatHex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      );
      this.callbacks.onMachineStatus(evt);
    } catch (err) {
      this.log("error", "0x2ADA", `Failed to parse machine status: ${(err as Error).message}`);
    }
  }

  private onControlIndicationEvent(e: Event) {
    const target = e.target as BluetoothRemoteGATTCharacteristic;
    const view = target.value;
    if (!view) return;
    try {
      const response = parseControlPointResponse(view);
      this.log(
        "rx",
        "0x2AD9",
        `Response to 0x${response.requestOpCode.toString(16).padStart(2, "0")}: ${response.resultName}`,
        formatHex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      );
      this.callbacks.onControlResponse(response);

      if (
        this.pendingControlWaiter &&
        this.pendingControlWaiter.expectedOpCode === response.requestOpCode
      ) {
        const waiter = this.pendingControlWaiter;
        this.pendingControlWaiter = undefined;
        clearTimeout(waiter.timer);
        waiter.resolve(response);
      }
    } catch (err) {
      this.log("error", "0x2AD9", `Invalid control response: ${(err as Error).message}`);
    }
  }

  private onVendorNotifyEvent(e: Event) {
    const target = e.target as BluetoothRemoteGATTCharacteristic;
    const view = target.value;
    if (!view) return;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const frame = parseFitshowVendorFrame(bytes);

    if (frame?.kind === "running") {
      if (frame.steps !== this.latestSteps) {
        this.latestSteps = frame.steps;
        this.callbacks.onSteps(frame.steps);
      }
    } else if (frame?.kind === "idle") {
      this.latestSteps = 0;
    }

    const hex = formatHex(bytes);
    if (hex === this.lastVendorHex) return;
    this.lastVendorHex = hex;
    const note =
      frame?.kind === "running"
        ? `Running speed=${(frame.speedTenthsMph / 10).toFixed(1)}mph t=${frame.elapsedSeconds}s steps=${frame.steps}`
        : frame?.kind === "stopping"
          ? `Stopping speed=${(frame.speedTenthsMph / 10).toFixed(1)}mph`
          : frame?.kind === "speedAck"
            ? `Speed ack ${(frame.speedTenthsMph / 10).toFixed(1)}mph`
            : `Vendor frame (${bytes.length}B)`;
    this.log("rx", "0xFFF1", note, hex);
  }

  private clearPendingControlWaiter() {
    if (this.pendingControlWaiter) {
      clearTimeout(this.pendingControlWaiter.timer);
      this.pendingControlWaiter = undefined;
    }
  }

  private async writeControlPoint(
    command: Uint8Array<ArrayBuffer>,
    awaitIndication = true
  ): Promise<boolean> {
    const cp = this.profile?.controlPoint;
    if (!cp) {
      this.log("warn", "0x2AD9", "Control Point characteristic not available");
      return false;
    }

    const opCode = command[0];
    this.log("tx", "0x2AD9", `Write op 0x${opCode.toString(16).padStart(2, "0")}`, formatHex(command));

    let responsePromise: Promise<ControlPointResponse | null> = Promise.resolve(null);
    if (awaitIndication && (cp.properties.indicate || cp.properties.notify)) {
      this.clearPendingControlWaiter();
      responsePromise = new Promise<ControlPointResponse | null>((resolve) => {
        const timer = setTimeout(() => {
          if (this.pendingControlWaiter?.expectedOpCode === opCode) {
            this.pendingControlWaiter = undefined;
          }
          resolve(null);
        }, CONTROL_POINT_TIMEOUT_MS);
        this.pendingControlWaiter = { expectedOpCode: opCode, resolve, timer };
      });
    }

    try {
      if (cp.properties.write) {
        await cp.writeValueWithResponse(command);
      } else if (cp.properties.writeWithoutResponse) {
        await cp.writeValueWithoutResponse(command);
      } else {
        await cp.writeValue(command);
      }
    } catch (err) {
      this.clearPendingControlWaiter();
      this.log("error", "0x2AD9", `Write failed: ${(err as Error).message}`);
      return false;
    }

    const resp = await responsePromise;
    if (resp) {
      return resp.result === ControlPointResult.SUCCESS;
    }
    // If the device did not send an indication within timeout, treat GATT write ack as best-effort success
    return true;
  }

  private async ensureControl(): Promise<boolean> {
    if (this.hasControl) return true;
    const ok = await this.writeControlPoint(buildRequestControlCommand());
    if (ok) this.hasControl = true;
    return ok;
  }

  async start(): Promise<boolean> {
    if (!(await this.ensureControl())) return false;
    const ok = await this.writeControlPoint(buildStartCommand());
    return ok;
  }

  async stop(): Promise<boolean> {
    if (!(await this.ensureControl())) return false;
    return this.writeControlPoint(buildStopCommand());
  }

  async pause(): Promise<boolean> {
    if (!(await this.ensureControl())) return false;
    return this.writeControlPoint(buildPauseCommand());
  }

  async setSpeed(speedKmph: number): Promise<boolean> {
    if (this._speedCommandPending) return false;
    const range = this._deviceInfo.speedRange;

    let snappedKmph: number;
    let wireValue: number;

    if (this._speedScaleMode === "fitshow-mph-as-kmph") {
      // FITSHOW FS-BT-T4 expects mph digits in 0x2AD9 (e.g. 70 = 0.7 mph) with 0.1 mph step
      const rawMin = range.rawMinKmph ?? 0.6;
      const rawMax = range.rawMaxKmph ?? 3.8;
      const rawStep = range.rawIncrementKmph ?? 0.1;
      const reqMph = speedKmph / KM_PER_MILE;
      const clampedMph = Math.max(rawMin, Math.min(rawMax, reqMph));
      const snappedMph = Math.round(roundToIncrement(clampedMph, rawStep) * 100) / 100;
      wireValue = snappedMph;
      snappedKmph = Math.round(snappedMph * KM_PER_MILE * 1000) / 1000;
    } else {
      const clamped = Math.max(range.minKmph, Math.min(range.maxKmph, speedKmph));
      snappedKmph = Math.round(roundToIncrement(clamped, range.incrementKmph) * 100) / 100;
      wireValue = snappedKmph;
    }

    this.log(
      "info",
      "SPEED",
      `req=${speedKmph.toFixed(3)}km/h -> target=${snappedKmph.toFixed(2)}km/h (${(snappedKmph / KM_PER_MILE).toFixed(2)}mph) wire=${wireValue.toFixed(2)} (${this._speedScaleMode})`
    );

    this._speedCommandPending = true;
    try {
      if (!(await this.ensureControl())) return false;
      this._targetSpeedKmph = snappedKmph;
      return await this.writeControlPoint(buildSetSpeedCommand(wireValue));
    } finally {
      this._speedCommandPending = false;
    }
  }

  async sendRawControlPoint(command: Uint8Array<ArrayBuffer>): Promise<boolean> {
    return this.writeControlPoint(command);
  }

  async sendRawVendor(command: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const vw = this.profile?.vendorWrite;
    if (!vw) {
      this.log("warn", "0xFFF2", "FITSHOW vendor write characteristic (0xFFF2) not available");
      return false;
    }
    this.log("tx", "0xFFF2", `Write vendor (${command.length}B)`, formatHex(command));
    try {
      if (vw.properties.writeWithoutResponse) {
        await vw.writeValueWithoutResponse(command);
      } else {
        await vw.writeValueWithResponse(command);
      }
      return true;
    } catch (err) {
      this.log("error", "0xFFF2", `Vendor write failed: ${(err as Error).message}`);
      return false;
    }
  }
}
