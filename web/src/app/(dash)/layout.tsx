import Link from "next/link";
import { requireUser } from "@/lib/auth";

const NAV = [
  { href: "/review", label: "Review queue" },
  { href: "/playbooks", label: "Playbooks" },
  { href: "/audiences", label: "Audiences" },
  { href: "/upload", label: "Upload" },
  { href: "/calendar", label: "Calendar" },
  { href: "/stats", label: "Stats" },
  { href: "/ads", label: "Ads" },
  { href: "/blog", label: "Blog" },
  { href: "/ugc", label: "UGC" },
  { href: "/accounts", label: "Accounts" },
  { href: "/brand", label: "Brand kit" },
  { href: "/team", label: "Team" },
];

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user } = await requireUser();
  const { data: broken } = await supabase
    .from("accounts")
    .select("id, handle, status")
    .in("status", ["needs_reauth", "error"]);

  return (
    <div className="min-h-screen">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center gap-6 px-4 py-3">
          <Link href="/review" className="font-semibold">
            Marketing Autopilot
          </Link>
          <nav className="flex flex-wrap gap-4 text-sm text-zinc-600">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className="hover:text-zinc-900">
                {n.label}
              </Link>
            ))}
          </nav>
          <form action="/auth/signout" method="post" className="ml-auto flex items-center gap-3 text-sm text-zinc-500">
            <span className="hidden sm:inline">{user.email}</span>
            <button className="btn">Sign out</button>
          </form>
        </div>
      </header>
      {broken && broken.length > 0 && (
        <div className="border-b border-amber-200 bg-amber-50">
          <div className="mx-auto max-w-7xl px-4 py-2 text-sm text-amber-900">
            {broken.length === 1 ? "An account needs attention" : `${broken.length} accounts need attention`}:{" "}
            {broken.map((a) => `@${a.handle}`).join(", ")} —{" "}
            <Link href="/accounts" className="underline">
              reconnect on the Accounts page
            </Link>
            . Posts to these accounts will fail until then.
          </div>
        </div>
      )}
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  );
}
