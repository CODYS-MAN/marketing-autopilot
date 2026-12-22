import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { ModelRefusalError } from "./copywriter";
import { log } from "./log";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StructuredRequest<T extends z.ZodType> {
  model: string;
  /** Stable text (cached). */
  system: string;
  messages: Anthropic.MessageParam[];
  schema: T;
  effort?: Effort;
  maxTokens?: number;
}

/** One structured-output model call; swapped for a fake in tests. */
export type StructuredStream = <T extends z.ZodType>(req: StructuredRequest<T>) => Promise<z.infer<T>>;

/**
 * Streams a structured-output request (templates and slide sets can be long) and returns the
 * parsed object. Thinking is adaptive (the default on current models); effort sets its depth.
 */
export function anthropicStructuredStream(client: Anthropic): StructuredStream {
  return async ({ model, system, messages, schema, effort = "high", maxTokens = 64000 }) => {
    const stream = client.messages.stream({
      model,
      max_tokens: maxTokens,
      thinking: { type: "adaptive" },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages,
      output_config: { effort, format: zodOutputFormat(schema) },
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      throw new ModelRefusalError(`Model declined the request (${message.stop_details?.category ?? "no category"})`);
    }
    if (message.stop_reason === "max_tokens") throw new Error("Model output was cut off (max_tokens)");
    log.info("model call finished", { model, input: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0), cached: message.usage.cache_read_input_tokens ?? 0, output: message.usage.output_tokens });
    if (!message.parsed_output) throw new Error("Model returned no parseable output");
    return message.parsed_output as z.infer<typeof schema>;
  };
}

export interface WebResearchRequest {
  model: string;
  system: string;
  prompt: string;
  effort?: Effort;
  maxSearches?: number;
  maxFetches?: number;
}
export interface WebResearchResult {
  /** Claude's notes. */
  text: string;
  /** Every page the searches and fetches returned, whether or not the notes mention it. */
  sources: { title: string; url: string }[];
}
/** Free-text research with web search; swapped for a fake in tests. */
export type WebResearch = (req: WebResearchRequest) => Promise<WebResearchResult>;

/** The server pauses long searches ("pause_turn"); sending the turn back unchanged resumes it. */
const MAX_RESUMES = 6;

/** Pages found in a response, including those a search inside code execution returned. */
export function pagesIn(content: Anthropic.ContentBlock[]): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  for (const b of content) {
    // A failed search or fetch is an error object, not a list or a page.
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) out.push({ title: r.title, url: r.url });
    } else if (b.type === "web_fetch_tool_result" && b.content.type === "web_fetch_result") {
      out.push({ title: b.content.content.title ?? b.content.url, url: b.content.url });
    } else if (b.type === "text") {
      for (const c of b.citations ?? []) if (c.type === "web_search_result_location") out.push({ title: c.title ?? c.url, url: c.url });
    }
  }
  return out;
}

export function anthropicWebResearch(client: Anthropic): WebResearch {
  return async ({ model, system, prompt, effort = "medium", maxSearches = 10, maxFetches = 8 }) => {
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
    const content: Anthropic.ContentBlock[] = [];
    let container: string | undefined;
    const usage = { input: 0, cached: 0, output: 0, searches: 0 };
    for (let turn = 0; ; turn++) {
      const message = await client.messages
        .stream({
          model,
          max_tokens: 32000,
          thinking: { type: "adaptive" },
          cache_control: { type: "ephemeral" },
          system,
          messages,
          tools: [
            { type: "web_search_20260318", name: "web_search", max_uses: maxSearches },
            { type: "web_fetch_20260318", name: "web_fetch", max_uses: maxFetches, max_content_tokens: 12000 },
          ],
          output_config: { effort },
          ...(container ? { container } : {}),
        })
        .finalMessage();
      content.push(...message.content);
      container = message.container?.id ?? container;
      usage.input += message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0);
      usage.cached += message.usage.cache_read_input_tokens ?? 0;
      usage.output += message.usage.output_tokens;
      usage.searches += message.usage.server_tool_use?.web_search_requests ?? 0;
      if (message.stop_reason === "refusal") {
        throw new ModelRefusalError(`Model declined the research (${message.stop_details?.category ?? "no category"})`);
      }
      if (message.stop_reason === "max_tokens") throw new Error("Research was cut off (max_tokens)");
      if (message.stop_reason !== "pause_turn") break;
      if (turn >= MAX_RESUMES) throw new Error("Research didn't finish after several resumes");
      messages.push({ role: "assistant", content: message.content });
    }
    log.info("web research finished", { model, ...usage });

    // The notes are what follows the last tool result; text before it is progress talk.
    const lastTool = content.map((b) => b.type.endsWith("_tool_result")).lastIndexOf(true);
    const textOf = (blocks: Anthropic.ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    const text = textOf(content.slice(lastTool + 1)) || textOf(content);
    if (!text) throw new Error("Research returned no notes");
    const byUrl = new Map(pagesIn(content).map((p) => [p.url, p]));
    return { text, sources: [...byUrl.values()] };
  };
}

export function imageBlock(mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif", data: Buffer): Anthropic.ImageBlockParam {
  return { type: "image", source: { type: "base64", media_type: mediaType, data: data.toString("base64") } };
}
