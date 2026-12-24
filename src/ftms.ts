// Pure Bluetooth Fitness Machine Service (FTMS 1.0) protocol constants, parsers, and encoders.

export const GenericAccessService = 0x1800;
export const DeviceNameCharacteristic = 0x2a00;

export const DeviceInformationService = 0x180a;
export const ManufacturerNameCharacteristic = 0x2a29;
export const ModelNumberCharacteristic = 0x2a24;
export const HardwareRevisionCharacteristic = 0x2a27;
export const SoftwareRevisionCharacteristic = 0x2a28;

export const FitnessMachineService = 0x1826;
export const FitnessMachineFeatureCharacteristic = 0x2acc;
export const TreadmillDataCharacteristic = 0x2acd;
export const TrainingStatusCharacteristic = 0x2ad3;
export const SupportedSpeedRangeCharacteristic = 0x2ad4;
export const SupportedInclinationRangeCharacteristic = 0x2ad5;
export const SupportedResistanceLevelRangeCharacteristic = 0x2ad6;
export const SupportedPowerRangeCharacteristic = 0x2ad8;
export const FitnessMachineControlPointCharacteristic = 0x2ad9;
export const FitnessMachineStatusCharacteristic = 0x2ada;

// FITSHOW proprietary service observed on FS-BT-T4
export const FitshowVendorService = 0xfff0;
export const FitshowNotifyCharacteristic = 0xfff1;
export const FitshowWriteCharacteristic = 0xfff2;

export const ControlPointOpCode = {
  REQUEST_CONTROL: 0x00,
  RESET: 0x01,
  SET_TARGET_SPEED: 0x02,
  SET_TARGET_INCLINATION: 0x03,
  START_OR_RESUME: 0x07,
  STOP_OR_PAUSE: 0x08,
  SET_TARGETED_EXPENDED_ENERGY: 0x09,
  SET_TARGETED_DISTANCE: 0x0c,
  SET_TARGETED_TRAINING_TIME: 0x0d,
  RESPONSE_CODE: 0x80,
} as const;

export const ControlPointResult = {
  SUCCESS: 0x01,
  OP_CODE_NOT_SUPPORTED: 0x02,
  INVALID_PARAMETER: 0x03,
  OPERATION_FAILED: 0x04,
  CONTROL_NOT_PERMITTED: 0x05,
} as const;

export type ControlPointResultCode =
  (typeof ControlPointResult)[keyof typeof ControlPointResult];

export type ControlPointResponse = {
  opCode: number;
  requestOpCode: number;
  result: number;
  resultName: string;
};

export type SpeedRange = {
  minKmph: number;
  maxKmph: number;
  incrementKmph: number;
  rawMinKmph?: number;
  rawMaxKmph?: number;
  rawIncrementKmph?: number;
  suspectedMphEncoded?: boolean;
};

export const DEFAULT_SPEED_RANGE: SpeedRange = {
  minKmph: 1.0,
  maxKmph: 6.0,
  incrementKmph: 0.1,
};

export type FitnessMachineFeatures = {
  machineFlagsRaw: number;
  targetFlagsRaw: number;
  machineFeatures: string[];
  targetFeatures: string[];
};

export type FitnessMachineStatusEvent = {
  opCode: number;
  name: string;
  parameterRaw?: number;
  targetSpeedKmph?: number;
  timestamp: number;
};

export type TreadmillNotificationData = {
  instantaneousSpeed: number; // km/h
  averageSpeed: number; // km/h
  totalDistance: number; // meters
  inclination: number; // percent (0.1% resolution)
  rampAngleSetting: number; // degrees (0.1 deg resolution)
  positiveElevationGain: number; // meters (0.1m resolution)
  negativeElevationGain: number; // meters (0.1m resolution)
  instantaneousPace: number; // s per 500m
  averagePace: number; // s per 500m
  totalEnergy: number; // kcal
  energyPerHour: number | null; // kcal/h, null if 0xFFFF sentinel
  energyPerMinute: number | null; // kcal/min, null if 0xFF sentinel
  heartRate: number; // bpm
  metabolicEquivalent: number; // 0.1 MET
  elapsedTime: number; // seconds
  remainingTime: number; // seconds
  forceOnBelt: number | null; // newtons
  powerOutput: number | null; // watts
};

export type TrainingStatusNotificationData = {
  status: number;
  statusString: string;
  stringFromStatus: string;
};

export const SUPPORTED_TRAINING_STATUSES = [
  "Idle",
  "Pre-Workout",
  "Post-Workout",
  "Manual Mode (Quick Start)",
] as const;

export type SupportedTrainingStatus = (typeof SUPPORTED_TRAINING_STATUSES)[number];

export function isSupportedTrainingStatus(
  s: string
): s is SupportedTrainingStatus {
  return (SUPPORTED_TRAINING_STATUSES as readonly string[]).includes(s);
}

export function normalizeTrainingStatus(
  rawStatus: number,
  stringFromStatus: string
): SupportedTrainingStatus {
  if (isSupportedTrainingStatus(stringFromStatus)) {
    return stringFromStatus;
  }
  // Status codes 0x02..0x0c are active workout states in FTMS 4.10.1.2
  if (rawStatus >= 0x02 && rawStatus <= 0x0c) {
    return "Manual Mode (Quick Start)";
  }
  return "Idle";
}

export function formatHex(bytes: ArrayLike<number>): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    parts.push("0x" + bytes[i].toString(16).padStart(2, "0"));
  }
  return parts.join(" ");
}

export function parseHexInput(input: string): Uint8Array<ArrayBuffer> {
  const tokens = input
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error("Enter at least one hex byte (e.g. 02 96 00)");
  }
  const buf = new ArrayBuffer(tokens.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < tokens.length; i++) {
    const clean = tokens[i].replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{1,2}$/.test(clean)) {
      throw new Error(`Invalid hex byte: "${tokens[i]}"`);
    }
    out[i] = parseInt(clean, 16);
  }
  return out;
}

function makePacket(bytes: number[]): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(bytes.length);
  const arr = new Uint8Array(buf);
  arr.set(bytes);
  return arr;
}

export function buildRequestControlCommand(): Uint8Array<ArrayBuffer> {
  return makePacket([ControlPointOpCode.REQUEST_CONTROL]);
}

export function buildResetCommand(): Uint8Array<ArrayBuffer> {
  return makePacket([ControlPointOpCode.RESET]);
}

export function buildStartCommand(): Uint8Array<ArrayBuffer> {
  return makePacket([ControlPointOpCode.START_OR_RESUME]);
}

export function buildStopCommand(): Uint8Array<ArrayBuffer> {
  return makePacket([ControlPointOpCode.STOP_OR_PAUSE, 0x01]);
}

export function buildPauseCommand(): Uint8Array<ArrayBuffer> {
  return makePacket([ControlPointOpCode.STOP_OR_PAUSE, 0x02]);
}

export function buildSetSpeedCommand(speedKmph: number): Uint8Array<ArrayBuffer> {
  // FTMS 4.16.2.3: UINT16 in km/h with 0.01 resolution
  const value = Math.max(0, Math.min(0xffff, Math.round(speedKmph * 100)));
  return makePacket([
    ControlPointOpCode.SET_TARGET_SPEED,
    value & 0xff,
    (value >> 8) & 0xff,
  ]);
}

export function buildSetTargetEnergyCommand(kcal: number): Uint8Array<ArrayBuffer> {
  const value = Math.max(0, Math.min(0xffff, Math.round(kcal)));
  return makePacket([
    ControlPointOpCode.SET_TARGETED_EXPENDED_ENERGY,
    value & 0xff,
    (value >> 8) & 0xff,
  ]);
}

export function buildSetTargetDistanceCommand(meters: number): Uint8Array<ArrayBuffer> {
  const value = Math.max(0, Math.min(0xffffff, Math.round(meters)));
  return makePacket([
    ControlPointOpCode.SET_TARGETED_DISTANCE,
    value & 0xff,
    (value >> 8) & 0xff,
    (value >> 16) & 0xff,
  ]);
}

export function buildSetTargetTimeCommand(seconds: number): Uint8Array<ArrayBuffer> {
  const value = Math.max(0, Math.min(0xffff, Math.round(seconds)));
  return makePacket([
    ControlPointOpCode.SET_TARGETED_TRAINING_TIME,
    value & 0xff,
    (value >> 8) & 0xff,
  ]);
}

export function controlPointResultName(code: number): string {
  switch (code) {
    case ControlPointResult.SUCCESS:
      return "SUCCESS";
    case ControlPointResult.OP_CODE_NOT_SUPPORTED:
      return "OP_CODE_NOT_SUPPORTED";
    case ControlPointResult.INVALID_PARAMETER:
      return "INVALID_PARAMETER";
    case ControlPointResult.OPERATION_FAILED:
      return "OPERATION_FAILED";
    case ControlPointResult.CONTROL_NOT_PERMITTED:
      return "CONTROL_NOT_PERMITTED";
    default:
      return `UNKNOWN (0x${code.toString(16)})`;
  }
}

export function parseControlPointResponse(data: DataView): ControlPointResponse {
  if (data.byteLength < 3) {
    throw new Error(`Control point response too short (${data.byteLength} bytes)`);
  }
  const opCode = data.getUint8(0);
  const requestOpCode = data.getUint8(1);
  const result = data.getUint8(2);
  return {
    opCode,
    requestOpCode,
    result,
    resultName: controlPointResultName(result),
  };
}

// FTMS 4.11: Supported Speed Range (0x2AD4) — 3 x uint16 LE, 0.01 km/h resolution
export function parseSupportedSpeedRange(data: DataView): SpeedRange {
  if (data.byteLength < 6) {
    throw new Error(`Supported speed range too short (${data.byteLength} bytes)`);
  }
  const rawMin = data.getUint16(0, true) / 100;
  const rawMax = data.getUint16(2, true) / 100;
  const rawInc = data.getUint16(4, true) / 100;

  // FITSHOW FS-BT-T4 quirk: 0x2AD4 reports mph digits (0.60..3.80, step 0.10) inside the km/h field,
  // and 0x2AD9 SET_TARGET_SPEED also expects mph digits while 0x2ACD streams true km/h.
  const suspectedMphEncoded = rawMin > 0 && rawMin <= 0.7 && rawMax > 1.5 && rawMax <= 4.0;
  const scale = suspectedMphEncoded ? 1.609344 : 1;

  const minKmph = rawMin > 0 ? rawMin * scale : DEFAULT_SPEED_RANGE.minKmph;
  const maxKmph = rawMax > rawMin ? rawMax * scale : DEFAULT_SPEED_RANGE.maxKmph;
  const incrementKmph = rawInc > 0 ? rawInc * scale : DEFAULT_SPEED_RANGE.incrementKmph;

  return {
    minKmph: Math.round(minKmph * 1000) / 1000,
    maxKmph: Math.round(maxKmph * 1000) / 1000,
    incrementKmph: Math.round(incrementKmph * 1000) / 1000,
    rawMinKmph: rawMin,
    rawMaxKmph: rawMax,
    rawIncrementKmph: rawInc,
    suspectedMphEncoded,
  };
}

const MACHINE_FEATURE_BITS: Array<[number, string]> = [
  [0, "Average Speed"],
  [1, "Cadence"],
  [2, "Total Distance"],
  [3, "Inclination"],
  [4, "Elevation Gain"],
  [5, "Pace"],
  [6, "Step Count"],
  [7, "Resistance Level"],
  [8, "Stride Count"],
  [9, "Expended Energy"],
  [10, "Heart Rate"],
  [11, "Metabolic Equivalent"],
  [12, "Elapsed Time"],
  [13, "Remaining Time"],
  [14, "Power Measurement"],
  [15, "Force on Belt / Power Output"],
  [16, "User Data Retention"],
];

const TARGET_FEATURE_BITS: Array<[number, string]> = [
  [0, "Speed Target"],
  [1, "Inclination Target"],
  [2, "Resistance Target"],
  [3, "Power Target"],
  [4, "Heart Rate Target"],
  [5, "Expended Energy Target"],
  [6, "Step Number Target"],
  [7, "Stride Number Target"],
  [8, "Distance Target"],
  [9, "Training Time Target"],
  [10, "Time in Two HR Zones"],
  [11, "Time in Three HR Zones"],
  [12, "Time in Five HR Zones"],
  [13, "Indoor Bike Simulation"],
  [14, "Wheel Circumference"],
  [15, "Spin Down Control"],
  [16, "Targeted Cadence"],
];

// FTMS 4.3: Fitness Machine Feature (0x2ACC) — 2 x uint32 LE
export function parseFitnessMachineFeature(data: DataView): FitnessMachineFeatures {
  if (data.byteLength < 8) {
    throw new Error(`Fitness machine feature too short (${data.byteLength} bytes)`);
  }
  const machineFlagsRaw = data.getUint32(0, true);
  const targetFlagsRaw = data.getUint32(4, true);

  const machineFeatures = MACHINE_FEATURE_BITS.filter(
    ([bit]) => (machineFlagsRaw & (1 << bit)) !== 0
  ).map(([, name]) => name);

  const targetFeatures = TARGET_FEATURE_BITS.filter(
    ([bit]) => (targetFlagsRaw & (1 << bit)) !== 0
  ).map(([, name]) => name);

  return {
    machineFlagsRaw,
    targetFlagsRaw,
    machineFeatures,
    targetFeatures,
  };
}

// FTMS 4.17: Fitness Machine Status (0x2ADA)
export function parseFitnessMachineStatus(
  data: DataView,
  timestamp: number = Date.now()
): FitnessMachineStatusEvent {
  if (data.byteLength < 1) {
    throw new Error("Fitness machine status packet is empty");
  }
  const opCode = data.getUint8(0);
  switch (opCode) {
    case 0x01:
      return { opCode, name: "Reset", timestamp };
    case 0x02: {
      const param = data.byteLength >= 2 ? data.getUint8(1) : undefined;
      const reason =
        param === 0x01 ? "Stop" : param === 0x02 ? "Pause" : "Unknown";
      return {
        opCode,
        name: `Stopped or Paused by User (${reason})`,
        parameterRaw: param,
        timestamp,
      };
    }
    case 0x03:
      return { opCode, name: "Stopped by Safety Key", timestamp };
    case 0x04:
      return { opCode, name: "Started or Resumed by User", timestamp };
    case 0x05: {
      const raw = data.byteLength >= 3 ? data.getUint16(1, true) : undefined;
      const targetSpeedKmph = raw !== undefined ? raw / 100 : undefined;
      return {
        opCode,
        name:
          targetSpeedKmph !== undefined
            ? `Target Speed Changed (${targetSpeedKmph.toFixed(2)} km/h)`
            : "Target Speed Changed",
        parameterRaw: raw,
        targetSpeedKmph,
        timestamp,
      };
    }
    case 0x06: {
      const raw = data.byteLength >= 3 ? data.getInt16(1, true) : undefined;
      return {
        opCode,
        name:
          raw !== undefined
            ? `Target Incline Changed (${(raw / 10).toFixed(1)}%)`
            : "Target Incline Changed",
        parameterRaw: raw,
        timestamp,
      };
    }
    case 0x07:
      return { opCode, name: "Target Resistance Level Changed", timestamp };
    case 0x08:
      return { opCode, name: "Target Power Changed", timestamp };
    case 0x09:
      return { opCode, name: "Target Heart Rate Changed", timestamp };
    case 0x0a:
      return { opCode, name: "Targeted Expended Energy Changed", timestamp };
    case 0x0d:
      return { opCode, name: "Targeted Distance Changed", timestamp };
    case 0x0e:
      return { opCode, name: "Targeted Training Time Changed", timestamp };
    case 0xff:
      return { opCode, name: "Control Permission Lost", timestamp };
    default:
      return {
        opCode,
        name: `Status 0x${opCode.toString(16).padStart(2, "0")}`,
        timestamp,
      };
  }
}

// FTMS 4.4: Treadmill Data (0x2ACD)
export function parseTreadmillNotification(
  v: DataView
): TreadmillNotificationData {
  let pos = 0;
  const flags = v.getUint16(pos, true);
  pos += 2;

  const hasInstantaneousSpeed = (flags & (1 << 0)) === 0; // Bit 0 = More Data (0 means Inst Speed present)
  const hasAverageSpeed = (flags & (1 << 1)) !== 0;
  const hasTotalDistance = (flags & (1 << 2)) !== 0;
  const hasInclinationAndRamp = (flags & (1 << 3)) !== 0;
  const hasElevationGain = (flags & (1 << 4)) !== 0;
  const hasInstantaneousPace = (flags & (1 << 5)) !== 0;
  const hasAveragePace = (flags & (1 << 6)) !== 0;
  const hasExpendedEnergy = (flags & (1 << 7)) !== 0;
  const hasHeartRate = (flags & (1 << 8)) !== 0;
  const hasMetabolicEquivalent = (flags & (1 << 9)) !== 0;
  const hasElapsedTime = (flags & (1 << 10)) !== 0;
  const hasRemainingTime = (flags & (1 << 11)) !== 0;
  const hasForceAndPower = (flags & (1 << 12)) !== 0;

  let instantaneousSpeed = 0;
  if (hasInstantaneousSpeed && pos + 2 <= v.byteLength) {
    instantaneousSpeed = v.getUint16(pos, true) / 100;
    pos += 2;
  }

  let averageSpeed = 0;
  if (hasAverageSpeed && pos + 2 <= v.byteLength) {
    averageSpeed = v.getUint16(pos, true) / 100;
    pos += 2;
  }

  let totalDistance = 0;
  if (hasTotalDistance && pos + 3 <= v.byteLength) {
    totalDistance = v.getUint16(pos, true) + (v.getUint8(pos + 2) << 16);
    pos += 3;
  }

  let inclination = 0;
  let rampAngleSetting = 0;
  if (hasInclinationAndRamp && pos + 4 <= v.byteLength) {
    const rawInc = v.getInt16(pos, true);
    pos += 2;
    const rawRamp = v.getInt16(pos, true);
    pos += 2;
    inclination = rawInc === 0x7fff ? 0 : rawInc / 10;
    rampAngleSetting = rawRamp === 0x7fff ? 0 : rawRamp / 10;
  }

  let positiveElevationGain = 0;
  let negativeElevationGain = 0;
  if (hasElevationGain && pos + 4 <= v.byteLength) {
    positiveElevationGain = v.getUint16(pos, true) / 10;
    pos += 2;
    negativeElevationGain = v.getUint16(pos, true) / 10;
    pos += 2;
  }

  let instantaneousPace = 0;
  if (hasInstantaneousPace && pos + 2 <= v.byteLength) {
    instantaneousPace = v.getUint16(pos, true);
    pos += 2;
  }

  let averagePace = 0;
  if (hasAveragePace && pos + 2 <= v.byteLength) {
    averagePace = v.getUint16(pos, true);
    pos += 2;
  }

  let totalEnergy = 0;
  let energyPerHour: number | null = null;
  let energyPerMinute: number | null = null;
  if (hasExpendedEnergy && pos + 5 <= v.byteLength) {
    const rawTotal = v.getUint16(pos, true);
    pos += 2;
    const rawPerHour = v.getUint16(pos, true);
    pos += 2;
    const rawPerMin = v.getUint8(pos);
    pos += 1;
    totalEnergy = rawTotal === 0xffff ? 0 : rawTotal;
    energyPerHour = rawPerHour === 0xffff ? null : rawPerHour;
    energyPerMinute = rawPerMin === 0xff ? null : rawPerMin;
  }

  let heartRate = 0;
  if (hasHeartRate && pos + 1 <= v.byteLength) {
    heartRate = v.getUint8(pos);
    pos += 1;
  }

  let metabolicEquivalent = 0;
  if (hasMetabolicEquivalent && pos + 1 <= v.byteLength) {
    metabolicEquivalent = v.getUint8(pos) / 10;
    pos += 1;
  }

  let elapsedTime = 0;
  if (hasElapsedTime && pos + 2 <= v.byteLength) {
    elapsedTime = v.getUint16(pos, true);
    pos += 2;
  }

  let remainingTime = 0;
  if (hasRemainingTime && pos + 2 <= v.byteLength) {
    remainingTime = v.getUint16(pos, true);
    pos += 2;
  }

  let forceOnBelt: number | null = null;
  let powerOutput: number | null = null;
  if (hasForceAndPower && pos + 4 <= v.byteLength) {
    const rawForce = v.getInt16(pos, true);
    pos += 2;
    const rawPower = v.getInt16(pos, true);
    pos += 2;
    forceOnBelt = rawForce === 0x7fff ? null : rawForce;
    powerOutput = rawPower === 0x7fff ? null : rawPower;
  }

  return {
    instantaneousSpeed,
    averageSpeed,
    totalDistance,
    inclination,
    rampAngleSetting,
    positiveElevationGain,
    negativeElevationGain,
    instantaneousPace,
    averagePace,
    totalEnergy,
    energyPerHour,
    energyPerMinute,
    heartRate,
    metabolicEquivalent,
    elapsedTime,
    remainingTime,
    forceOnBelt,
    powerOutput,
  };
}

// Helper for simulator & tests: encode a standard Treadmill Data packet (0x2ACD)
export function buildTreadmillDataPacket(fields: {
  instantaneousSpeedKmph: number;
  totalDistanceMeters: number;
  totalEnergyKcal: number;
  elapsedTimeSeconds: number;
}): DataView {
  // Flags: bit 0 = 0 (inst speed present), bit 2 = Total Distance, bit 7 = Expended Energy, bit 10 = Elapsed Time
  const flags = (1 << 2) | (1 << 7) | (1 << 10);
  const buf = new ArrayBuffer(2 + 2 + 3 + 5 + 2);
  const view = new DataView(buf);
  let pos = 0;
  view.setUint16(pos, flags, true);
  pos += 2;
  view.setUint16(pos, Math.round(fields.instantaneousSpeedKmph * 100), true);
  pos += 2;
  const dist = Math.max(0, Math.min(0xffffff, Math.round(fields.totalDistanceMeters)));
  view.setUint16(pos, dist & 0xffff, true);
  view.setUint8(pos + 2, (dist >> 16) & 0xff);
  pos += 3;
  view.setUint16(pos, Math.max(0, Math.min(0xfffe, Math.round(fields.totalEnergyKcal))), true);
  pos += 2;
  view.setUint16(pos, 0xffff, true); // Energy/hr not available (matches FITSHOW)
  pos += 2;
  view.setUint8(pos, 0xff); // Energy/min not available
  pos += 1;
  view.setUint16(pos, Math.max(0, Math.min(0xffff, Math.round(fields.elapsedTimeSeconds))), true);
  return view;
}

// FTMS 4.10.1.2: Training Status state codes
export function trainingStatusFieldState(v: number): string {
  switch (v) {
    case 0x00:
      return "Other";
    case 0x01:
      return "Idle";
    case 0x02:
      return "Warming Up";
    case 0x03:
      return "Low Intensity Interval";
    case 0x04:
      return "High Intensity Interval";
    case 0x05:
      return "Recovery Interval";
    case 0x06:
      return "Isometric";
    case 0x07:
      return "Heart Rate Control";
    case 0x08:
      return "Fitness Test";
    case 0x09:
      return "Speed Outside of Control Region - Low";
    case 0x0a:
      return "Speed Outside of Control Region - High";
    case 0x0b:
      return "Cool Down";
    case 0x0c:
      return "Watt Control";
    case 0x0d:
      return "Manual Mode (Quick Start)";
    case 0x0e:
      return "Pre-Workout";
    case 0x0f:
      return "Post-Workout";
    default:
      return "Reserved for Future Use";
  }
}

export function parseTrainingStatusNotification(
  v: DataView
): TrainingStatusNotificationData {
  if (v.byteLength < 2) {
    throw new Error(`Training status notification too short (${v.byteLength} bytes)`);
  }
  const flags = v.getUint8(0);
  // FTMS 4.10.1.1: Bit 0 = 1 means Training Status String Present
  const hasStatusString = (flags & (1 << 0)) !== 0;
  const status = v.getUint8(1);
  const stringFromStatus = trainingStatusFieldState(status);
  let statusString = "";
  if (hasStatusString && v.byteLength > 2) {
    const decoder = new TextDecoder();
    statusString = decoder.decode(new DataView(v.buffer, v.byteOffset + 2, v.byteLength - 2));
  }
  return {
    status,
    statusString,
    stringFromStatus,
  };
}

export function buildTrainingStatusPacket(statusCode: number): DataView {
  const buf = new ArrayBuffer(2);
  const view = new DataView(buf);
  view.setUint8(0, 0x00);
  view.setUint8(1, statusCode);
  return view;
}

export type FitshowVendorFrame =
  | { kind: "idle" }
  | { kind: "countdown"; remaining: number }
  | {
      kind: "running" | "stopping";
      speedTenthsMph: number;
      elapsedSeconds: number;
      steps: number;
    }
  | { kind: "speedAck"; speedTenthsMph: number }
  | { kind: "unknown"; command: number };

/**
 * Parses FITSHOW FS-BT-T4 proprietary frames from characteristic 0xFFF1.
 * Frame format: 0x02 <cmd> <payload...> <xor(cmd..payload)> 0x03
 */
export function parseFitshowVendorFrame(
  bytes: Uint8Array
): FitshowVendorFrame | null {
  if (bytes.length < 5 || bytes[0] !== 0x02 || bytes[bytes.length - 1] !== 0x03) {
    return null;
  }
  let xor = 0;
  for (let i = 1; i < bytes.length - 2; i++) {
    xor ^= bytes[i];
  }
  if (xor !== bytes[bytes.length - 2]) {
    return null;
  }

  const cmd = bytes[1];
  if (cmd === 0x51) {
    const state = bytes[2];
    if (state === 0x00) {
      return { kind: "idle" };
    }
    if (state === 0x02 && bytes.length >= 6) {
      return { kind: "countdown", remaining: bytes[3] };
    }
    if ((state === 0x03 || state === 0x04) && bytes.length >= 17) {
      const speedTenthsMph = bytes[3];
      const elapsedSeconds = bytes[5] | (bytes[6] << 8);
      const steps = bytes[11] | (bytes[12] << 8);
      return {
        kind: state === 0x03 ? "running" : "stopping",
        speedTenthsMph,
        elapsedSeconds,
        steps,
      };
    }
  }

  if (cmd === 0x53 && bytes[2] === 0x02 && bytes.length >= 7) {
    return { kind: "speedAck", speedTenthsMph: bytes[3] };
  }

  return { kind: "unknown", command: cmd };
}

