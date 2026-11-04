/** Locales offered in the UI. Any BCP-47 tag works in the DB. */
export const COMMON_LOCALES = [
  "en-US", "en-GB", "es-ES", "es-MX", "pt-BR", "pt-PT", "fr-FR", "de-DE", "it-IT",
  "nl-NL", "pl-PL", "uk-UA", "ru-RU", "tr-TR", "ja-JP", "ko-KR", "zh-CN", "zh-TW",
  "id-ID", "vi-VN", "th-TH", "hi-IN", "ar-SA",
] as const;

/** The English master is used as-is for these locales (no transcreation call). */
export function isMasterLocale(locale: string): boolean {
  const l = locale.toLowerCase();
  return l === "en" || l === "en-us";
}
