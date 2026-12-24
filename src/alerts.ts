// Audio chimes, haptic feedback, and toast notifications.

export type ToastType = "success" | "error" | "warning" | "info" | "goal";

export type ToastMessage = {
  id: number;
  message: string;
  type: ToastType;
  durationMs: number;
};

type AlertConfig = {
  soundEnabled: boolean;
  hapticsEnabled: boolean;
};

type ToastListener = (toast: ToastMessage) => void;

export class AlertService {
  private nextId = 1;
  private config: AlertConfig = { soundEnabled: true, hapticsEnabled: true };
  private listeners = new Set<ToastListener>();
  private audioCtx: AudioContext | null = null;

  configure(config: AlertConfig) {
    this.config = config;
  }

  onToast(listener: ToastListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  toast(message: string, type: ToastType = "info", durationMs = 3200) {
    const toast: ToastMessage = {
      id: this.nextId++,
      message,
      type,
      durationMs,
    };
    this.listeners.forEach((fn) => fn(toast));
  }

  private playNotes(notes: Array<{ freq: number; ms: number; delayMs: number }>) {
    if (!this.config.soundEnabled) return;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume();
      }

      const now = this.audioCtx.currentTime;
      for (const note of notes) {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(note.freq, now + note.delayMs / 1000);
        gain.gain.setValueAtTime(0.001, now + note.delayMs / 1000);
        gain.gain.exponentialRampToValueAtTime(0.18, now + note.delayMs / 1000 + 0.02);
        gain.gain.exponentialRampToValueAtTime(
          0.001,
          now + (note.delayMs + note.ms) / 1000
        );
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now + note.delayMs / 1000);
        osc.stop(now + (note.delayMs + note.ms) / 1000 + 0.02);
      }
    } catch {
      // AudioContext blocked or unsupported
    }
  }

  private vibrate(pattern: number | number[]) {
    if (!this.config.hapticsEnabled) return;
    if ("vibrate" in navigator) {
      navigator.vibrate(pattern);
    }
  }

  workoutStarted() {
    this.toast("Workout started", "success", 2500);
    this.playNotes([
      { freq: 523.25, ms: 100, delayMs: 0 },
      { freq: 659.25, ms: 140, delayMs: 110 },
    ]);
    this.vibrate(80);
  }

  workoutEnded() {
    this.toast("Workout saved", "success", 3800);
    this.playNotes([
      { freq: 659.25, ms: 110, delayMs: 0 },
      { freq: 523.25, ms: 180, delayMs: 120 },
    ]);
    this.vibrate([100, 60, 100]);
  }

  goalReached(kind: "distance" | "duration") {
    const label = kind === "distance" ? "Distance goal reached!" : "Duration goal reached!";
    this.toast(label, "goal", 5000);
    this.playNotes([
      { freq: 587.33, ms: 110, delayMs: 0 },
      { freq: 783.99, ms: 110, delayMs: 120 },
      { freq: 1046.5, ms: 260, delayMs: 240 },
    ]);
    this.vibrate([180, 90, 180, 90, 240]);
  }

  programSegmentChanged(segmentName: string, speedLabel: string) {
    this.toast(`${segmentName} · ${speedLabel}`, "info", 3000);
    this.playNotes([{ freq: 740, ms: 120, delayMs: 0 }]);
    this.vibrate(60);
  }

  disconnected(reconnecting: boolean) {
    if (reconnecting) {
      this.toast("Connection lost — reconnecting...", "warning", 4000);
    } else {
      this.toast("Disconnected from treadmill", "warning", 3000);
    }
    this.playNotes([{ freq: 330, ms: 180, delayMs: 0 }]);
    this.vibrate([120, 80, 120]);
  }

  reconnected() {
    this.toast("Reconnected to treadmill", "success", 3000);
    this.playNotes([
      { freq: 523.25, ms: 100, delayMs: 0 },
      { freq: 783.99, ms: 160, delayMs: 110 },
    ]);
    this.vibrate(100);
  }
}
