import Link from "next/link";

const TABS = [
  { href: "/blog", label: "Articles" },
  { href: "/blog/settings", label: "Settings" },
];

export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Blog</h1>
          <p className="max-w-3xl text-sm text-zinc-500">
            Claude finds what people search for and writes an article on your schedule. Nothing goes public until you approve it.
          </p>
        </div>
        <nav className="flex gap-1 rounded-lg border border-zinc-200 bg-white p-1 text-sm">
          {TABS.map((t) => (
            <Link key={t.href} href={t.href} className="rounded-md px-3 py-1 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900">
              {t.label}
            </Link>
          ))}
        </nav>
      </div>
      {children}
    </div>
  );
}
