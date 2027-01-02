import { compareFormats, type FormatPost } from "@ma/core";

const fmt = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US"));
/** Below this many pairs, one lucky post decides the result. */
const ENOUGH_PAIRS = 10;

/** Carousel vs Reel: which format gets more views, above all for the same slides. */
export function FormatsCard({ posts }: { posts: FormatPost[] }) {
  const c = compareFormats(posts);
  if (c.carousel.posts === 0 || c.reel.posts === 0) return null;
  const { pairs } = c;
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Carousel or Reel?</h2>
        <p className="text-sm text-zinc-500">Average per Instagram post in this period, without views from ads.</p>
      </div>
      <table className="text-sm">
        <thead>
          <tr className="text-right text-xs text-zinc-500">
            <th className="pr-6 text-left font-medium">Format</th>
            <th className="px-3 font-medium">Posts</th>
            <th className="px-3 font-medium">Views per post</th>
            <th className="px-3 font-medium">Reach per post</th>
          </tr>
        </thead>
        <tbody>
          {(["reel", "carousel"] as const).map((k) => (
            <tr key={k} className="text-right tabular-nums">
              <td className="pr-6 text-left">{k === "reel" ? "Reels" : "Carousels"}</td>
              <td className="px-3">{fmt(c[k].posts)}</td>
              <td className="px-3 font-semibold">{fmt(c[k].views)}</td>
              <td className="px-3">{fmt(c[k].reach)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-zinc-700">
        {pairs.count === 0 ? (
          "No slides have gone out both ways yet. That's the fair comparison, because the content is the same."
        ) : (
          <>
            <b>Same slides, both formats:</b> {fmt(pairs.reelViews)} views as a Reel and {fmt(pairs.carouselViews)} as a carousel. The Reel got
            more views in {pairs.reelWins} of {pairs.count}.{pairs.count < ENOUGH_PAIRS && ` Wait for about ${ENOUGH_PAIRS} before you decide.`}
          </>
        )}
      </p>
    </section>
  );
}
