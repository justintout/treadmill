import {
  BluetoothRemoteGATTNotificationEvent,
  DeviceProfile,
  TrainingStatusNotificationData,
  TreadmillNotificationData,
  connect,
  disconnect,
  discover,
  parseTrainingStatusNotification,
  parseTreadmillNotification,
  buildRequestControlCommand,
  buildStartCommand,
  buildStopCommand,
  buildSetSpeedCommand,
  parseControlPointResponse,
  ControlPointOpCode,
  ControlPointResult,
} from "./bluetooth";
import { TreadmillDatabase } from "./storage";

export type Session = {
  id?: number; // autoincremented by Dexie
  started: number;
  ended: number;
  duration: number;
  distance: number;
  averageSpeed: number;
  energyExpended: number;
};

export type SessionEndedEvent = {
  detail: Session;
};

export type TreadmillData = {
  timestamp: number;
  speed: number;
  distance: number;
  elapsedTime: number;
  formattedTime: string;
  kcal: number;
};

export type TreadmillConnectedEvent = {
  detail: {
    treadmill: Treadmill;
  };
};

export type TreadmillDataEvent = {
  detail: TreadmillData;
};

export type TrainingStatus = {
  timestamp: number;
  status: number;
  stringFromStatus: SupportedTrainingStatus;
};

export type TrainingStatusEvent = {
  detail: TrainingStatus;
};

const supportedTrainingStatuses = [
  "Idle",
  "Pre-Workout",
  "Post-Workout",
  "Manual Mode (Quick Start)",
] as const;
type SupportedTrainingStatus = (typeof supportedTrainingStatuses)[number];
const isSupportedTrainingStatus = (s: any): s is SupportedTrainingStatus =>
  supportedTrainingStatuses.includes(s);

export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";

export type ConnectionStateEvent = {
  detail: { state: ConnectionState; attempt?: number };
};

export class Treadmill {
  // todo: there's a better way to do this
  static supportedTrainingStatuses: Array<SupportedTrainingStatus> = [
    "Idle",
    "Pre-Workout",
    "Post-Workout",
    "Manual Mode (Quick Start)",
  ];

  device: BluetoothDevice;
  gatt?: BluetoothRemoteGATTServer;
  profile?: DeviceProfile;

  sessionStarted?: number;
  lastData?: TreadmillData;

  // Target speed for pre-start adjustment and control
  private _targetSpeed: number = 0.6;
  private _speedVerified: boolean = false;

  get targetSpeed(): number {
    return this._targetSpeed;
  }
  set targetSpeed(speed: number) {
    this._targetSpeed = Math.max(0.6, Math.min(speed, 12)); // Clamp 0.6-12 mph
    document.dispatchEvent(new CustomEvent("targetspeedchanged", { detail: this._targetSpeed }));
  }

  get speedVerified(): boolean {
    return this._speedVerified;
  }

  // Reconnection state
  private _connectionState: ConnectionState = "disconnected";
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectTimeout?: ReturnType<typeof setTimeout>;
  private wasConnected = false;

  private _status: SupportedTrainingStatus = "Idle";
  get status(): SupportedTrainingStatus {
    return this._status;
  }
  set status(data: TrainingStatus) {
    this._status = data.stringFromStatus;
    document.dispatchEvent(
      new CustomEvent("trainingstatuschanged", { detail: data })
    );
  }

  get name() {
    return this.device?.name || "Unknown";
  }

  get connectionState(): ConnectionState {
    return this._connectionState;
  }

  private setConnectionState(state: ConnectionState, attempt?: number) {
    this._connectionState = state;
    document.dispatchEvent(
      new CustomEvent("connectionstatechanged", { detail: { state, attempt } })
    );
  }

  constructor(d: BluetoothDevice) {
    this.device = d;
  }

  async connect() {
    this.setConnectionState("connecting");
    this.device.addEventListener("gattserverdisconnected", () => {
      this.onDisconnected();
    });
    try {
      this.gatt = await connect(this.device);
    } catch (e) {
      this.setConnectionState("disconnected");
      throw new Error("failed to connect to gatt");
    }
    try {
      this.profile = await discover(this.gatt);
    } catch (e) {
      this.setConnectionState("disconnected");
      throw new Error("failed to discover profile");
    }

    this.profile.fitnessMachine.treadmillData.addEventListener(
      "characteristicvaluechanged",
      (e) => this.onTreadmillDataNotification(e)
    );
    this.profile.fitnessMachine.treadmillData.startNotifications();

    try {
      this.status = await this.readTrainingStatus();
      // if the status is not idle, we connected mid-session
      // we need to set the session start time by catching the next
      // treadmill data and using it to derive start time
      if (this.status !== "Idle")
        this.profile.fitnessMachine.treadmillData.addEventListener(
          "characteristicvaluechanged",
          (_e) => {
            const e = _e as unknown as BluetoothRemoteGATTNotificationEvent;
            const data = toTreadmillData(
              parseTreadmillNotification(e.target.value)
            );
            this.sessionStarted = Date.now() - data.elapsedTime * 1000;
          },
          // @ts-expect-error
          { once: true }
        );
    } catch (e) {
      console.error("could not initialize treadmill status: ", e);
    }

    this.profile.fitnessMachine.trainingStatus.addEventListener(
      "characteristicvaluechanged",
      (e) => this.onTrainingStatusNotification(e)
    );
    this.profile.fitnessMachine.trainingStatus.startNotifications();

    this.setConnectionState("connected");
    this.wasConnected = true;
    this.reconnectAttempts = 0;
  }

  disconnect() {
    // Clear any pending reconnect
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = undefined;
    }
    this.wasConnected = false;
    this._speedVerified = false;
    this._targetSpeed = 0.6;
    this.profile?.fitnessMachine.treadmillData.stopNotifications();
    this.profile?.fitnessMachine.trainingStatus.stopNotifications();
    disconnect(this.device);
    this.setConnectionState("disconnected");
    document.dispatchEvent(new CustomEvent("treadmilldisconnected"));
  }

  private onDisconnected() {
    // If this was an unexpected disconnect and we were connected, try to reconnect
    if (this.wasConnected && this.reconnectAttempts < this.maxReconnectAttempts) {
      this.attemptReconnect();
    } else {
      this.setConnectionState("disconnected");
      document.dispatchEvent(new CustomEvent("treadmilldisconnected"));
    }
  }

  private attemptReconnect() {
    this.reconnectAttempts++;
    this.setConnectionState("reconnecting", this.reconnectAttempts);

    // Exponential backoff: 1s, 2s, 4s, 8s, 16s
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 16000);

    this.reconnectTimeout = setTimeout(async () => {
      try {
        if (this.device.gatt) {
          this.gatt = await this.device.gatt.connect();
          this.profile = await discover(this.gatt);

          // Re-setup notifications
          this.profile.fitnessMachine.treadmillData.addEventListener(
            "characteristicvaluechanged",
            (e) => this.onTreadmillDataNotification(e)
          );
          this.profile.fitnessMachine.treadmillData.startNotifications();

          this.profile.fitnessMachine.trainingStatus.addEventListener(
            "characteristicvaluechanged",
            (e) => this.onTrainingStatusNotification(e)
          );
          this.profile.fitnessMachine.trainingStatus.startNotifications();

          this.setConnectionState("connected");
          this.reconnectAttempts = 0;
          document.dispatchEvent(new CustomEvent("treadmillreconnected"));
        }
      } catch (e) {
        console.error("Reconnection attempt failed:", e);
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
          this.attemptReconnect();
        } else {
          this.setConnectionState("disconnected");
          document.dispatchEvent(new CustomEvent("treadmilldisconnected"));
        }
      }
    }, delay);
  }

  cancelReconnect() {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = undefined;
    }
    this.wasConnected = false;
    this.reconnectAttempts = 0;
    this.setConnectionState("disconnected");
  }

  get hasControlPoint(): boolean {
    return !!this.profile?.fitnessMachine.controlPoint;
  }

  private async writeControlPoint(command: Uint8Array): Promise<boolean> {
    const controlPoint = this.profile?.fitnessMachine.controlPoint;
    if (!controlPoint) {
      console.warn("[CP] Control Point not available");
      return false;
    }
    console.log("[CP] Writing command:", Array.from(command).map(b => '0x' + b.toString(16).padStart(2, '0')).join(' '));
    console.log("[CP] Control Point properties:", {
      write: controlPoint.properties.write,
      writeWithoutResponse: controlPoint.properties.writeWithoutResponse,
      indicate: controlPoint.properties.indicate,
      notify: controlPoint.properties.notify,
    });
    try {
      // FTMS Control Point typically requires write-with-response
      if (controlPoint.properties.write) {
        console.log("[CP] Using writeValueWithResponse");
        await controlPoint.writeValueWithResponse(command);
      } else if (controlPoint.properties.writeWithoutResponse) {
        console.log("[CP] Using writeValueWithoutResponse");
        await controlPoint.writeValueWithoutResponse(command);
      } else {
        console.log("[CP] Using writeValue (fallback)");
        await controlPoint.writeValue(command);
      }
      console.log("[CP] Write successful");
      return true;
    } catch (e) {
      console.error("[CP] Failed to write control point:", e);
      return false;
    }
  }

  async requestControl(): Promise<boolean> {
    console.log("[CP] Requesting control...");
    const result = await this.writeControlPoint(buildRequestControlCommand());
    console.log("[CP] Request control result:", result);
    return result;
  }

  async start(): Promise<boolean> {
    console.log("[CP] Starting workout...");

    // Reset speed verification - must verify at 0.6 before allowing adjustments
    this._speedVerified = false;
    this._targetSpeed = 0.6;
    document.dispatchEvent(new CustomEvent("targetspeedchanged", { detail: this._targetSpeed }));
    document.dispatchEvent(new CustomEvent("speedverificationchanged", { detail: false }));

    // Subscribe to control point indications to see responses
    const controlPoint = this.profile?.fitnessMachine.controlPoint;
    if (controlPoint && controlPoint.properties.indicate) {
      try {
        console.log("[CP] Subscribing to Control Point indications...");
        controlPoint.addEventListener("characteristicvaluechanged", (e) => {
          const event = e as unknown as BluetoothRemoteGATTNotificationEvent;
          const response = parseControlPointResponse(event.target.value);
          console.log("[CP] Response received:", {
            opCode: '0x' + response.opCode.toString(16),
            requestOpCode: '0x' + response.requestOpCode.toString(16),
            result: '0x' + response.result.toString(16),
            resultMeaning: response.result === 1 ? 'SUCCESS' :
                          response.result === 2 ? 'OP_CODE_NOT_SUPPORTED' :
                          response.result === 3 ? 'INVALID_PARAMETER' :
                          response.result === 4 ? 'OPERATION_FAILED' :
                          response.result === 5 ? 'CONTROL_NOT_PERMITTED' : 'UNKNOWN'
          });
        });
        await controlPoint.startNotifications();
        console.log("[CP] Subscribed to indications");
      } catch (e) {
        console.warn("[CP] Could not subscribe to indications:", e);
      }
    }

    // Request control
    const hasControl = await this.requestControl();
    console.log("[CP] Has control:", hasControl);
    if (!hasControl) return false;

    // Always start at 0.6 mph
    console.log("[CP] Setting initial speed to 0.6 mph...");
    await this.setSpeed(0.6);

    // Small delay to let the treadmill process
    await new Promise(resolve => setTimeout(resolve, 500));

    // Now send start command
    const result = await this.writeControlPoint(buildStartCommand());
    console.log("[CP] Start result:", result);
    return result;
  }

  async stop(): Promise<boolean> {
    console.log("[CP] Stopping workout...");
    // Reset verification - need to re-verify on next start
    this._speedVerified = false;
    document.dispatchEvent(new CustomEvent("speedverificationchanged", { detail: false }));
    return this.writeControlPoint(buildStopCommand());
  }

  // Speed limits in mph (user's treadmill: 0.6-4 mph)
  private readonly MIN_SPEED_MPH = 0.6;
  private readonly MAX_SPEED_MPH = 4.0;
  private readonly SPEED_INCREMENT_MPH = 0.1;

  // Track if a speed command is in flight
  private _speedCommandPending = false;
  get speedCommandPending(): boolean {
    return this._speedCommandPending;
  }

  async setSpeed(speedMph: number): Promise<boolean> {
    // Clamp to valid mph range
    const clampedMph = Math.max(this.MIN_SPEED_MPH, Math.min(this.MAX_SPEED_MPH, speedMph));
    // Round to 0.1 mph
    const roundedMph = Math.round(clampedMph * 10) / 10;

    // Convert mph to km/h for FTMS command
    const speedKmph = roundedMph * 1.60934;

    console.log("[TM] setSpeed:", {
      requestedMph: speedMph.toFixed(2),
      clampedMph: roundedMph.toFixed(1),
      speedKmph: speedKmph.toFixed(2),
    });

    const command = buildSetSpeedCommand(speedKmph);

    this._speedCommandPending = true;
    document.dispatchEvent(new CustomEvent("speedcommandpending", { detail: true }));

    const result = await this.writeControlPoint(command);

    this._speedCommandPending = false;
    document.dispatchEvent(new CustomEvent("speedcommandpending", { detail: false }));

    return result;
  }

  async increaseSpeed(increment: number = 0.1): Promise<boolean> {
    // Only allow speed changes after verification
    if (!this._speedVerified) {
      console.log("[TM] Speed not verified yet - ignoring increase");
      return false;
    }

    // Block if another command is pending
    if (this._speedCommandPending) {
      console.log("[TM] Speed command pending - ignoring increase");
      return false;
    }

    // Use CURRENT actual speed from treadmill, not target
    const currentMph = this.lastData?.speed ?? this.MIN_SPEED_MPH;
    const newMph = Math.min(this.MAX_SPEED_MPH, currentMph + increment);

    console.log("[TM] Increasing speed:", {
      currentMph: currentMph.toFixed(1),
      increment: increment.toFixed(1),
      newMph: newMph.toFixed(1),
    });

    return this.setSpeed(newMph);
  }

  async decreaseSpeed(decrement: number = 0.1): Promise<boolean> {
    // Only allow speed changes after verification
    if (!this._speedVerified) {
      console.log("[TM] Speed not verified yet - ignoring decrease");
      return false;
    }

    // Block if another command is pending
    if (this._speedCommandPending) {
      console.log("[TM] Speed command pending - ignoring decrease");
      return false;
    }

    // Use CURRENT actual speed from treadmill, not target
    const currentMph = this.lastData?.speed ?? this.MIN_SPEED_MPH;
    const newMph = Math.max(this.MIN_SPEED_MPH, currentMph - decrement);

    console.log("[TM] Decreasing speed:", {
      currentMph: currentMph.toFixed(1),
      decrement: decrement.toFixed(1),
      newMph: newMph.toFixed(1),
    });

    return this.setSpeed(newMph);
  }

  // Set target speed directly (for slider control)
  async setTargetSpeed(speedMph: number): Promise<boolean> {
    if (this._speedCommandPending) {
      console.log("[TM] Speed command pending - ignoring setTargetSpeed");
      return false;
    }

    const clampedMph = Math.max(this.MIN_SPEED_MPH, Math.min(this.MAX_SPEED_MPH, speedMph));
    console.log("[TM] Setting target speed directly:", {
      requestedMph: speedMph.toFixed(1),
      clampedMph: clampedMph.toFixed(1),
    });

    // Update target speed display
    this.targetSpeed = clampedMph;
    return this.setSpeed(clampedMph);
  }

  async readTrainingStatus() {
    const v = await this.profile?.fitnessMachine.trainingStatus.readValue();
    if (!v) {
      throw new Error("no training status value read");
    }
    return toTrainingStatus(parseTrainingStatusNotification(v));
  }

  private _logCounter = 0;

  onTreadmillDataNotification(_e: Event) {
    const e = _e as unknown as BluetoothRemoteGATTNotificationEvent;
    const data = toTreadmillData(parseTreadmillNotification(e.target.value));

    // Log occasionally
    this._logCounter++;
    if (this._logCounter % 5 === 0) {
      console.log("[TM] Data:", {
        speedMph: data.speed.toFixed(1),
        status: this.status,
        verified: this._speedVerified,
      });
    }

    // Filter out idle data only if both status is Idle AND speed is 0
    // This ensures we show data when treadmill is running even if status tracking fails
    if (this.status === "Idle" && data.speed === 0) {
      return;
    }

    if (this.status === "Manual Mode (Quick Start)" || data.speed > 0) {
      this.lastData = data;

      // Verify speed once we see treadmill running at approximately our target (0.6 mph)
      // Allow some tolerance since treadmill may report slightly different values
      if (!this._speedVerified && data.speed > 0 && data.speed <= 1.0) {
        console.log("[TM] Speed verified at", data.speed, "mph - enabling speed controls");
        this._speedVerified = true;
        document.dispatchEvent(new CustomEvent("speedverificationchanged", { detail: true }));
      }
    }
    document.dispatchEvent(new CustomEvent("treadmilldata", { detail: data }));
  }

  async onTrainingStatusNotification(_e: Event) {
    const e = _e as unknown as BluetoothRemoteGATTNotificationEvent;
    try {
      const parsed = parseTrainingStatusNotification(e.target.value);
      console.log("[TM] Training status notification:", parsed.stringFromStatus, "raw:", parsed.status);

      const data = toTrainingStatus(parsed);
      this.status = data;
      if (data.stringFromStatus === "Pre-Workout") {
        this.sessionStarted = data.timestamp;
      }
      if (data.stringFromStatus === "Post-Workout") {
        // if we don't have a last notification, we're kinda screwed.
        // TODO: handle this
        if (!this.lastData) {
          console.error("no previous notification available to finish session");
          return;
        }
        // session is ended. box up a new session and send it off
        // if we haven't found a start time at this point, derive it from the
        // last notification
        // TODO: listen for the 'Idle' status event once to get the last notification of the session
        if (!this.sessionStarted) {
          this.sessionStarted = Date.now() - this.lastData?.elapsedTime * 1000;
        }
        const session: Session = {
          started: this.sessionStarted,
          ended: data.timestamp,
          distance: this.lastData.distance,
          duration: this.lastData.elapsedTime,
          energyExpended: this.lastData.kcal, // TODO: don't trust treadmill calculated kcal, use our calc
          averageSpeed: await averageSpeed(
            this.sessionStarted,
            this.lastData.timestamp
          ),
        };
        document.dispatchEvent(
          new CustomEvent("sessionended", { detail: session })
        );
      }
    } catch (e) {
      console.error(e);
      return;
    }
  }
}

function kmphToMph(kmph: number) {
  const mph = kmph * 0.6213712;
  const rounded = Math.round(mph * 10) / 10;
  // Log only when there's meaningful speed to track conversion accuracy
  if (kmph > 0 && Math.random() < 0.1) {
    console.log("[TM] Speed conversion:", { rawKmph: kmph.toFixed(2), exactMph: mph.toFixed(3), roundedMph: rounded });
  }
  return rounded;
}

function metersToMiles(meters: number) {
  return Math.round(meters * 0.000621371 * 100) / 100;
}

function formatTime(seconds: number) {
  return new Date(seconds * 1000).toISOString().substring(11, 19);
}

function toTreadmillData(d: TreadmillNotificationData): TreadmillData {
  return {
    timestamp: Date.now(),
    speed: kmphToMph(d.instantaneousSpeed),
    distance: metersToMiles(d.totalDistance),
    formattedTime: formatTime(d.elapsedTime),
    elapsedTime: d.elapsedTime,
    kcal: d.totalEnergy,
  };
}

function toTrainingStatus(d: TrainingStatusNotificationData): TrainingStatus {
  if (isSupportedTrainingStatus(d.stringFromStatus)) {
    return {
      timestamp: Date.now(),
      status: d.status,
      stringFromStatus: d.stringFromStatus,
    };
  }
  // Map unsupported statuses to closest supported status
  // Status codes 0x02-0x0c indicate the treadmill is active/running
  // Treat these as "Manual Mode (Quick Start)" so data gets processed
  console.warn(`[TM] Unsupported training status: ${d.stringFromStatus} (0x${d.status.toString(16)}), mapping to active state`);
  const mappedStatus: SupportedTrainingStatus =
    d.status >= 0x02 && d.status <= 0x0c ? "Manual Mode (Quick Start)" : "Idle";
  return {
    timestamp: Date.now(),
    status: d.status,
    stringFromStatus: mappedStatus,
  };
}

async function averageSpeed(start: number, end: number) {
  const db = new TreadmillDatabase();
  const points = await db.treadmillData
    .where("timestamp")
    .between(start, end)
    .toArray();
  console.log(points);
  return points.map((p) => p.speed).reduce((s, v) => s + v, 0) / points.length;
}
