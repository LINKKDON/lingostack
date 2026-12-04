// The Hy endpoint's own language codes, which are not BCP-47 tags: it has a
// single `zh-TR` for Traditional Chinese and no `zh-TW`/`zh-Hant`, and it
// spells Filipino `fil`. The plugin's language layer speaks Doubao tags, so
// every request is mapped here and never passed through unmapped.

/** Codes the upstream `/api/v1/translate` accepts (38, from the reference client). */
export const HY_LANGS = Object.freeze([
  "zh", "zh-TR", "yue", "en", "ja", "ko", "fr", "de", "es", "pt", "ru", "ar",
  "it", "th", "tr", "vi", "ms", "id", "fil", "hi", "pl", "cs", "nl", "km",
  "my", "fa", "gu", "ur", "te", "mr", "he", "bn", "ta", "uk", "bo", "kk",
  "mn", "ug",
]);

const HY_LANG_SET = new Set(HY_LANGS);
/** Lower-case code → canonical spelling, so `zh-tr` and `ZH-TR` both land on `zh-TR`. */
const HY_LANG_CANON = new Map(HY_LANGS.map((code) => [code.toLowerCase(), code]));

/** Chinese names for the 38 codes, for the "unsupported language" message. */
const HY_LANG_NAMES = Object.freeze({
  zh: "简体中文",
  "zh-TR": "繁体中文",
  yue: "粤语",
  en: "英语",
  ja: "日语",
  ko: "韩语",
  fr: "法语",
  de: "德语",
  es: "西班牙语",
  pt: "葡萄牙语",
  ru: "俄语",
  ar: "阿拉伯语",
  it: "意大利语",
  th: "泰语",
  tr: "土耳其语",
  vi: "越南语",
  ms: "马来语",
  id: "印尼语",
  fil: "菲律宾语",
  hi: "印地语",
  pl: "波兰语",
  cs: "捷克语",
  nl: "荷兰语",
  km: "高棉语",
  my: "缅甸语",
  fa: "波斯语",
  gu: "古吉拉特语",
  ur: "乌尔都语",
  te: "泰卢固语",
  mr: "马拉地语",
  he: "希伯来语",
  bn: "孟加拉语",
  ta: "泰米尔语",
  uk: "乌克兰语",
  bo: "藏语",
  kk: "哈萨克语",
  mn: "蒙古语",
  ug: "维吾尔语",
});

/** Region/legacy tags that map onto a Hy code instead of a base-code guess. */
const ALIASES = Object.freeze({
  "zh-cn": "zh",
  "zh-hans": "zh",
  "zh-sg": "zh",
  "zh-tw": "zh-TR",
  "zh-hant": "zh-TR",
  "zh-hk": "zh-TR",
  "zh-mo": "zh-TR",
  "pt-br": "pt",
  "pt-pt": "pt",
  "es-es": "es",
  "es-mx": "es",
  "en-us": "en",
  "en-gb": "en",
  in: "id",
  tl: "fil",
});

/**
 * Map a plugin language tag (`en`, `zh-Hant`, `pt-BR`, `es-ES`, …) to an
 * upstream code. Returns `null` when Hy has no code for it — the caller turns
 * that into a 400 that lists what is supported, rather than sending a tag the
 * endpoint will reject.
 */
export function toHyLang(tag) {
  const raw = String(tag ?? "").trim();
  if (!raw) return null;
  if (HY_LANG_SET.has(raw)) return raw;
  const lower = raw.toLowerCase();
  const canonical = HY_LANG_CANON.get(lower);
  if (canonical) return canonical;
  if (Object.hasOwn(ALIASES, lower)) return ALIASES[lower];
  const base = lower.split("-")[0];
  if (Object.hasOwn(ALIASES, base)) return ALIASES[base];
  return HY_LANG_CANON.get(base) ?? null;
}

/** `zh（简体中文）`-style list for error messages. */
export function hyLanguageList() {
  return HY_LANGS.map((code) => `${code}（${HY_LANG_NAMES[code]}）`).join("、");
}
