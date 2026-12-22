import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { anthropicWebResearch, pagesIn } from "../claude";

const search = (urls: string[]) => ({ type: "web_search_tool_result", tool_use_id: "s", content: urls.map((url) => ({ type: "web_search_result", url, title: `T ${url}`, encrypted_content: "", page_age: null })) });
const text = (t: string) => ({ type: "text", text: t, citations: null });

/** A client whose stream returns the given messages in turn, recording each request. */
function fakeClient(turns: { content: unknown[]; stop_reason: string; container?: { id: string } }[]) {
  const requests: { messages: unknown[]; container?: string }[] = [];
  const client = {
    messages: {
      stream: (req: { messages: unknown[]; container?: string }) => {
        requests.push({ ...req, messages: [...req.messages] });
        const t = turns[requests.length - 1]!;
        return { finalMessage: async () => ({ container: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 }, ...t }) };
      },
    },
  };
  return { client: client as unknown as Anthropic, requests };
}
const req = { model: "m", system: "s", prompt: "p" };

describe("web research", () => {
  it("collects pages from searches, fetches and citations, and skips failed ones", () => {
    const pages = pagesIn([
      search(["https://a.co"]),
      { type: "web_search_tool_result", tool_use_id: "x", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
      { type: "web_fetch_tool_result", tool_use_id: "f", content: { type: "web_fetch_result", url: "https://b.co", content: { type: "document", title: null } } },
      { type: "web_fetch_tool_result", tool_use_id: "g", content: { type: "web_fetch_tool_result_error", error_code: "url_not_accessible" } },
      { type: "text", text: "t", citations: [{ type: "web_search_result_location", url: "https://c.co", title: "C" }] },
    ] as unknown as Anthropic.ContentBlock[]);
    expect(pages.map((p) => p.url)).toEqual(["https://a.co", "https://b.co", "https://c.co"]);
  });

  it("resumes a paused turn unchanged and returns only the final notes", async () => {
    const first = [text("Let me look."), search(["https://a.co"])];
    const { client, requests } = fakeClient([
      { content: first, stop_reason: "pause_turn", container: { id: "c1" } },
      { content: [search(["https://a.co", "https://b.co"]), text("The "), text("notes.")], stop_reason: "end_turn" },
    ]);
    const r = await anthropicWebResearch(client)(req);
    expect(r.text).toBe("The notes.");
    expect(r.sources.map((s) => s.url)).toEqual(["https://a.co", "https://b.co"]);
    expect(requests[1]!.messages).toEqual([{ role: "user", content: "p" }, { role: "assistant", content: first }]);
    expect(requests[1]!.container).toBe("c1");
  });

  it("gives up on endless pauses, refusals and empty notes", async () => {
    const paused = Array.from({ length: 20 }, () => ({ content: [text("…")], stop_reason: "pause_turn" }));
    await expect(anthropicWebResearch(fakeClient(paused).client)(req)).rejects.toThrow(/didn't finish/);
    await expect(anthropicWebResearch(fakeClient([{ content: [], stop_reason: "refusal" }]).client)(req)).rejects.toThrow(/declined/);
    await expect(anthropicWebResearch(fakeClient([{ content: [search([])], stop_reason: "end_turn" }]).client)(req)).rejects.toThrow(/no notes/);
  });
});
