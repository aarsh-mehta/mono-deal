import { createDeck } from "../deck.ts";
import { GameEngine } from "../game-engine.ts";
import {
  type Card,
  type GameSettings,
  type GameState,
  type Player,
  CardType,
  PropertyColor,
  SET_SIZE,
} from "../../models/types.ts";

let nextId = 0;
const id = (prefix: string) => `${prefix}_${++nextId}`;

/** Face values of the real deck, so test cards match real signatures. */
const PROPERTY_VALUE: Record<string, number> = {
  [PropertyColor.Brown]: 1,
  [PropertyColor.LightBlue]: 1,
  [PropertyColor.Pink]: 2,
  [PropertyColor.Orange]: 2,
  [PropertyColor.Red]: 3,
  [PropertyColor.Yellow]: 3,
  [PropertyColor.Green]: 4,
  [PropertyColor.DarkBlue]: 4,
  [PropertyColor.Railroad]: 2,
  [PropertyColor.Utility]: 2,
};
const ACTION_VALUE: Partial<Record<CardType, number>> = {
  [CardType.PassGo]: 1,
  [CardType.SlyDeal]: 3,
  [CardType.ForceDeal]: 3,
  [CardType.DealBreaker]: 5,
  [CardType.DebtCollector]: 3,
  [CardType.Birthday]: 2,
  [CardType.JustSayNo]: 4,
  [CardType.DoubleTheRent]: 1,
  [CardType.House]: 3,
  [CardType.Hotel]: 4,
};
const WILD_VALUE: Record<string, number> = {
  "darkBlue,green": 4,
  "green,railroad": 4,
  "railroad,utility": 2,
  "lightBlue,railroad": 4,
  "brown,lightBlue": 1,
  "orange,pink": 2,
  "red,yellow": 3,
};

export const card = {
  money: (value: number): Card => ({ id: id("m"), type: CardType.Money, value }),
  prop: (color: PropertyColor): Card => ({
    id: id("p"),
    type: CardType.Property,
    value: PROPERTY_VALUE[color] ?? 1,
    colors: [color],
    name: color,
  }),
  wild: (colors: PropertyColor[]): Card => ({
    id: id("w"),
    type: CardType.PropertyWildcard,
    value: colors.length > 2 ? 0 : (WILD_VALUE[[...colors].sort().join(",")] ?? 2),
    colors,
  }),
  action: (type: CardType): Card => ({
    id: id("a"),
    type,
    value: ACTION_VALUE[type] ?? 1,
  }),
  rent: (a: PropertyColor, b: PropertyColor): Card => ({
    id: id("r"),
    type: CardType.RentDual,
    value: 1,
    colors: [a, b],
  }),
  rentWild: (): Card => ({
    id: id("rw"),
    type: CardType.RentWild,
    value: 3,
    colors: Object.values(PropertyColor),
  }),
};

/** A complete (or `count`-card) set of one colour on the player's table. */
export function giveSet(
  player: Player,
  color: PropertyColor,
  count: number = SET_SIZE[color],
): Card[] {
  const cards = Array.from({ length: count }, () => card.prop(color));
  player.properties.push({ color, cards, house: null, hotel: null });
  return cards;
}

/** Put money cards of the given values in the player's bank. */
export function bank(player: Player, ...values: number[]): Card[] {
  const cards = values.map((v) => card.money(v));
  player.bank.push(...cards);
  return cards;
}

/**
 * A started game, `players` seats (default 2), with the first seat (`me`) to
 * move and every hand, bank and table emptied so a test builds exactly the
 * position it needs. No turn timer; bots would play instantly.
 */
export function makeTable(
  opts: { players?: number; settings?: Partial<GameSettings> } = {},
): { engine: GameEngine; state: GameState; me: Player; others: Player[] } {
  const engine = new GameEngine();
  const state = engine.createGame("TABLE");
  const count = opts.players ?? 2;
  for (let i = 0; i < count; i++) engine.addPlayer(state, `P${i + 1}`);
  Object.assign(state.settings, opts.settings ?? {});
  engine.startGame(state);
  Object.assign(state.settings, {
    turnTimer: 0,
    botSpeed: "instant",
    ...opts.settings,
  });
  for (const p of state.players) {
    p.hand = [];
    p.bank = [];
    p.properties = [];
  }
  const me = state.players[state.currentPlayerIndex]!;
  me.isBot = true;
  return {
    engine,
    state,
    me,
    others: state.players.filter((p) => p !== me),
  };
}

/** Put a real card where its holder would have it: tables, banks, or (for the bot) the hand. */
export function dealCard(
  p: Player,
  c: Card,
  isMe: boolean,
  rng: () => number,
): void {
  if (c.type === CardType.Property || c.type === CardType.PropertyWildcard) {
    const real = (c.colors ?? []).filter((x) => x !== PropertyColor.Unassigned);
    const color =
      c.type === CardType.Property
        ? c.colors![0]!
        : real[Math.floor(rng() * real.length)]!;
    const open = p.properties.find(
      (s) => s.color === color && s.cards.length < SET_SIZE[color],
    );
    if (open) open.cards.push(c);
    else p.properties.push({ color, cards: [c], house: null, hotel: null });
  } else if (isMe) {
    p.hand.push(c);
  } else if (c.type === CardType.Money || rng() < 0.5) {
    p.bank.push(c);
  } else {
    p.hand.push(c);
  }
}

/**
 * Deal a mid-game position from the real deck(s): every player gets
 * `perPlayer` cards placed by `dealCard`; what is left is the draw pile.
 */
export function dealRandom(
  t: { state: GameState; me: Player },
  rng: () => number,
  perPlayer = 10,
): void {
  const pile = createDeck(t.state.settings.deckCount ?? 1)
    .map((c) => ({ c, k: rng() }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.c);
  for (const p of t.state.players) {
    for (const c of pile.splice(0, perPlayer)) dealCard(p, c, p === t.me, rng);
  }
  t.state.deck = pile;
  t.state.discardPile = [];
}

/** A small seeded random generator, so a failing case can be replayed. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
