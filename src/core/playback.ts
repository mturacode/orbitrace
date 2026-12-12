export const SPEEDS = [1, 4, 16, 64] as const;

/**
 * Playhead state for the viewer. Playback time is the compressed timeline time (see Timeline).
 * `follow` means "stay at the live edge": the playhead runs at 1x and catches up when events
 * arrive faster than it plays.
 */
export class Playback {
  t = 0;
  playing = true;
  speed: number = 1;
  follow = false;

  constructor(readonly live: boolean) {}

  /** pick the slowest speed that replays `duration` seconds in about `target` seconds */
  static autoSpeed(duration: number, target = 40): number {
    return SPEEDS.find((s) => duration / s <= target) ?? SPEEDS[SPEEDS.length - 1]!;
  }

  advance(dt: number, duration: number): void {
    if (!this.playing) return;
    if (this.follow) {
      const lag = duration - this.t;
      const rate = Math.min(32, 1 + Math.max(0, lag - 1) * 2);
      this.t = Math.min(duration, this.t + dt * rate);
      return;
    }
    this.t = Math.min(duration, this.t + dt * this.speed);
    if (this.t >= duration) {
      if (this.live) this.follow = true;
      else this.playing = false;
    }
  }

  seek(t: number, duration: number): void {
    this.t = Math.min(Math.max(0, t), duration);
    this.follow = false;
  }

  togglePlay(duration: number): void {
    if (!this.playing && this.t >= duration && !this.live) this.t = 0;
    this.playing = !this.playing;
    if (!this.playing) this.follow = false;
  }

  setSpeed(s: number): void {
    this.speed = s;
    this.follow = false;
    this.playing = true;
  }

  goLive(duration: number): void {
    if (!this.live) return;
    this.follow = true;
    this.playing = true;
    this.t = Math.max(this.t, duration - 3);
  }
}
