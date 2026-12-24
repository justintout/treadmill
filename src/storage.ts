// IndexedDB storage backed by Dexie 4.
// All metrics are stored in metric units (km, km/h, kg, seconds, kcal).

import Dexie, { type Table } from "dexie";
import type { Session, TrainingStatus, TreadmillData } from "./transport";
import type { UnitSystem } from "./units";

export type ViewMode = "base" | "app";
export type ThemePreference = "system" | "light" | "dark";

export type Settings = {
  id: number; // singleton = 1
  unitSystem: UnitSystem;
  weightKg: number;
  goalDistanceKm: number | null;
  goalDurationMinutes: number | null;
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  viewMode: ViewMode;
  theme: ThemePreference;
};

export const DEFAULT_SETTINGS: Settings = {
  id: 1,
  unitSystem: "imperial",
  weightKg: 0,
  goalDistanceKm: null,
  goalDurationMinutes: null,
  soundEnabled: true,
  hapticsEnabled: true,
  viewMode: "base",
  theme: "system",
};

type LegacySettings = {
  id: number;
  weightLbs?: number;
  goalDistanceMiles?: number | null;
  goalDurationMinutes?: number | null;
};

export type StorageQuotaInfo = {
  usageBytes: number;
  quotaBytes: number;
  percentUsed: number;
};

export class TreadmillDatabase extends Dexie {
  treadmillData!: Table<TreadmillData, number>;
  trainingStatus!: Table<TrainingStatus, number>;
  session!: Table<Session, number>;
  settings!: Table<Settings, number>;

  constructor() {
    super("treadmill");

    this.version(1).stores({
      treadmillData: "timestamp",
      trainingStatus: "timestamp",
      session:
        "++id, started, ended, duration, distance, averageSpeed, energyExpended",
    });

    this.version(2).stores({
      treadmillData: "timestamp",
      trainingStatus: "timestamp",
      session:
        "++id, started, ended, duration, distance, averageSpeed, energyExpended",
      settings: "id",
    });

    this.version(3)
      .stores({
        treadmillData: "timestamp",
        trainingStatus: "timestamp",
        session:
          "++id, started, ended, duration, distance, averageSpeed, energyExpended",
        settings: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("settings");
        const existing = (await table.get(1)) as (LegacySettings & Partial<Settings>) | undefined;
        if (!existing) return;

        const migrated: Settings = {
          ...DEFAULT_SETTINGS,
          unitSystem: existing.unitSystem ?? "imperial",
          weightKg:
            typeof existing.weightKg === "number"
              ? existing.weightKg
              : existing.weightLbs && existing.weightLbs > 0
                ? Math.round((existing.weightLbs / 2.2046226218) * 10) / 10
                : 0,
          goalDistanceKm:
            existing.goalDistanceKm !== undefined
              ? existing.goalDistanceKm
              : existing.goalDistanceMiles && existing.goalDistanceMiles > 0
                ? Math.round(existing.goalDistanceMiles * 1.609344 * 100) / 100
                : null,
          goalDurationMinutes: existing.goalDurationMinutes ?? null,
          soundEnabled: existing.soundEnabled ?? true,
          hapticsEnabled: existing.hapticsEnabled ?? true,
          viewMode: existing.viewMode ?? "base",
          theme: existing.theme ?? "system",
        };
        await table.put(migrated);
      });
  }

  async getSettings(): Promise<Settings> {
    const raw = (await this.settings.get(1)) as Partial<Settings> | undefined;
    if (raw) {
      return { ...DEFAULT_SETTINGS, ...raw, id: 1 };
    }
    await this.settings.put({ ...DEFAULT_SETTINGS });
    return { ...DEFAULT_SETTINGS };
  }

  async saveSettings(patch: Partial<Omit<Settings, "id">>): Promise<Settings> {
    const current = await this.getSettings();
    const updated: Settings = { ...current, ...patch, id: 1 };
    await this.settings.put(updated);
    return updated;
  }

  async getStorageQuota(): Promise<StorageQuotaInfo | null> {
    if (!navigator.storage?.estimate) return null;
    try {
      const est = await navigator.storage.estimate();
      const usageBytes = est.usage ?? 0;
      const quotaBytes = est.quota ?? 0;
      const percentUsed = quotaBytes > 0 ? (usageBytes / quotaBytes) * 100 : 0;
      return { usageBytes, quotaBytes, percentUsed };
    } catch {
      return null;
    }
  }
}
