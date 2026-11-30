import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { ModelRefusalError } from "./copywriter";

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
    if (!message.parsed_output) throw new Error("Model returned no parseable output");
    return message.parsed_output as z.infer<typeof schema>;
  };
}

export function imageBlock(mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif", data: Buffer): Anthropic.ImageBlockParam {
  return { type: "image", source: { type: "base64", media_type: mediaType, data: data.toString("base64") } };
}
