// Incremental MET-based calorie calculation and calendar-aligned summary aggregations.

import type { Session } from "./transport";

// Piecewise-linear MET curve derived from Compendium of Physical Activities (walking & running, 0% grade)
const MET_ANCHORS: Array<[number, number]> = [
  [0.0, 0.0],
  [1.0, 1.8],
  [2.4, 2.3],
  [3.2, 2.8],
  [4.0, 3.0],
  [4.8, 3.5],
  [5.6, 4.3],
  [6.4, 5.0],
  [8.0, 8.3],
  [9.7, 9.8],
  [11.3, 11.0],
  [13.0, 12.5],
];

export function speedToMet(speedKmph: number): number {
  if (speedKmph <= 0.05) return 0;
  if (speedKmph >= MET_ANCHORS[MET_ANCHORS.length - 1][0]) {
    return MET_ANCHORS[MET_ANCHORS.length - 1][1];
  }
  for (let i = 1; i < MET_ANCHORS.length; i++) {
    const [x0, y0] = MET_ANCHORS[i - 1];
    const [x1, y1] = MET_ANCHORS[i];
    if (speedKmph <= x1) {
      const t = (speedKmph - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return MET_ANCHORS[MET_ANCHORS.length - 1][1];
}

export class CalorieAccumulator {
  private totalKcal = 0;
  private lastElapsedSeconds: number | null = null;

  reset() {
    this.totalKcal = 0;
    this.lastElapsedSeconds = null;
  }

  /**
   * Accumulates calories for the elapsed delta since the last tick.
   * When weightKg <= 0, returns deviceKcal directly.
   */
  update(
    weightKg: number,
    speedKmph: number,
    elapsedSeconds: number,
    deviceKcal: number
  ): { kcal: number; source: "calculated" | "device" } {
    if (weightKg <= 0) {
      this.lastElapsedSeconds = elapsedSeconds;
      return { kcal: Math.round(deviceKcal), source: "device" };
    }

    if (this.lastElapsedSeconds === null || elapsedSeconds < this.lastElapsedSeconds) {
      // First tick (or new session after reset): seed from elapsedSeconds if connecting mid-workout
      const delta = Math.max(0, elapsedSeconds);
      this.totalKcal = (speedToMet(speedKmph) * weightKg * delta) / 3600;
    } else {
      const delta = Math.max(0, elapsedSeconds - this.lastElapsedSeconds);
      if (delta > 0) {
        this.totalKcal += (speedToMet(speedKmph) * weightKg * delta) / 3600;
      }
    }

    this.lastElapsedSeconds = elapsedSeconds;
    return { kcal: Math.round(this.totalKcal), source: "calculated" };
  }

  get currentKcal(): number {
    return Math.round(this.totalKcal);
  }
}

export type SummaryBucket = {
  key: string;
  label: string;
  startMs: number;
  endMs: number;
  sessions: number;
  distanceKm: number;
  durationSec: number;
  kcal: number;
  steps: number;
};

export type SummaryReport = {
  buckets: SummaryBucket[];
  current: SummaryBucket;
  lifetime: {
    sessions: number;
    distanceKm: number;
    durationSec: number;
    kcal: number;
    steps: number;
    todaySteps: number;
    bestDaySteps: number;
    tenKStepDays: number;
    currentStreakDays: number;
  };
};

function startOfCalendarWeek(date: Date): Date {
  // Monday as start of week
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0 = Sun, 1 = Mon...
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function startOfCalendarMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function dayKey(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function computeCurrentStreakDays(sessions: Session[], now = new Date()): number {
  if (sessions.length === 0) return 0;
  const days = new Set(sessions.map((s) => dayKey(s.started)));
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // Streak counts if active today OR yesterday (so morning before walking doesn't zero out)
  if (!days.has(dayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!days.has(dayKey(cursor.getTime()))) {
      return 0;
    }
  }

  let streak = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function computeSummaryReport(
  sessions: Session[],
  period: "weekly" | "monthly",
  now: Date = new Date()
): SummaryReport {
  const buckets: SummaryBucket[] = [];

  if (period === "weekly") {
    const thisWeekStart = startOfCalendarWeek(now);
    const numWeeks = 8;
    for (let i = numWeeks - 1; i >= 0; i--) {
      const start = new Date(thisWeekStart);
      start.setDate(thisWeekStart.getDate() - i * 7);
      const end = new Date(start);
      end.setDate(start.getDate() + 7);
      const label =
        i === 0
          ? "This wk"
          : start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      buckets.push({
        key: start.toISOString().slice(0, 10),
        label,
        startMs: start.getTime(),
        endMs: end.getTime(),
        sessions: 0,
        distanceKm: 0,
        durationSec: 0,
        kcal: 0,
        steps: 0,
      });
    }
  } else {
    const thisMonthStart = startOfCalendarMonth(now);
    const numMonths = 6;
    for (let i = numMonths - 1; i >= 0; i--) {
      const start = new Date(thisMonthStart.getFullYear(), thisMonthStart.getMonth() - i, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      const label = start.toLocaleDateString(undefined, { month: "short" });
      buckets.push({
        key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`,
        label,
        startMs: start.getTime(),
        endMs: end.getTime(),
        sessions: 0,
        distanceKm: 0,
        durationSec: 0,
        kcal: 0,
        steps: 0,
      });
    }
  }

  let totalDistanceKm = 0;
  let totalDurationSec = 0;
  let totalKcal = 0;
  let totalSteps = 0;
  const stepsByDay = new Map<string, number>();

  for (const s of sessions) {
    const sessionSteps = s.steps ?? 0;
    totalDistanceKm += s.distance;
    totalDurationSec += s.duration;
    totalKcal += s.energyExpended;
    totalSteps += sessionSteps;

    const dk = dayKey(s.started);
    stepsByDay.set(dk, (stepsByDay.get(dk) ?? 0) + sessionSteps);

    for (const bucket of buckets) {
      if (s.started >= bucket.startMs && s.started < bucket.endMs) {
        bucket.sessions += 1;
        bucket.distanceKm += s.distance;
        bucket.durationSec += s.duration;
        bucket.kcal += s.energyExpended;
        bucket.steps += sessionSteps;
        break;
      }
    }
  }

  const todayKey = dayKey(now.getTime());
  const todaySteps = stepsByDay.get(todayKey) ?? 0;
  let bestDaySteps = 0;
  let tenKStepDays = 0;
  for (const count of stepsByDay.values()) {
    if (count > bestDaySteps) bestDaySteps = count;
    if (count >= 10000) tenKStepDays++;
  }

  return {
    buckets,
    current: buckets[buckets.length - 1],
    lifetime: {
      sessions: sessions.length,
      distanceKm: totalDistanceKm,
      durationSec: totalDurationSec,
      kcal: totalKcal,
      steps: totalSteps,
      todaySteps,
      bestDaySteps,
      tenKStepDays,
      currentStreakDays: computeCurrentStreakDays(sessions, now),
    },
  };
}
