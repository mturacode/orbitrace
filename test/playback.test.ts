import { describe, expect, it } from "vitest";
import { Playback } from "../src/core/playback.js";

describe("Playback", () => {
  it("chooses a replay speed that fits roughly 40 seconds", () => {
    expect(Playback.autoSpeed(30)).toBe(1);
    expect(Playback.autoSpeed(135)).toBe(4);
    expect(Playback.autoSpeed(600)).toBe(16);
    expect(Playback.autoSpeed(100_000)).toBe(64);
  });

  it("replays at speed and stops at the end of a finished session", () => {
    const p = new Playback(false);
    p.setSpeed(4);
    p.advance(1, 100);
    expect(p.t).toBe(4);
    p.advance(100, 100);
    expect(p.t).toBe(100);
    expect(p.playing).toBe(false);
    p.togglePlay(100);
    expect(p.playing).toBe(true);
    expect(p.t).toBe(0);
  });

  it("switches a live session to follow mode at the edge and catches up when behind", () => {
    const p = new Playback(true);
    p.advance(10, 5);
    expect(p.follow).toBe(true);
    expect(p.t).toBe(5);
    // 20s of new events arrived; following runs faster than 1x until it catches up
    p.advance(0.5, 25);
    expect(p.t).toBeGreaterThan(5.5);
    expect(p.t).toBeLessThanOrEqual(25);
    for (let i = 0; i < 100; i++) p.advance(0.1, 25);
    expect(p.t).toBe(25);
  });

  it("seeking leaves follow mode; going live re-enters it", () => {
    const p = new Playback(true);
    p.goLive(50);
    expect(p.follow).toBe(true);
    expect(p.t).toBe(47);
    p.seek(10, 50);
    expect(p.follow).toBe(false);
    expect(p.t).toBe(10);
    p.seek(-3, 50);
    expect(p.t).toBe(0);
    const replay = new Playback(false);
    replay.goLive(50);
    expect(replay.follow).toBe(false);
  });
});
