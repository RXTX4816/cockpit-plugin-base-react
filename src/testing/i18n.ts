type Tree = Record<string, unknown>;

/** Input for {@link checkLocales}. */
export interface CheckLocalesOptions {
  /** Translation trees keyed by locale code. Must contain `en`, the source every other locale is compared with. */
  locales: Record<string, Tree>;
  /** Source text keyed by file name. When given, every literal `t("key")` in it must exist in `en`. */
  sources?: Record<string, string>;
  /** Keys whose text is meant to stay English, per locale code; `"*"` applies to every locale. */
  sameAsEnglish?: Record<string, string[]>;
}

/** Result of {@link checkLocales}. */
export interface LocaleReport {
  /** Bugs: a lost or unknown `{{placeholder}}`, an empty text, a key `en` doesn't have, `t()` with an unknown key. */
  errors: string[];
  /** Unfinished translations: a missing key, or a sentence left in English. */
  warnings: string[];
}

function leaves(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    if (value !== null && typeof value === "object") {
      for (const [k, v] of leaves(value as Tree, `${prefix}${key}.`)) out.set(k, v);
    } else {
      out.set(prefix + key, String(value));
    }
  }
  return out;
}

// Also matches i18next's unescaped `{{- name}}` and formatted `{{name, number}}` forms.
const PLACEHOLDER = /\{\{-?\s*([\w.]+)[^}]*\}\}/g;

const placeholders = (text: string) => new Set([...text.matchAll(PLACEHOLDER)].map(m => m[1]));

/** Splits `items_few` into its base key and plural form, if `en` has `items_other`. */
function pluralOf(key: string, en: Map<string, string>): { other: string; form: string } | undefined {
  const match = /^(.+)_(zero|one|two|few|many|other)$/.exec(key);
  if (!match || !en.has(`${match[1]}_other`)) return undefined;
  return { other: `${match[1]}_other`, form: match[2] };
}

/**
 * Plural forms that stand for a single number in `code`, so their text may spell it out ("One item").
 * German `one` is only 1, but Russian `one` is also 21 and 31, and French `one` is also 0.
 */
function singleNumberForms(code: string, type: Intl.PluralRuleType): Set<string> {
  // i18next uses `_zero` for 0 in every language; the other two may not exist in this one.
  const seen = new Map<string, number>([["zero", 0], ["one", 0], ["two", 0]]);
  let rules: Intl.PluralRules;
  try {
    rules = new Intl.PluralRules(code, { type });
  } catch {
    return new Set(seen.keys()); // not a language tag, so nothing is known about its forms
  }
  for (let n = 0; n <= 200; n++) {
    const form = rules.select(n);
    if (seen.has(form)) seen.set(form, seen.get(form)! + 1);
  }
  return new Set([...seen].filter(([, numbers]) => numbers <= 1).map(([form]) => form));
}

/** Three or more plain words, at least two of them lowercase. Shorter matches are mostly names and technical labels. */
function isSentence(text: string): boolean {
  const words = text
    .replace(PLACEHOLDER, " ")
    .split(/\s+/)
    .map(w => w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, ""))
    .filter(w => /^[A-Za-z][A-Za-z']+$/.test(w));
  return words.length >= 3 && words.filter(w => /^[a-z]/.test(w)).length >= 2;
}

/**
 * Compares every locale with `en` and reports what is wrong, without failing by itself:
 * assert on `errors`, print `warnings`.
 *
 * Plural forms English doesn't have (`_few`, `_many`, …) are accepted, and a form
 * that stands for a single number in its language may leave out `{{count}}`.
 *
 * @example
 * ```ts
 * const { errors, warnings } = checkLocales({ locales });
 * if (warnings.length) console.warn(warnings.join("\n"));
 * expect(errors).toEqual([]);
 * ```
 */
export function checkLocales({ locales, sources = {}, sameAsEnglish = {} }: CheckLocalesOptions): LocaleReport {
  if (!locales.en) throw new Error("checkLocales: no `en` locale given");
  const en = leaves(locales.en);
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const code of Object.keys(locales).filter(c => c !== "en").sort()) {
    const translated = leaves(locales[code]);
    const allowed = new Set([...(sameAsEnglish["*"] ?? []), ...(sameAsEnglish[code] ?? [])]);

    for (const [key, text] of en) {
      if (!translated.has(key)) warnings.push(`${code}: ${key} is missing`);
      else if (translated.get(key) === text && isSentence(text) && !allowed.has(key)) {
        warnings.push(`${code}: ${key} is still in English`);
      }
    }

    const single = { cardinal: singleNumberForms(code, "cardinal"), ordinal: singleNumberForms(code, "ordinal") };
    for (const [key, text] of translated) {
      const plural = pluralOf(key, en);
      const source = en.get(key) ?? (plural && en.get(plural.other));
      if (source === undefined) {
        errors.push(`${code}: ${key} is not in en`);
        continue;
      }
      if (text.trim() === "" && source.trim() !== "") {
        errors.push(`${code}: ${key} is empty`);
        continue;
      }
      const countOptional = plural !== undefined
        && single[plural.other.endsWith("_ordinal_other") ? "ordinal" : "cardinal"].has(plural.form);
      const want = placeholders(source);
      if (plural && placeholders(en.get(plural.other)!).has("count")) want.add("count");
      const got = placeholders(text);
      for (const name of want) {
        if (!got.has(name) && !(countOptional && name === "count")) errors.push(`${code}: ${key} lost {{${name}}}`);
      }
      for (const name of got) {
        if (!want.has(name) && !(plural && name === "count")) errors.push(`${code}: ${key} has unknown {{${name}}}`);
      }
    }
  }

  for (const [file, source] of Object.entries(sources)) {
    // Only a complete literal: t("a.b") or t("a.b", …), not t("a." + b).
    for (const [, , key] of source.matchAll(/\bt\(\s*(["'])([^"'\n]+)\1\s*[,)]/g)) {
      if (![key, `${key}_other`, `${key}_ordinal_other`].some(k => en.has(k))) errors.push(`${file}: t("${key}") is not in en`);
    }
  }

  return { errors, warnings };
}
