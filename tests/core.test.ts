import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CalorieAccumulator,
  computeCurrentStreakDays,
  computeSummaryReport,
} from "../src/calories.ts";
import {
  ControlPointOpCode,
  ControlPointResult,
  buildSetSpeedCommand,
  buildTrainingStatusPacket,
  buildTreadmillDataPacket,
  parseControlPointResponse,
  parseFitnessMachineFeature,
  parseFitnessMachineStatus,
  parseFitshowVendorFrame,
  parseHexInput,
  parseSupportedSpeedRange,
  parseTrainingStatusNotification,
  parseTreadmillNotification,
} from "../src/ftms.ts";
import { WORKOUT_PROGRAMS, evaluateProgramAtElapsed } from "../src/programs.ts";
import type { Session } from "../src/transport.ts";
import {
  displayDistanceToKm,
  displaySpeedToKmph,
  formatDuration,
  formatPace,
  kmToDisplayDistance,
  kmphToDisplaySpeed,
} from "../src/units.ts";

describe("FTMS binary protocol", () => {
  it("round-trips Treadmill Data (0x2ACD) packets and handles sentinel values", () => {
    const view = buildTreadmillDataPacket({
      instantaneousSpeedKmph: 3.45,
      totalDistanceMeters: 1234,
      totalEnergyKcal: 87,
      elapsedTimeSeconds: 912,
    });
    const parsed = parseTreadmillNotification(view);
    assert.equal(parsed.instantaneousSpeed, 3.45);
    assert.equal(parsed.totalDistance, 1234);
    assert.equal(parsed.totalEnergy, 87);
    assert.equal(parsed.energyPerHour, null);
    assert.equal(parsed.energyPerMinute, null);
    assert.equal(parsed.elapsedTime, 912);
  });

  it("parses Training Status (0x2AD3) with FTMS bit-0 flag correctly", () => {
    const idleView = buildTrainingStatusPacket(0x01);
    const parsed = parseTrainingStatusNotification(idleView);
    assert.equal(parsed.stringFromStatus, "Idle");
    assert.equal(parsed.statusString, "");

    // With status string flag bit 0 set
    const bytes = new Uint8Array([0x01, 0x0d, 0x4f, 0x4b]); // "OK"
    const withStr = parseTrainingStatusNotification(new DataView(bytes.buffer));
    assert.equal(withStr.stringFromStatus, "Manual Mode (Quick Start)");
    assert.equal(withStr.statusString, "OK");
  });

  it("parses Supported Speed Range (0x2AD4) and flags FITSHOW mph-encoded quirk", () => {
    // FITSHOW reports 0.60, 3.80, 0.10 (60, 380, 10)
    const buf = new ArrayBuffer(6);
    const view = new DataView(buf);
    view.setUint16(0, 60, true);
    view.setUint16(2, 380, true);
    view.setUint16(4, 10, true);
    const range = parseSupportedSpeedRange(view);
    assert.equal(range.rawMinKmph, 0.6);
    assert.equal(range.rawMaxKmph, 3.8);
    assert.equal(range.rawIncrementKmph, 0.1);
    assert.equal(range.suspectedMphEncoded, true);
    // Converted to true km/h (0.6 mph -> ~0.966 km/h, 3.8 mph -> ~6.116 km/h)
    assert.ok(Math.abs(range.minKmph - 0.6 * 1.609344) < 0.002);
    assert.ok(Math.abs(range.maxKmph - 3.8 * 1.609344) < 0.002);
  });

  it("encodes SET_TARGET_SPEED (0x02) in 0.01 km/h little-endian", () => {
    const cmd = buildSetSpeedCommand(3.06);
    assert.deepEqual(Array.from(cmd), [ControlPointOpCode.SET_TARGET_SPEED, 0x32, 0x01]);
  });

  it("decodes Control Point responses, Machine Status, Features, and hex input", () => {
    const resp = parseControlPointResponse(
      new DataView(new Uint8Array([0x80, 0x02, ControlPointResult.SUCCESS]).buffer)
    );
    assert.equal(resp.resultName, "SUCCESS");

    const status = parseFitnessMachineStatus(
      new DataView(new Uint8Array([0x05, 0xc8, 0x00]).buffer)
    );
    assert.equal(status.targetSpeedKmph, 2.0);

    const featBuf = new ArrayBuffer(8);
    const featView = new DataView(featBuf);
    featView.setUint32(0, (1 << 2) | (1 << 12), true); // Distance + Elapsed Time
    featView.setUint32(4, 1 << 0, true); // Speed Target
    const features = parseFitnessMachineFeature(featView);
    assert.deepEqual(features.machineFeatures, ["Total Distance", "Elapsed Time"]);
    assert.deepEqual(features.targetFeatures, ["Speed Target"]);

    assert.deepEqual(Array.from(parseHexInput("02, 0x32 01")), [0x02, 0x32, 0x01]);
  });

  it("parses FITSHOW 0xFFF1 vendor running frames and extracts footstrike step count", () => {
    // Captured directly from FS-D45BE9: speed 1.1 mph (0x0b), time 49s (0x31), steps 18 (0x12)
    const running = new Uint8Array([
      0x02, 0x51, 0x03, 0x0b, 0x00, 0x31, 0x00, 0x0a, 0x00, 0x0b, 0x00, 0x12,
      0x00, 0x00, 0x00, 0x7b, 0x03,
    ]);
    const parsed = parseFitshowVendorFrame(running);
    assert.deepEqual(parsed, {
      kind: "running",
      speedTenthsMph: 11,
      elapsedSeconds: 49,
      steps: 18,
    });

    // Bad checksum must be rejected
    const bad = new Uint8Array(running);
    bad[15] ^= 0xff;
    assert.equal(parseFitshowVendorFrame(bad), null);

    // Idle frame
    const idle = new Uint8Array([0x02, 0x51, 0x00, 0x51, 0x03]);
    assert.deepEqual(parseFitshowVendorFrame(idle), { kind: "idle" });
  });
});

describe("Units, incremental calories, and calendar summaries", () => {
  it("converts imperial and metric consistently", () => {
    assert.ok(Math.abs(kmphToDisplaySpeed(displaySpeedToKmph(3.0, "imperial"), "imperial") - 3.0) < 1e-6);
    assert.ok(Math.abs(kmToDisplayDistance(displayDistanceToKm(2.5, "imperial"), "imperial") - 2.5) < 1e-6);
    assert.equal(formatDuration(3665), "1:01:05");
    assert.equal(formatPace(4.828032, "imperial"), "20:00 /mi");
  });

  it("integrates calories incrementally instead of multiplying current speed by total time", () => {
    const acc = new CalorieAccumulator();
    // 10 minutes fast (6.4 km/h, MET 5.0) at 80 kg => ~66.67 kcal
    acc.update(80, 6.4, 600, 0);
    const afterFast = acc.currentKcal;
    assert.ok(afterFast >= 64 && afterFast <= 69);

    // Next 10 seconds at slow cooldown (1.0 km/h) must NOT drop accumulated calories
    const res = acc.update(80, 1.0, 610, 0);
    assert.equal(res.source, "calculated");
    assert.ok(res.kcal >= afterFast);
  });

  it("buckets sessions by calendar week and computes streaks and daily step totals", () => {
    const now = new Date(2026, 11, 24, 12, 0, 0); // Thu Dec 24, 2026
    const mk = (daysAgo: number, distKm: number, steps: number): Session => {
      const t = new Date(2026, 11, 24 - daysAgo, 9, 0, 0).getTime();
      return {
        started: t,
        ended: t + 1800_000,
        duration: 1800,
        distance: distKm,
        averageSpeed: 3.0,
        energyExpended: 100,
        steps,
      };
    };

    const sessions = [mk(0, 2.0, 4200), mk(0, 2.5, 6100), mk(1, 1.5, 2500), mk(2, 1.0, 1500), mk(10, 3.0, 4000)];
    assert.equal(computeCurrentStreakDays(sessions, now), 3);

    const report = computeSummaryReport(sessions, "weekly", now);
    assert.equal(report.buckets.length, 8);
    // Dec 24 (Thu, x2), Dec 23 (Wed), Dec 22 (Tue) all fall in the Monday-start current week
    assert.equal(report.current.sessions, 4);
    assert.ok(Math.abs(report.current.distanceKm - 7.0) < 1e-6);
    assert.equal(report.lifetime.todaySteps, 10300);
    assert.equal(report.lifetime.bestDaySteps, 10300);
    assert.equal(report.lifetime.tenKStepDays, 1);
    assert.equal(report.lifetime.steps, 18300);
  });

  it("evaluates workout program segments cleanly", () => {
    const prog = WORKOUT_PROGRAMS[0];
    const start = evaluateProgramAtElapsed(prog, 0);
    assert.equal(start?.segmentIndex, 0);
    assert.equal(start?.currentSegment.label, "Warm Up");

    const mid = evaluateProgramAtElapsed(prog, 200);
    assert.equal(mid?.segmentIndex, 1);

    const done = evaluateProgramAtElapsed(prog, 99999);
    assert.equal(done, null);
  });
});
