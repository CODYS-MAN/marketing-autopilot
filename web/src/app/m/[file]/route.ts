import { verifyMediaToken } from "@ma/core/media-token";
import { serverEnv } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Public, signed media links for TikTok photo posts: /m/<token>.<ext>. TikTok only pulls photos
 * from a URL prefix verified for the TikTok app, and it rejects redirects, so the bytes are
 * streamed from the private `media` bucket here. Tokens are HMAC-signed and expire after 2 hours;
 * anything else is a 404. The same prefix serves TikTok's verification file.
 */
export async function GET(_request: Request, ctx: RouteContext<"/m/[file]">) {
  const { file } = await ctx.params;
  const verifyName = serverEnv.tiktokVerifyFile();
  if (verifyName && file === verifyName) {
    return new Response(serverEnv.tiktokVerifyContent(), { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const token = file.replace(/\.[a-z0-9]+$/i, "");
  const path = verifyMediaToken(token, serverEnv.mediaProxySecret());
  if (!path) return new Response("Not found", { status: 404 });
  const { data, error } = await createAdminClient().storage.from("media").download(path);
  if (error || !data) return new Response("Not found", { status: 404 });
  return new Response(data.stream(), {
    headers: {
      "content-type": data.type || "image/jpeg",
      "content-length": String(data.size),
      "cache-control": "private, max-age=600",
      "x-robots-tag": "noindex",
    },
  });
}
