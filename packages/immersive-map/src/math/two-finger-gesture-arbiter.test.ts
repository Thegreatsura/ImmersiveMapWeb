// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { TwoFingerGestureArbiter } from "./two-finger-gesture-arbiter.ts";
import type { Vec2 } from "./vec.ts";

/** Two fingers side by side, 100 pixels apart. */
function sideBySide(): TwoFingerGestureArbiter {
  return new TwoFingerGestureArbiter([150, 100], [250, 100]);
}

/** The fingers turned about their middle, each `radius` from it. */
function turned(angle: number, radius = 50): [Vec2, Vec2] {
  return [
    [200 - radius * Math.cos(angle), 100 - radius * Math.sin(angle)],
    [200 + radius * Math.cos(angle), 100 + radius * Math.sin(angle)],
  ];
}

describe("TwoFingerGestureArbiter", () => {
  test("a vertical drag is a tilt and never zooms or turns after", () => {
    const arbiter = sideBySide();
    expect(arbiter.mode).toBe("undecided");
    arbiter.observe([150, 110], [250, 100]);
    expect(arbiter.mode, "one finger ahead of the other is no turn").toBe("undecided");
    arbiter.observe([150, 110], [250, 110]);
    expect(arbiter.mode).toBe("tilt");
    arbiter.observe([100, 200], [300, 110]);
    expect(arbiter.mode).toBe("tilt");
  });

  test("stacked fingers never tilt", () => {
    const arbiter = new TwoFingerGestureArbiter([200, 50], [210, 200]);
    arbiter.observe([200, 90], [210, 240]);
    expect(arbiter.mode).toBe("undecided");
  });

  test("a horizontal drag is no tilt, and leaves the touch to become a pinch or a turn", () => {
    const arbiter = sideBySide();
    arbiter.observe([170, 101], [270, 101]);
    expect(arbiter.mode).toBe("undecided");
    arbiter.observe([160, 101], [280, 101]);
    expect(arbiter.mode).toBe("zoom");
  });

  test("fingers pulling apart are a pinch and never tilt after", () => {
    const arbiter = sideBySide();
    arbiter.observe([143, 101], [257, 101]);
    expect(arbiter.mode).toBe("undecided");
    arbiter.observe([141, 101], [259, 101]);
    expect(arbiter.mode).toBe("zoom");
    arbiter.observe([141, 160], [259, 160]);
    expect(arbiter.mode).toBe("zoom");
  });

  test("fingers turning about their middle are a turn, a drift outward with it", () => {
    const arbiter = sideBySide();
    arbiter.observe(...turned(0.15));
    expect(arbiter.mode, "an arc of 7.5 pixels").toBe("undecided");
    arbiter.observe(...turned(0.2, 58));
    expect(arbiter.mode).toBe("rotate");
  });

  test("one finger pivoting about the other is a turn", () => {
    const arbiter = sideBySide();
    arbiter.observe([150, 100], [250, 70]);
    expect(arbiter.mode).toBe("rotate");
  });

  test("a first reading gives way when the fingers go on the other way", () => {
    const pinch = sideBySide();
    pinch.observe(...turned(0, 59));
    expect(pinch.mode).toBe("zoom");
    pinch.observe(...turned(0.3, 59));
    expect(pinch.mode, "an arc of 17.7 pixels").toBe("zoom");
    pinch.observe(...turned(0.5, 59));
    expect(pinch.mode).toBe("rotate");

    const turn = sideBySide();
    turn.observe(...turned(0.2));
    expect(turn.mode).toBe("rotate");
    turn.observe(...turned(0.2, 80));
    expect(turn.mode).toBe("zoom");
  });

  test("the fingers may be named in either order", () => {
    const arbiter = sideBySide();
    arbiter.observe([250, 110], [150, 110]);
    expect(arbiter.mode).toBe("tilt");
  });
});
