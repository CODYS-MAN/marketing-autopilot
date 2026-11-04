import type { Account } from "@ma/core";
import Link from "next/link";
import { requireBrand } from "@/lib/auth";
import { UploadForm } from "./upload-form";

export default async function UploadPage() {
  const { supabase, user } = await requireBrand();
  const { data: accounts } = await supabase
    .from("accounts")
    .select("id, handle, platform, locale, status")
    .order("handle")
    .returns<Pick<Account, "id" | "handle" | "platform" | "locale" | "status">[]>();

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-lg font-semibold">Upload media</h1>
      <p className="mb-4 text-sm text-zinc-500">
        Upload a finished image, carousel (2–10 items) or video. Claude writes the English master caption, then transcreates it
        for each account&apos;s locale. Every variant waits for your approval in the review queue.
      </p>
      {(accounts ?? []).length === 0 ? (
        <div className="card text-sm">
          Connect an account first on the <Link className="underline" href="/accounts">Accounts</Link> page.
        </div>
      ) : (
        <UploadForm userId={user.id} accounts={accounts ?? []} />
      )}
    </div>
  );
}
