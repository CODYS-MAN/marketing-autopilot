import { PLAN_COUNTRIES } from "@ma/core";

export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const time = (iso: string) => `${new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
export const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));

export function ago(iso: string): string {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

const names = new Intl.DisplayNames("en", { type: "region" });
export function country(code: string): string {
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export const planCountries = () => PLAN_COUNTRIES.map((code) => ({ code, name: country(code) })).sort((a, b) => a.name.localeCompare(b.name, "en"));
