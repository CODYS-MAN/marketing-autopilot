/** The first characters of a text. Half an emoji at the end is dropped: Claude and the database both refuse it. */
export const cut = (s: string, chars: number) => s.slice(0, chars).replace(/\p{Surrogate}/gu, "");
