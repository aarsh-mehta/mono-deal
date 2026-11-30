import { describe, expect, test } from "bun:test";
import { ar } from "./ar";
import { bn } from "./bn";
import { de } from "./de";
import { en } from "./en";
import { es } from "./es";
import { fil } from "./fil";
import { fr } from "./fr";
import { hi } from "./hi";
import { id } from "./id";
import { mr } from "./mr";
import { ptBR } from "./pt-BR";
import { ta } from "./ta";
import { te } from "./te";
import { ur } from "./ur";
import { vi } from "./vi";

const locales = { ar, bn, de, en, es, fil, fr, hi, id, mr, ptBR, ta, te, ur, vi };
const KEYS = ["title", "open", "close", "placeholder", "send", "empty", "tooFast"] as const;

describe("chat labels", () => {
  test("every locale has every label, non-empty", () => {
    for (const [name, t] of Object.entries(locales)) {
      for (const key of KEYS) {
        const label = (t as { chat?: Record<string, string> }).chat?.[key];
        expect(typeof label, `${name}.chat.${key}`).toBe("string");
        expect(label!.trim().length, `${name}.chat.${key}`).toBeGreaterThan(0);
      }
    }
  });

  test("no other locale copies the English placeholder or send label", () => {
    for (const [name, t] of Object.entries(locales)) {
      if (name === "en") continue;
      expect(t.chat.placeholder, `${name}.chat.placeholder`).not.toBe(en.chat.placeholder);
      expect(t.chat.send, `${name}.chat.send`).not.toBe(en.chat.send);
    }
  });
});
