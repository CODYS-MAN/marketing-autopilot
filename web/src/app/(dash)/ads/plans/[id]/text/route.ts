import { type AdDraft, type AdDraftObject, type AdPlan, planDocument } from "@ma/core";
import { requireBrand } from "@/lib/auth";

/** The whole plan as one Markdown file, to keep or to send to someone. */
export async function GET(_request: Request, { params }: RouteContext<"/ads/plans/[id]/text">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const { supabase, brand } = await requireBrand();
  const [plan, draft, objects] = await Promise.all([
    supabase.from("ad_plans").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<AdPlan>(),
    supabase.from("ad_drafts").select("*").eq("plan_id", id).maybeSingle<AdDraft>(),
    supabase.from("ad_draft_objects").select("*").eq("plan_id", id).returns<AdDraftObject[]>(),
  ]);
  const error = plan.error ?? draft.error ?? objects.error;
  if (error) return new Response("The plan couldn't be loaded. Try again.", { status: 500 });
  if (!plan.data) return new Response("Not found", { status: 404 });
  return new Response(planDocument({ brand: brand.name, plan: plan.data, draft: draft.data, objects: objects.data ?? [] }), {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${plan.data.kind === "ads" ? "ad-ideas" : "ad-plan"}-${plan.data.market.toLowerCase()}-${plan.data.created_at.slice(0, 10)}.md"`,
      "cache-control": "private, no-store",
    },
  });
}
