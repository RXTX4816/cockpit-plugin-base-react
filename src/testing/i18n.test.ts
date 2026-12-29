import { describe, it, expect } from "vitest";
import { checkLocales } from "./i18n";

const clean = { errors: [], warnings: [] };

describe("checkLocales", () => {
  it("accepts a complete translation", () => {
    const locales = { en: { a: { hi: "Hello {{name}}" } }, de: { a: { hi: "Hallo {{ name }}" } } };
    expect(checkLocales({ locales })).toEqual(clean);
  });

  it("needs en to compare with", () => {
    expect(() => checkLocales({ locales: { de: {} } })).toThrow("no `en` locale");
  });

  it("reports a misspelled placeholder as lost and unknown", () => {
    const locales = { en: { hi: "Hello {{name}}" }, de: { hi: "Hallo {{nmae}}" } };
    expect(checkLocales({ locales })).toEqual({
      errors: ["de: hi lost {{name}}", "de: hi has unknown {{nmae}}"],
      warnings: [],
    });
  });

  it("sees placeholders with a format or without escaping", () => {
    const locales = { en: { size: "{{- path}}: {{size, number}}" }, de: { size: "Pfad" } };
    expect(checkLocales({ locales }).errors).toEqual(["de: size lost {{path}}", "de: size lost {{size}}"]);
  });

  it("reports a key en doesn't have", () => {
    const locales = { en: { a: "A" }, de: { a: "Ah", b: "B", c_few: "C" } };
    expect(checkLocales({ locales }).errors).toEqual(["de: b is not in en", "de: c_few is not in en"]);
  });

  it("only warns about a missing key", () => {
    expect(checkLocales({ locales: { en: { a: "A" }, de: {} } })).toEqual({ errors: [], warnings: ["de: a is missing"] });
  });

  it("reports an empty translation, which i18next would show as blank", () => {
    const locales = { en: { a: "A", b: "" }, de: { a: " ", b: "" } };
    expect(checkLocales({ locales }).errors).toEqual(["de: a is empty"]);
  });

  it("accepts ordinal plurals", () => {
    const en = { place_ordinal_one: "{{count}}st", place_ordinal_other: "{{count}}th" };
    const uk = { place_ordinal_one: "{{count}}", place_ordinal_few: "{{count}}", place_ordinal_other: "{{count}}" };
    const sources = { "App.tsx": `t("place", { count, ordinal: true })` };
    expect(checkLocales({ locales: { en, uk }, sources })).toEqual(clean);
  });

  describe("plurals", () => {
    const en = { items_one: "{{count}} item", items_other: "{{count}} items" };

    it("accepts forms English doesn't have, and a singular without the number", () => {
      const pl = { items_one: "Jeden element", items_few: "{{count}} elementy", items_many: "{{count}} elementów", items_other: "{{count}} elementu" };
      expect(checkLocales({ locales: { en, pl } })).toEqual(clean);
    });

    it("still needs the number in the other forms", () => {
      const pl = { items_one: "Jeden element", items_few: "elementy", items_other: "{{count}} elementu" };
      expect(checkLocales({ locales: { en, pl } }).errors).toEqual(["pl: items_few lost {{count}}"]);
    });
  });

  it("needs the number where a singular form covers several numbers", () => {
    const en = { items_one: "One item", items_other: "{{count}} items" };
    const own = { items_one: "x", items_other: "{{count}} x" };
    const locales = { en, de: own, ru: own, fr: own, xx_bad: own };
    expect(checkLocales({ locales }).errors).toEqual(["fr: items_one lost {{count}}", "ru: items_one lost {{count}}"]);
  });

  describe("text identical to English", () => {
    const en = { save: "Could not save the file", layout: "Layout: {{layout}}", version: "{{runtime}} Compose: {{version}}" };

    it("warns about sentences, not short labels", () => {
      expect(checkLocales({ locales: { en, de: en } })).toEqual({
        errors: [],
        warnings: ["de: save is still in English"],
      });
    });

    it("can be allowed for one locale or for all", () => {
      const locales = { en, de: en, sv: en };
      expect(checkLocales({ locales, sameAsEnglish: { de: ["save"] } }).warnings).toEqual(["sv: save is still in English"]);
      expect(checkLocales({ locales, sameAsEnglish: { "*": ["save"] } }).warnings).toEqual([]);
    });

    it("does not hide a lost placeholder", () => {
      const locales = { en: { a: "Layout: {{layout}}" }, de: { a: "Layout" } };
      expect(checkLocales({ locales, sameAsEnglish: { de: ["a"] } }).errors).toEqual(["de: a lost {{layout}}"]);
    });
  });

  it("reports t() calls with an unknown literal key", () => {
    const sources = {
      "App.tsx": `t("known"); t("items", { count }); t('typo'); t("dyn." + x); t(\`dyn.\${x}\`); split("no");`,
    };
    const locales = { en: { known: "Known", items_one: "One", items_other: "{{count}}" } };
    expect(checkLocales({ locales, sources }).errors).toEqual(['App.tsx: t("typo") is not in en']);
  });
});
