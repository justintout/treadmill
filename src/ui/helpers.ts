// Shared UI utilities, file download/import helpers, and SVG renderers.

import type { WorkoutProgram } from "../programs";
import type { Session } from "../transport";
import { UnitSystem, kmToDisplayDistance, kmphToDisplaySpeed } from "../units";

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function downloadTextFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function pickJsonFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      resolve(await file.text());
    };
    input.click();
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatShortDate(timestamp: number): string {
  const d = new Date(timestamp);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `Today, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  }
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Generates an inline SVG polyline sparkline for live telemetry speeds.
 */
export function renderSparklineSvg(
  samplesKmph: number[],
  maxRangeKmph: number,
  unit: UnitSystem
): string {
  const width = 320;
  const height = 56;
  const padY = 6;

  if (samplesKmph.length < 2) {
    return `<svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" y1="${height - padY}" x2="${width}" y2="${height - padY}" class="sparkline-baseline" />
    </svg>`;
  }

  const maxVal = Math.max(maxRangeKmph, ...samplesKmph, 1);
  const points = samplesKmph.map((v, i) => {
    const x = (i / (samplesKmph.length - 1)) * width;
    const y = height - padY - (Math.max(0, v) / maxVal) * (height - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPoints = `0,${height} ${points.join(" ")} ${width},${height}`;
  const lastVal = kmphToDisplaySpeed(samplesKmph[samplesKmph.length - 1], unit);

  return `<svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Live speed ${lastVal.toFixed(1)}">
    <polygon points="${areaPoints}" class="sparkline-area" />
    <polyline points="${points.join(" ")}" class="sparkline-line" fill="none" />
  </svg>`;
}

/**
 * Generates an SVG step-profile preview for a structured workout program.
 */
export function renderProgramProfileSvg(program: WorkoutProgram, maxSpeedKmph = 6.4): string {
  const width = 200;
  const height = 44;
  const totalSec = program.segments.reduce((s, seg) => s + seg.durationSeconds, 0);
  if (totalSec <= 0) return "";

  let x = 0;
  const rects = program.segments.map((seg) => {
    const w = Math.max(2, (seg.durationSeconds / totalSec) * width);
    const h = Math.max(6, (Math.min(seg.speedKmph, maxSpeedKmph) / maxSpeedKmph) * (height - 4));
    const y = height - h;
    const rx = x;
    x += w;
    return `<rect x="${(rx + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, w - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="program-bar" />`;
  });

  return `<svg class="program-profile-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${rects.join("")}</svg>`;
}

/**
 * Generates a 240-degree instrument speed dial SVG with current value arc and target speed notch.
 */
export function renderSpeedGaugeSvg(
  speedKmph: number,
  targetKmph: number,
  minKmph: number,
  maxKmph: number
): string {
  const cx = 120;
  const cy = 120;
  const r = 98;
  const startDeg = 150;
  const sweepDeg = 240;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const polar = (deg: number, radius = r) => ({
    x: cx + radius * Math.cos(toRad(deg)),
    y: cy + radius * Math.sin(toRad(deg)),
  });

  const arcPath = (fromDeg: number, toDeg: number) => {
    const a = polar(fromDeg);
    const b = polar(toDeg);
    const largeArc = toDeg - fromDeg > 180 ? 1 : 0;
    return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  };

  const span = Math.max(0.1, maxKmph);
  const speedFrac = Math.max(0, Math.min(1, speedKmph / span));
  const targetFrac = Math.max(0, Math.min(1, targetKmph / span));
  const speedDeg = startDeg + speedFrac * sweepDeg;
  const targetDeg = startDeg + targetFrac * sweepDeg;

  const targetOuter = polar(targetDeg, r + 9);
  const targetInner = polar(targetDeg, r - 9);

  // Tick marks
  const ticks: string[] = [];
  const tickCount = 12;
  for (let i = 0; i <= tickCount; i++) {
    const deg = startDeg + (i / tickCount) * sweepDeg;
    const p1 = polar(deg, r - 12);
    const p2 = polar(deg, r - (i % 3 === 0 ? 20 : 16));
    ticks.push(
      `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" class="gauge-tick${i % 3 === 0 ? " gauge-tick-major" : ""}" />`
    );
  }

  const minMarkerDeg = startDeg + (minKmph / span) * sweepDeg;
  const activeArc =
    speedFrac > 0.005
      ? `<path d="${arcPath(startDeg, speedDeg)}" class="gauge-arc-active" fill="none" />`
      : "";

  return `<svg class="speed-gauge-svg" viewBox="0 0 240 210" aria-hidden="true">
    <path d="${arcPath(startDeg, startDeg + sweepDeg)}" class="gauge-arc-track" fill="none" />
    ${ticks.join("")}
    ${activeArc}
    <line x1="${targetInner.x.toFixed(1)}" y1="${targetInner.y.toFixed(1)}" x2="${targetOuter.x.toFixed(1)}" y2="${targetOuter.y.toFixed(1)}" class="gauge-target-needle" />
    <circle cx="${polar(minMarkerDeg, r).x.toFixed(1)}" cy="${polar(minMarkerDeg, r).y.toFixed(1)}" r="2.5" class="gauge-min-dot" />
  </svg>`;
}

export type Milestone = {
  id: string;
  label: string;
  detail: string;
  unlocked: boolean;
};

export function computeMilestones(
  sessions: Session[],
  streakDays: number,
  unit: UnitSystem,
  bestDaySteps = 0,
  totalSteps = 0
): Milestone[] {
  const totalKm = sessions.reduce((acc, s) => acc + s.distance, 0);
  const totalMin = sessions.reduce((acc, s) => acc + s.duration, 0) / 60;
  const distDisplay = kmToDisplayDistance(totalKm, unit);
  const unitLbl = unit === "imperial" ? "mi" : "km";

  return [
    {
      id: "first-walk",
      label: "First Steps",
      detail: "Complete your first recorded session",
      unlocked: sessions.length >= 1,
    },
    {
      id: "ten-k-day",
      label: "10K Step Day",
      detail: `Best day: ${bestDaySteps.toLocaleString()} / 10,000 steps`,
      unlocked: bestDaySteps >= 10000,
    },
    {
      id: "streak-3",
      label: "3-Day Rhythm",
      detail: `${streakDays}/3 consecutive active days`,
      unlocked: streakDays >= 3,
    },
    {
      id: "five-k",
      label: "5K Club",
      detail: `${distDisplay.toFixed(1)} / ${kmToDisplayDistance(5, unit).toFixed(1)} ${unitLbl}`,
      unlocked: totalKm >= 5,
    },
    {
      id: "hundred-k-steps",
      label: "100K Footstrikes",
      detail: `${totalSteps.toLocaleString()} / 100,000 steps`,
      unlocked: totalSteps >= 100000,
    },
    {
      id: "desk-marathon",
      label: "Desk Marathon",
      detail: `${distDisplay.toFixed(1)} / ${kmToDisplayDistance(42.2, unit).toFixed(1)} ${unitLbl}`,
      unlocked: totalKm >= 42.2,
    },
    {
      id: "ten-hours",
      label: "10 Hours Moving",
      detail: `${(totalMin / 60).toFixed(1)} / 10.0 hrs`,
      unlocked: totalMin >= 600,
    },
  ];
}
