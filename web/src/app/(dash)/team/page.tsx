import { requireBrand } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { InviteForm, RemoveMemberButton, RevokeInviteButton } from "./forms";

type Member = { user_id: string; email: string; role: "owner" | "editor"; created_at: string };
type Invite = { id: string; email: string; created_at: string };

export default async function TeamPage() {
  const { supabase, user, brand } = await requireBrand();
  const { data: members } = await supabase
    .from("brand_members")
    .select("user_id, email, role, created_at")
    .eq("brand_id", brand.id)
    .order("created_at")
    .returns<Member[]>();
  const { data: invites } = await supabase
    .from("brand_invites")
    .select("id, email, created_at")
    .eq("brand_id", brand.id)
    .is("accepted_at", null)
    .order("created_at")
    .returns<Invite[]>();
  const isOwner = (members ?? []).some((m) => m.user_id === user.id && m.role === "owner");
  const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Team</h1>
        <p className="text-sm text-zinc-500">
          Everyone here shares the {brand.name} workspace: brand kit, accounts, playbooks, review queue and calendar. Editors can
          do everything except manage the team.
        </p>
      </div>

      <div className="card divide-y divide-zinc-100 p-0">
        {(members ?? []).map((m) => (
          <div key={m.user_id} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {m.email || "(no email)"} {m.user_id === user.id && <span className="text-xs text-zinc-500">(you)</span>}
              </div>
              <div className="text-xs text-zinc-500">
                {m.role} · joined {day(m.created_at)}
              </div>
            </div>
            {isOwner && m.user_id !== user.id && <RemoveMemberButton userId={m.user_id} />}
          </div>
        ))}
        {(invites ?? []).map((i) => (
          <div key={i.id} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{i.email}</div>
              <div className="text-xs text-zinc-500">invited {day(i.created_at)} · joins the first time they sign in</div>
            </div>
            {isOwner && <RevokeInviteButton id={i.id} />}
          </div>
        ))}
      </div>

      {isOwner ? (
        <div className="card space-y-2">
          <InviteForm />
          <p className="help">
            No email is sent. Send them {serverEnv.appUrl()} and ask them to sign in with the invited address; they get a
            magic link and join this workspace.
          </p>
        </div>
      ) : (
        <p className="text-sm text-zinc-500">Only the workspace owner can invite or remove people.</p>
      )}
    </div>
  );
}
