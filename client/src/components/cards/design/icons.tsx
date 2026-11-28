// Icons and big building art for the card faces. Paths are copied verbatim
// from `IC`, `HOUSE` and `HOTEL` in docs/design/monodeal_cards.html. The
// presentation attributes repeat what `.mdc .ico` sets in card-design.css so
// an icon still draws as a line icon if it is ever rendered outside a card.

import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function RailIcon() {
  return (
    <Icon>
      <path d="M5 16V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v9H5z" />
      <path d="M5 11h14M8 20l-2 2M16 20l2 2" />
      <circle cx="9" cy="14" r=".8" />
      <circle cx="15" cy="14" r=".8" />
    </Icon>
  );
}

export function BulbIcon() {
  return (
    <Icon>
      <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z" />
    </Icon>
  );
}

export function TapIcon() {
  return (
    <Icon>
      <path d="M3 8h10a3 3 0 0 1 3 3v1M3 8V6h5M16 12h5M18.5 15c0 1.5-1.3 2-1.3 3.2a1.3 1.3 0 0 0 2.6 0c0-1.2-1.3-1.7-1.3-3.2z" />
    </Icon>
  );
}

export function HouseIcon() {
  return (
    <Icon>
      <path d="M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6" />
    </Icon>
  );
}

export function HotelIcon() {
  return (
    <Icon>
      <path d="M5 21V4h14v17M9 8h2M13 8h2M9 12h2M13 12h2M10 21v-4h4v4" />
    </Icon>
  );
}

export function CakeIcon() {
  return (
    <Icon>
      <path d="M4 21h16v-7H4zM4 17.5c2 2 4-2 8 0s6 2 8 0M12 14V9M9 14v-3M15 14v-3M12 6.5v.01M9 8.5v.01M15 8.5v.01" />
    </Icon>
  );
}

export function ArrowIcon() {
  return (
    <Icon>
      <path d="M20 12H4M10 6l-6 6 6 6" />
    </Icon>
  );
}

export function HatIcon() {
  return (
    <Icon>
      <path d="M8 4h8l1 11H7zM7.3 12h9.4" />
      <ellipse cx="12" cy="17" rx="9" ry="3" />
    </Icon>
  );
}

// `c` is the fill (body) colour, `d` the stroke / dark colour.
export function HouseArt({ c, d }: { c: string; d: string }) {
  return (
    <svg className="big" viewBox="0 0 64 52" aria-hidden="true">
      <path
        d="M6 26 32 6l26 20v20H6z"
        fill={c}
        stroke={d}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <path d="M6 26 32 6l26 20" fill="none" stroke="#fff6" strokeWidth={2} />
      <rect x="26" y="32" width="12" height="14" fill={d} opacity=".6" />
    </svg>
  );
}

export function HotelArt({ c, d }: { c: string; d: string }) {
  return (
    <svg className="big" viewBox="0 0 64 52" aria-hidden="true">
      <path
        d="M4 28 32 6l28 22v18H4z"
        fill={c}
        stroke={d}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <path d="M4 28 32 6l28 22" fill="none" stroke="#fff6" strokeWidth={2} />
      <path
        d="M12 32v14M20 32v14M28 32v14M36 32v14M44 32v14M52 32v14"
        stroke={d}
        strokeWidth={1.5}
        opacity=".6"
      />
    </svg>
  );
}
