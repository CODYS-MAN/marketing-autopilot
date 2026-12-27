export default function AdsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Ads</h1>
        <p className="max-w-3xl text-sm text-zinc-500">Your competitors, the ads they show, and what those ads have in common.</p>
      </div>
      {children}
    </div>
  );
}
