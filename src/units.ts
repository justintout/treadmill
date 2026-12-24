// Unit conversions and display formatting.
// All internal telemetry, FTMS protocol values, and IndexedDB records use metric (km/h, km, kg, s).

export type UnitSystem = "imperial" | "metric";

const KM_PER_MILE = 1.609344;
const LBS_PER_KG = 2.2046226218;

export function kmphToDisplaySpeed(kmph: number, unit: UnitSystem): number {
  return unit === "imperial" ? kmph / KM_PER_MILE : kmph;
}

export function displaySpeedToKmph(displaySpeed: number, unit: UnitSystem): number {
  return unit === "imperial" ? displaySpeed * KM_PER_MILE : displaySpeed;
}

export function kmToDisplayDistance(km: number, unit: UnitSystem): number {
  return unit === "imperial" ? km / KM_PER_MILE : km;
}

export function displayDistanceToKm(displayDist: number, unit: UnitSystem): number {
  return unit === "imperial" ? displayDist * KM_PER_MILE : displayDist;
}

export function kgToDisplayWeight(kg: number, unit: UnitSystem): number {
  return unit === "imperial" ? kg * LBS_PER_KG : kg;
}

export function displayWeightToKg(displayWeight: number, unit: UnitSystem): number {
  return unit === "imperial" ? displayWeight / LBS_PER_KG : displayWeight;
}

export function speedUnitLabel(unit: UnitSystem): string {
  return unit === "imperial" ? "mph" : "km/h";
}

export function distanceUnitLabel(unit: UnitSystem): string {
  return unit === "imperial" ? "mi" : "km";
}

export function weightUnitLabel(unit: UnitSystem): string {
  return unit === "imperial" ? "lbs" : "kg";
}

export function formatSpeed(kmph: number, unit: UnitSystem, decimals = 1): string {
  return kmphToDisplaySpeed(kmph, unit).toFixed(decimals);
}

export function formatDistance(km: number, unit: UnitSystem, decimals = 2): string {
  return kmToDisplayDistance(km, unit).toFixed(decimals);
}

export function formatPace(kmph: number, unit: UnitSystem): string {
  const speed = kmphToDisplaySpeed(kmph, unit);
  if (speed <= 0.05) {
    return `--:-- /${distanceUnitLabel(unit)}`;
  }
  const totalSeconds = Math.round(3600 / speed);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")} /${distanceUnitLabel(unit)}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
  }
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${h}:${m.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
}

export function formatGoalMinutes(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:00`;
  }
  return `${m}:00`;
}

export function roundToIncrement(value: number, increment: number): number {
  if (increment <= 0) return value;
  return Math.round(value / increment) * increment;
}
