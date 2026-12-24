// Dedicated Web Worker for non-blocking IndexedDB telemetry persistence.

import { TreadmillDatabase } from "./storage";
import type { Session, TrainingStatus, TreadmillData } from "./transport";

export type StorageWorkerMessage =
  | { kind: "treadmillData"; payload: TreadmillData }
  | { kind: "trainingStatus"; payload: TrainingStatus }
  | { kind: "session"; payload: Session };

const db = new TreadmillDatabase();

self.onmessage = async (event: MessageEvent<StorageWorkerMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object" || !("kind" in msg)) return;

  try {
    switch (msg.kind) {
      case "treadmillData":
        await db.treadmillData.put(msg.payload);
        break;
      case "trainingStatus":
        await db.trainingStatus.put(msg.payload);
        break;
      case "session":
        await db.session.put(msg.payload);
        break;
    }
  } catch (err) {
    console.error("[storage-worker] write failed:", err);
  }
};
