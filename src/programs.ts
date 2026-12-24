// Built-in structured walking pad programs (speeds stored in km/h, scaled to device range at runtime).

import type { SpeedRange } from "./ftms";

export type ProgramSegment = {
  label: string;
  durationSeconds: number;
  speedKmph: number;
};

export type WorkoutProgram = {
  id: string;
  name: string;
  tagline: string;
  category: "desk" | "interval" | "endurance";
  segments: ProgramSegment[];
};

export const WORKOUT_PROGRAMS: WorkoutProgram[] = [
  {
    id: "pomodoro-stroll",
    name: "Pomodoro Stroll",
    tagline: "25 min steady focus pace with gentle ramp-in and cool-down",
    category: "desk",
    segments: [
      { label: "Warm Up", durationSeconds: 180, speedKmph: 2.0 },
      { label: "Focus Cruise", durationSeconds: 1140, speedKmph: 2.9 },
      { label: "Cool Down", durationSeconds: 180, speedKmph: 1.8 },
    ],
  },
  {
    id: "meeting-cruise",
    name: "Meeting Cruise",
    tagline: "30 min effortless typing-friendly walk",
    category: "desk",
    segments: [
      { label: "Ease In", durationSeconds: 120, speedKmph: 1.8 },
      { label: "Steady Desk Walk", durationSeconds: 1560, speedKmph: 2.4 },
      { label: "Wind Down", durationSeconds: 120, speedKmph: 1.6 },
    ],
  },
  {
    id: "pyramid-climb",
    name: "Pyramid Walk",
    tagline: "15 min progressive build up to a brisk peak and back down",
    category: "interval",
    segments: [
      { label: "Base", durationSeconds: 180, speedKmph: 2.2 },
      { label: "Build", durationSeconds: 180, speedKmph: 3.4 },
      { label: "Peak", durationSeconds: 180, speedKmph: 4.8 },
      { label: "Step Down", durationSeconds: 180, speedKmph: 3.4 },
      { label: "Cool Down", durationSeconds: 180, speedKmph: 2.0 },
    ],
  },
  {
    id: "brisk-intervals",
    name: "Brisk Intervals",
    tagline: "20 min alternating brisk bursts and easy recovery",
    category: "interval",
    segments: [
      { label: "Warm Up", durationSeconds: 120, speedKmph: 2.2 },
      { label: "Brisk 1", durationSeconds: 120, speedKmph: 5.0 },
      { label: "Recover 1", durationSeconds: 120, speedKmph: 2.6 },
      { label: "Brisk 2", durationSeconds: 120, speedKmph: 5.2 },
      { label: "Recover 2", durationSeconds: 120, speedKmph: 2.6 },
      { label: "Brisk 3", durationSeconds: 120, speedKmph: 5.4 },
      { label: "Recover 3", durationSeconds: 120, speedKmph: 2.6 },
      { label: "Brisk 4", durationSeconds: 120, speedKmph: 5.2 },
      { label: "Cool Down", durationSeconds: 240, speedKmph: 2.0 },
    ],
  },
];

export function programTotalDuration(program: WorkoutProgram): number {
  return program.segments.reduce((acc, s) => acc + s.durationSeconds, 0);
}

export function programEstimatedDistanceKm(program: WorkoutProgram): number {
  return program.segments.reduce(
    (acc, s) => acc + (s.speedKmph * s.durationSeconds) / 3600,
    0
  );
}

export function clampSegmentSpeed(speedKmph: number, range: SpeedRange): number {
  return Math.max(range.minKmph, Math.min(range.maxKmph, speedKmph));
}

export type ActiveProgramState = {
  program: WorkoutProgram;
  segmentIndex: number;
  segmentElapsedSeconds: number;
  totalElapsedSeconds: number;
  totalDurationSeconds: number;
  currentSegment: ProgramSegment;
  nextSegment: ProgramSegment | null;
  secondsUntilNext: number;
};

export function evaluateProgramAtElapsed(
  program: WorkoutProgram,
  elapsedSeconds: number
): ActiveProgramState | null {
  const totalDurationSeconds = programTotalDuration(program);
  if (elapsedSeconds >= totalDurationSeconds) {
    return null;
  }

  let acc = 0;
  for (let i = 0; i < program.segments.length; i++) {
    const seg = program.segments[i];
    if (elapsedSeconds < acc + seg.durationSeconds) {
      const segElapsed = elapsedSeconds - acc;
      return {
        program,
        segmentIndex: i,
        segmentElapsedSeconds: segElapsed,
        totalElapsedSeconds: elapsedSeconds,
        totalDurationSeconds,
        currentSegment: seg,
        nextSegment: program.segments[i + 1] ?? null,
        secondsUntilNext: Math.max(0, seg.durationSeconds - segElapsed),
      };
    }
    acc += seg.durationSeconds;
  }
  return null;
}
