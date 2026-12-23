// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { TwoFingerTiltGestureMath } from "./two-finger-tilt-gesture-math.ts";
import type { Vec2 } from "./vec.ts";

/** What two fingers on the map mean: not yet known, a pinch, a turn, or a tilt. */
export type TwoFingerGestureMode = "undecided" | "zoom" | "rotate" | "tilt";

/** How far, in CSS pixels, a finger must go along the line or around the middle to make a pinch or a turn. */
const decisionDistance = 8;
/** How many times the arc the way along the line must be to make a pinch. */
const pinchLead = 1.5;
/** The distance, in CSS pixels, at which a touch that is neither clearly is the one it is more. */
const forcedDecisionDistance = 24;
/** How many times this meaning's way the other's must be to take the touch over. */
const correctionLead = 2;
/** How far, in CSS pixels, the fingers must have gone the other way to take the touch over. */
const correctionDistance = 24;

/**
 * Gives two fingers on the map one meaning at a time, as the Swift engine's
 * `TwoFingerGestureArbiter` does: a pinch zooms the map, a turn rotates it,
 * and two fingers side by side dragged up or down tilt it, and none of the
 * three does what another does. The touch starts undecided, and while it is
 * undecided nothing moves the camera.
 *
 * A pinch and a turn are told apart by how far a finger went along the line
 * through the two (half the change of their spread) against how far it went
 * around their middle (its arc), both in CSS pixels:
 *
 * - a turn: the arc reached `decisionDistance` and is no shorter than the way
 *   along the line. A hand that turns also drifts in and out, so the even
 *   case is a turn;
 * - a pinch: the way along the line reached `decisionDistance` and is
 *   `pinchLead` times the arc or more;
 * - in between the touch waits, and at `forcedDecisionDistance` the longer of
 *   the two has it.
 *
 * Fingers side by side may also tilt (`TwoFingerTiltGestureMath`), and are a
 * pinch or a turn only while their middle stays behind (a pinch: the spread
 * changed by no less than the middle moved, a turn: the middle moved less than
 * twice the arc). A middle that moved the tilt's activation distance and at
 * least twice the arc is a drag, a tilt if mostly vertical, and one that is no
 * tilt leaves the touch to become a pinch or a turn.
 *
 * A tilt stays a tilt until the fingers lift. A pinch and a turn are a first
 * reading of small movements, so each gives way to the other when the fingers
 * go on to show it was wrong: when all the way they went the other way since
 * they came down is `correctionLead` times the way they went this one, and
 * `correctionDistance` at least.
 *
 * The totals, not the steps, decide the first meaning, because the browser
 * reports the two fingers one after the other: a side-by-side drag looks like
 * a turn for the moment one finger has moved and the other has not.
 */
export class TwoFingerGestureArbiter {
  private currentMode: TwoFingerGestureMode = "undecided";
  /** Whether the touch may still turn out a tilt. */
  private mayTilt: boolean;
  private last: readonly [Vec2, Vec2];
  /** All the way a finger went along the line and around the middle since the touch began, back and forth counted. */
  private radialPath = 0;
  private arcPath = 0;

  constructor(
    private readonly startFirst: Vec2,
    private readonly startSecond: Vec2,
  ) {
    this.mayTilt = TwoFingerTiltGestureMath.touchLayoutAllowsTilt(startFirst, startSecond);
    this.last = [startFirst, startSecond];
  }

  get mode(): TwoFingerGestureMode {
    return this.currentMode;
  }

  /** The fingers are here now, both of them. Which finger is which does not matter. */
  observe(first: Vec2, second: Vec2): void {
    if (this.currentMode === "tilt") {
      return;
    }
    const lastSpread = distance(...this.last);
    const spread = distance(first, second);
    this.radialPath += Math.abs(spread - lastSpread) / 2;
    this.arcPath += (lineTurn(...this.last, first, second) * (spread + lastSpread)) / 4;
    this.last = [first, second];
    if (this.currentMode === "undecided") {
      this.decide(first, second);
    } else if (this.currentMode === "zoom") {
      if (takesOver(this.arcPath, this.radialPath)) this.currentMode = "rotate";
    } else if (takesOver(this.radialPath, this.arcPath)) {
      this.currentMode = "zoom";
    }
  }

  private decide(first: Vec2, second: Vec2): void {
    const startSpread = distance(this.startFirst, this.startSecond);
    const spreadChange = Math.abs(distance(first, second) - startSpread);
    const radial = spreadChange / 2;
    const arc = (lineTurn(this.startFirst, this.startSecond, first, second) * startSpread) / 2;
    const translation: Vec2 = [
      (first[0] + second[0] - this.startFirst[0] - this.startSecond[0]) / 2,
      (first[1] + second[1] - this.startFirst[1] - this.startSecond[1]) / 2,
    ];
    const travel = Math.abs(translation[0]) + Math.abs(translation[1]);
    const isForced = Math.max(radial, arc) >= forcedDecisionDistance;
    const isPinch = isForced ? radial > arc : radial >= decisionDistance && radial >= pinchLead * arc;
    const isTurn = isForced ? !isPinch : arc >= decisionDistance && arc >= radial;
    if (isPinch && (!this.mayTilt || spreadChange >= travel)) {
      this.currentMode = "zoom";
    } else if (isTurn && (!this.mayTilt || travel < 2 * arc)) {
      this.currentMode = "rotate";
    } else if (this.mayTilt && travel >= 2 * arc) {
      const intent = TwoFingerTiltGestureMath.intent(translation);
      if (intent === "tilt") {
        this.currentMode = "tilt";
      } else if (intent === "other") {
        // No tilt is not yet a pinch or a turn: the fingers say which.
        this.mayTilt = false;
        this.decide(first, second);
      }
    }
  }
}

/** Whether the way the fingers went the other way shows that the first reading was wrong. */
function takesOver(other: number, own: number): boolean {
  return other >= correctionDistance && other >= correctionLead * own;
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** How far the line through the fingers turned, in radians from 0 to a quarter turn: a line has no direction. */
function lineTurn(startFirst: Vec2, startSecond: Vec2, first: Vec2, second: Vec2): number {
  const start = Math.atan2(startSecond[1] - startFirst[1], startSecond[0] - startFirst[0]);
  const end = Math.atan2(second[1] - first[1], second[0] - first[0]);
  const turn = end - start;
  const wrapped = Math.abs(turn - Math.PI * Math.round(turn / Math.PI));
  return Number.isFinite(wrapped) ? wrapped : 0;
}
