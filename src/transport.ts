// Shared domain types and transport interface implemented by both Web Bluetooth and the virtual FTMS simulator.

import type {
  ControlPointResponse,
  FitnessMachineFeatures,
  FitnessMachineStatusEvent,
  SpeedRange,
  SupportedTrainingStatus,
} from "./ftms";

export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export type TreadmillData = {
  timestamp: number;
  speed: number; // km/h
  distance: number; // km
  elapsedTime: number; // seconds
  formattedTime: string;
  kcal: number;
  steps?: number;
  heartRate?: number;
  inclination?: number;
};

export type TrainingStatus = {
  timestamp: number;
  status: number;
  stringFromStatus: SupportedTrainingStatus;
  rawString?: string;
};

export type Session = {
  id?: number; // autoincremented by Dexie
  started: number;
  ended: number;
  duration: number; // seconds
  distance: number; // km
  averageSpeed: number; // km/h
  maxSpeed?: number; // km/h
  energyExpended: number; // kcal
  steps?: number;
  caloriesSource?: "calculated" | "device";
  source?: "ble" | "sim";
  partial?: boolean;
};

export type DeviceInfo = {
  name: string;
  manufacturer?: string;
  model?: string;
  hardwareRevision?: string;
  softwareRevision?: string;
  hasControlPoint: boolean;
  hasFitnessMachineStatus: boolean;
  hasVendorService: boolean;
  features?: FitnessMachineFeatures;
  speedRange: SpeedRange;
};

export type DiagnosticLogEntry = {
  timestamp: number;
  direction: "tx" | "rx" | "info" | "warn" | "error";
  tag: string;
  message: string;
  hex?: string;
};

export type TransportCallbacks = {
  onData: (data: TreadmillData) => void;
  onSteps: (steps: number) => void;
  onTrainingStatus: (status: TrainingStatus) => void;
  onMachineStatus: (status: FitnessMachineStatusEvent) => void;
  onControlResponse: (response: ControlPointResponse) => void;
  onConnectionState: (state: ConnectionState, attempt?: number) => void;
  onDeviceInfo: (info: DeviceInfo) => void;
  onLog: (entry: DiagnosticLogEntry) => void;
};

export interface TreadmillTransport {
  readonly isSimulated: boolean;
  readonly name: string;
  readonly connectionState: ConnectionState;
  readonly status: SupportedTrainingStatus;
  readonly deviceInfo: DeviceInfo;
  readonly targetSpeedKmph: number;
  readonly speedCommandPending: boolean;
  readonly speedScaleMode: "metric" | "fitshow-mph-as-kmph";

  setSpeedScaleMode(mode: "metric" | "fitshow-mph-as-kmph"): void;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  cancelReconnect(): void;
  start(): Promise<boolean>;
  stop(): Promise<boolean>;
  pause(): Promise<boolean>;
  setSpeed(speedKmph: number): Promise<boolean>;
  sendRawControlPoint(command: Uint8Array<ArrayBuffer>): Promise<boolean>;
  sendRawVendor(command: Uint8Array<ArrayBuffer>): Promise<boolean>;
}
