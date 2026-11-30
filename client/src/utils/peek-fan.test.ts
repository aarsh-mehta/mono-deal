import { describe, expect, test } from "bun:test";
import { MIN_OVERLAP, MIN_STEP, SIDE_MARGIN, fanX, fanZ, peekFan } from "./peek-fan";

const CARD_W = 96;
const CARD_H = 162;

/** The stretch of each card that no card above it covers, in layout px. */
function exposed(n: number, railW: number, peek: number | null): number[] {
  const fan = peekFan({ n, railW, cardWidth: CARD_W, cardHeight: CARD_H });
  const cards = Array.from({ length: n }, (_, i) => ({
    i,
    l: fanX(fan, i, peek) - CARD_W / 2,
    r: fanX(fan, i, peek) + CARD_W / 2,
    z: fanZ(fan, i, peek),
  }));
  return cards.map((c) => {
    // Sweep the card's span in 0.5px steps, counting where it is on top.
    let width = 0;
    for (let x = c.l; x < c.r; x += 0.5) {
      const covered = cards.some((o) => o.i !== c.i && o.z > c.z && x >= o.l && x < o.r);
      if (!covered) width += 0.5;
    }
    return width;
  });
}

const RAILS = [300, 360, 420, 560, 640, 760, 1000];
const SIZES = [1, 2, 3, 5, 7, 10, 12, 15, 18, 24];

describe("peekFan", () => {
  test("a hand that has room fits the rail, resting and peeked at either end", () => {
    for (const railW of RAILS) {
      for (const n of SIZES) {
        const fan = peekFan({ n, railW, cardWidth: CARD_W, cardHeight: CARD_H });
        // Below the minimum overlap the fan cannot shrink further; that is the
        // only reason it may overflow.
        if (fan.overlap <= MIN_OVERLAP) continue;
        for (const peek of [null, 0, n - 1, Math.floor(n / 2)]) {
          for (let i = 0; i < n; i++) {
            const x = fanX(fan, i, peek);
            // The outer cards' top corners swing out with their tilt.
            const reach = CARD_W / 2 + (i === 0 || i === n - 1 ? fan.swing : 0);
            expect(Math.abs(x) + reach).toBeLessThanOrEqual(railW / 2 - SIDE_MARGIN + 0.01);
          }
        }
      }
    }
  });

  test("every card keeps a strip on top to touch, whichever is peeked", () => {
    for (const railW of RAILS) {
      for (const n of SIZES) {
        const fan = peekFan({ n, railW, cardWidth: CARD_W, cardHeight: CARD_H });
        const need = Math.min(fan.overlap, MIN_STEP) - 0.5;
        for (const peek of [null, ...Array.from({ length: n }, (_, i) => i)]) {
          exposed(n, railW, peek).forEach((w, i) => {
            if (w < need) {
              throw new Error(
                `n=${n} rail=${railW} peek=${peek}: card ${i} has ${w}px on top, needs ${need}`,
              );
            }
          });
        }
      }
    }
  });

  test("a small hand keeps its familiar spacing and its stacking order", () => {
    const fan = peekFan({ n: 3, railW: 600, cardWidth: CARD_W, cardHeight: CARD_H });
    expect(fan.overlap).toBe(56);
    expect(fan.tiltStep).toBe(1.6);
    expect(fan.stackTowardPeek).toBe(false);
    // Cards to the right of the peek stay above their left-hand neighbours.
    expect(fanZ(fan, 2, 0)).toBeGreaterThan(fanZ(fan, 1, 0));
  });

  test("a dense hand stacks toward the peek on its right", () => {
    const fan = peekFan({ n: 14, railW: 420, cardWidth: CARD_W, cardHeight: CARD_H });
    expect(fan.stackTowardPeek).toBe(true);
    expect(fanZ(fan, 5, 4)).toBeGreaterThan(fanZ(fan, 6, 4));
    expect(fanZ(fan, 4, 4)).toBe(100);
  });
});
