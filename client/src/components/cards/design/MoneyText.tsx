// Money amount as printed on the cards: struck-through M, the number, and a
// small trailing M. Mirrors `M()` in docs/design/monodeal_cards.html, which
// shrinks two-digit amounts (10M) so they fit the badge and circle.
export function Mm({ v }: { v: number }) {
  return (
    <span className="mm" style={v >= 10 ? { fontSize: ".82em" } : undefined}>
      <s>M</s>
      {v}
      <small>M</small>
    </span>
  );
}
