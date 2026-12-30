import type { AdDraft, AdDraftObject } from "./draft";

/** ISO 3166 countries people can plan for. Whether Meta accepts one is Meta's answer to give. */
export const PLAN_COUNTRIES =
  "AE AL AM AR AT AU AZ BA BD BE BG BH BO BR CA CH CL CO CR CY CZ DE DK DO DZ EC EE EG ES FI FR GB GE GH GR GT HK HN HR HU ID IE IL IN IS IT JM JO JP KE KR KW KZ LB LK LT LU LV MA MD ME MK MT MX MY NG NI NL NO NZ OM PA PE PH PK PL PR PT PY QA RO RS SA SE SG SI SK SV TH TN TR TT TW TZ UA UG US UY UZ VN ZA".split(" ");

/** Currencies an ad account at Meta can have (developers.facebook.com → Currency codes, read 2026-12-29). */
export const PLAN_CURRENCIES =
  "USD EUR GBP AED ARS AUD BDT BOB BRL CAD CHF CLP CNY COP CRC CZK DKK DZD EGP GTQ HKD HNL HUF IDR ILS INR ISK JPY KES KRW LKR MOP MXN MYR NGN NIO NOK NZD PEN PHP PKR PLN PYG QAR RON SAR SEK SGD THB TRY TWD UAH UYU VND ZAR".split(" ");

/** The number of an ad account, from "123", "act_123" or an address of Ads Manager. */
export function adAccountId(text: string): string | null {
  const t = text.trim();
  return /(?:^|[?&/])act[=_](\d{5,20})(?!\d)/.exec(t)?.[1] ?? /^\d{5,20}$/.exec(t)?.[0] ?? null;
}

/** Something of this plan is, or may be, in Meta: from then on its campaign can't be swapped for another. */
export const draftLocked = (draft: Pick<AdDraft, "status"> | null | undefined, objects: Pick<AdDraftObject, "state">[]): boolean =>
  !!draft && (draft.status === "approved" || draft.status === "created" || objects.some((o) => o.state === "sent" || o.state === "created"));
