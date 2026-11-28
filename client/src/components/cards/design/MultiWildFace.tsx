// Multicolour property wildcard face: `multiWild()` in
// docs/design/monodeal_cards.html.

import { useI18n } from "../../../i18n";
import { BAND_BG, RAINBOW } from "./face-helpers";
import { HatIcon } from "./icons";
import { FaceRoot } from "./parts";

function Rainbow() {
  return (
    <div className="rainbow" aria-hidden="true">
      {RAINBOW.map((c) => (
        <i key={c} style={{ background: BAND_BG[c] }} />
      ))}
    </div>
  );
}

export function MultiWildFace({ mini }: { mini: boolean }) {
  const { t } = useI18n();
  return (
    <FaceRoot kind="multi" mini={mini}>
      <div className="inner" />
      <div className="stack">
        <Rainbow />
        <div className="ttl" dir="auto">
          {t.cardFaces.property} {t.cardFaces.wildcard}
        </div>
        <Rainbow />
      </div>
      <div className="hat">
        <HatIcon />
      </div>
      <p dir="auto">{t.cardFaces.anyColor}</p>
    </FaceRoot>
  );
}
