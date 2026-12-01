import { Spinner } from "@/components/spinner";

/** Shown right away when you open another dashboard page, until that page is ready. */
export default function Loading() {
  return (
    <div className="flex items-center gap-2 py-16 text-sm text-zinc-500" role="status">
      <Spinner className="size-5" />
      Loading…
    </div>
  );
}
