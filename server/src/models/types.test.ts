import { describe, it, expect } from "bun:test";
import {
  type Card,
  CardType,
  DEFAULT_SETTINGS,
  bankTotal,
  sanitizeSettings,
} from "./types.ts";

describe("sanitizeSettings moneyGoal", () => {
  it("snaps a goal of 1-9 up to the 10M floor", () => {
    expect(sanitizeSettings({ moneyGoal: 3 }).moneyGoal).toBe(10);
    expect(sanitizeSettings({ moneyGoal: 1 }).moneyGoal).toBe(10);
    expect(sanitizeSettings({ moneyGoal: 9 }).moneyGoal).toBe(10);
  });

  it("keeps 0 as off", () => {
    expect(sanitizeSettings({ moneyGoal: 0 }).moneyGoal).toBe(0);
  });

  it("keeps values inside 10-150", () => {
    expect(sanitizeSettings({ moneyGoal: 10 }).moneyGoal).toBe(10);
    expect(sanitizeSettings({ moneyGoal: 57 }).moneyGoal).toBe(57);
    expect(sanitizeSettings({ moneyGoal: 150 }).moneyGoal).toBe(150);
  });

  it("clamps a huge goal to 150", () => {
    expect(sanitizeSettings({ moneyGoal: 1e9 }).moneyGoal).toBe(150);
  });

  it("treats a negative goal as off", () => {
    expect(sanitizeSettings({ moneyGoal: -5 }).moneyGoal).toBe(0);
  });

  it("leaves the key absent for a non-numeric goal", () => {
    expect("moneyGoal" in sanitizeSettings({ moneyGoal: "x" })).toBe(false);
    expect("moneyGoal" in sanitizeSettings({ moneyGoal: NaN })).toBe(false);
    expect("moneyGoal" in sanitizeSettings({})).toBe(false);
  });

  it("defaults to off", () => {
    expect(DEFAULT_SETTINGS.moneyGoal).toBe(0);
  });
});

describe("sanitizeSettings deckCount", () => {
  it("clamps a huge count to 4", () => {
    expect(sanitizeSettings({ deckCount: 99 }).deckCount).toBe(4);
  });

  it("clamps zero and negatives to 1", () => {
    expect(sanitizeSettings({ deckCount: 0 }).deckCount).toBe(1);
    expect(sanitizeSettings({ deckCount: -3 }).deckCount).toBe(1);
  });

  it("rounds a fractional count", () => {
    expect(sanitizeSettings({ deckCount: 2.6 }).deckCount).toBe(3);
  });

  it("keeps values inside 1-4", () => {
    for (const n of [1, 2, 3, 4]) {
      expect(sanitizeSettings({ deckCount: n }).deckCount).toBe(n);
    }
  });

  it("leaves the key absent for a non-numeric count", () => {
    expect("deckCount" in sanitizeSettings({ deckCount: "2" })).toBe(false);
    expect("deckCount" in sanitizeSettings({ deckCount: NaN })).toBe(false);
    expect("deckCount" in sanitizeSettings({})).toBe(false);
  });

  it("defaults to one deck", () => {
    expect(DEFAULT_SETTINGS.deckCount).toBe(1);
  });
});

describe("bankTotal", () => {
  const money = (id: string, value: number): Card => ({
    id,
    type: CardType.Money,
    value,
  });

  it("is 0 for an empty bank", () => {
    expect(bankTotal({ bank: [] })).toBe(0);
  });

  it("sums the face value of every banked card", () => {
    const bank = [
      money("a", 1),
      money("b", 5),
      { id: "c", type: CardType.Hotel, value: 4 },
    ];
    expect(bankTotal({ bank })).toBe(10);
  });
});
