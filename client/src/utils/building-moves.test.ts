import { describe, expect, it } from "bun:test";
import {
  CardType,
  PropertyColor,
  type Card,
  type ClientPlayer,
  type PropertySet,
  type TurnState,
} from "../types/game.ts";
import {
  buildingMoveProblem,
  buildingMovesLeft,
  buildingStackCost,
  canLiftStack,
  movesProblem,
} from "./building-moves.ts";
import { actionRef, myWildcardAssignment } from "./turn-state.ts";

const house: Card = { id: "house", type: CardType.House, value: 3 };
const hotel: Card = { id: "hotel", type: CardType.Hotel, value: 4 };
const prop = (color: PropertyColor, n: number): Card => ({
  id: `${color}${n}`,
  type: CardType.Property,
  value: 1,
  colors: [color],
});

function set(
  color: PropertyColor,
  size: number,
  b: { house?: boolean; hotel?: boolean } = {},
): PropertySet {
  return {
    color,
    cards: Array.from({ length: size }, (_, i) => prop(color, i)),
    house: b.house ? { ...house, id: `${color}-house` } : null,
    hotel: b.hotel ? { ...hotel, id: `${color}-hotel` } : null,
  };
}

function turn(over: Partial<TurnState> = {}): TurnState {
  return {
    playerId: "me",
    cardsPlayed: 0,
    phase: "play",
    pendingAction: null,
    pendingWildcardAssignment: null,
    rentMultiplier: 1,
    expiresAt: null,
    pausedTimeLeft: null,
    ...over,
  };
}

const settings = { movesPerTurn: 3, requireHouseBeforeHotel: true };
const me = (properties: PropertySet[]) => ({ properties }) as ClientPlayer;
const toGreen = { kind: "set", color: PropertyColor.Green } as const;

describe("what moving a stack costs", () => {
  it("is one move per building", () => {
    expect(buildingStackCost(set(PropertyColor.Red, 3, { house: true }))).toBe(1);
    expect(buildingStackCost(set(PropertyColor.Red, 3, { hotel: true }))).toBe(1);
    expect(buildingStackCost(set(PropertyColor.Red, 3, { house: true, hotel: true }))).toBe(2);
    expect(buildingStackCost(set(PropertyColor.Red, 3))).toBe(0);
  });

  it("can only be lifted when the turn can pay for it", () => {
    const both = set(PropertyColor.Red, 3, { house: true, hotel: true });
    const lone = set(PropertyColor.Red, 3, { house: true });
    expect(canLiftStack(both, 3)).toBe(true);
    expect(canLiftStack(both, 2)).toBe(true);
    expect(canLiftStack(both, 1)).toBe(false);
    expect(canLiftStack(lone, 1)).toBe(true);
    expect(canLiftStack(lone, 0)).toBe(false);
    expect(canLiftStack(set(PropertyColor.Red, 3), 3)).toBe(false);
  });

  it("is spent from what is left of the turn, and only on your own turn", () => {
    expect(buildingMovesLeft(settings, turn({ cardsPlayed: 1 }), "me")).toBe(2);
    expect(buildingMovesLeft(settings, turn({ cardsPlayed: 3 }), "me")).toBe(0);
    expect(buildingMovesLeft(settings, turn(), "somebody-else")).toBe(0);
    expect(buildingMovesLeft(settings, null, "me")).toBe(0);
    expect(buildingMovesLeft(settings, turn({ phase: "actionPending" }), "me")).toBe(0);
  });

  it("says why it cannot be paid", () => {
    expect(movesProblem(2, 2)).toBeNull();
    expect(movesProblem(1, 1)).toBeNull();
    expect(movesProblem(2, 1)).toBe(
      "Moving a house and a hotel together takes 2 moves and you have 1 left",
    );
    expect(movesProblem(1, 0)).toBe("You have no moves left this turn");
  });
});

describe("where a stack may go", () => {
  const stack = set(PropertyColor.Red, 3, { house: true, hotel: true });

  it("refuses a stack that needs 2 moves with only 1 left, wherever it is headed", () => {
    const player = me([stack, set(PropertyColor.Green, 3)]);
    const t = turn({ cardsPlayed: 2 });
    expect(
      buildingMoveProblem(player, settings, t, "me", "red-house", toGreen),
    ).toContain("takes 2 moves and you have 1 left");
    expect(
      buildingMoveProblem(player, settings, t, "me", "red-hotel", { kind: "bank" }),
    ).toContain("takes 2 moves");
  });

  it("allows it with 2 left, to a set or the bank", () => {
    const player = me([stack, set(PropertyColor.Green, 3)]);
    const t = turn({ cardsPlayed: 1 });
    expect(buildingMoveProblem(player, settings, t, "me", "red-house", toGreen)).toBeNull();
    expect(
      buildingMoveProblem(player, settings, t, "me", "red-hotel", { kind: "bank" }),
    ).toBeNull();
  });

  it("refuses what the server refuses: an incomplete set, a taken slot, a railroad, the same set", () => {
    const lone = set(PropertyColor.Red, 3, { house: true });
    const player = me([
      lone,
      set(PropertyColor.Green, 2),
      set(PropertyColor.DarkBlue, 2, { house: true }),
      set(PropertyColor.Railroad, 4),
    ]);
    const t = turn();
    const problem = (to: Parameters<typeof buildingMoveProblem>[5]) =>
      buildingMoveProblem(player, settings, t, "me", "red-house", to);
    expect(problem(toGreen)).toBe("Set is not complete");
    expect(problem({ kind: "set", color: PropertyColor.DarkBlue })).toBe(
      "Set already has a house",
    );
    expect(problem({ kind: "set", color: PropertyColor.Railroad })).toBe(
      "Houses and hotels cannot go on Railroad, Utility or rainbow sets",
    );
    expect(problem({ kind: "set", color: PropertyColor.Red })).toBe("Already on that set");
    expect(problem({ kind: "bank" })).toBeNull();
  });

  it("refuses off your turn and while the table waits on an answer", () => {
    const player = me([stack, set(PropertyColor.Green, 3)]);
    expect(
      buildingMoveProblem(player, settings, turn({ playerId: "you" }), "me", "red-house", toGreen),
    ).toBe("Not your turn");
    expect(
      buildingMoveProblem(player, settings, turn({ phase: "actionPending" }), "me", "red-house", toGreen),
    ).toBe("Must resolve pending action first");
  });

  it("refuses a card that is not a building on your table", () => {
    expect(
      buildingMoveProblem(me([stack]), settings, turn(), "me", "nope", { kind: "bank" }),
    ).toBe("Card is not a house or hotel on your table");
  });
});

describe("who is asked to place a received wildcard", () => {
  const mine = { playerId: "me", cardId: "w-me", availableColors: [PropertyColor.Red] };
  const theirs = { playerId: "you", cardId: "w-you", availableColors: [PropertyColor.Red] };

  it("is the first one that is yours, wherever it is in the queue", () => {
    const queue = { pendingWildcardAssignments: [theirs, mine], pendingWildcardAssignment: theirs };
    expect(myWildcardAssignment(queue, "me")).toBe(mine);
    expect(myWildcardAssignment(queue, "you")).toBe(theirs);
    expect(myWildcardAssignment(queue, "third")).toBeNull();
  });

  it("falls back to the single assignment of a state from before there was a queue", () => {
    const old = { pendingWildcardAssignments: undefined, pendingWildcardAssignment: mine };
    expect(myWildcardAssignment(old, "me")).toBe(mine);
    expect(myWildcardAssignment(old, "you")).toBeNull();
  });

  it("is nothing when nothing is pending", () => {
    expect(myWildcardAssignment(null, "me")).toBeNull();
    expect(
      myWildcardAssignment({ pendingWildcardAssignments: [], pendingWildcardAssignment: null }, "me"),
    ).toBeNull();
  });
});

describe("what a reply says it answers", () => {
  it("carries the action and how deep its Just Say No chain was", () => {
    const action = {
      id: "a1",
      type: "rent" as const,
      sourcePlayerId: "s",
      targetPlayerIds: ["t"],
      respondedPlayerIds: [],
      justSayNoChain: { targetPlayerId: "t", initiatorTargetId: "t", depth: 1 },
    };
    expect(actionRef(action)).toEqual({ actionId: "a1", chainDepth: 1 });
    expect(actionRef({ ...action, justSayNoChain: undefined })).toEqual({
      actionId: "a1",
      chainDepth: 0,
    });
    expect(actionRef({ ...action, id: undefined })).toEqual({ chainDepth: 1 });
  });
});
