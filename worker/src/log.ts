type Level = "debug" | "info" | "warn" | "error";

/** Redact anything that looks like an access token before it reaches logs. */
export function redact(s: string): string {
  return s
    .replace(/(access_token=)[^&\s"]+/gi, "$1[redacted]")
    .replace(/\b(IG[A-Za-z0-9_-]{20,}|EAA[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]+)\b/g, "[redacted]");
}

function emit(level: Level, msg: string, data?: Record<string, unknown>) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg: redact(msg), ...(data ?? {}) });
  (level === "error" || level === "warn" ? console.error : console.log)(redact(line));
}

export const log = {
  debug: (m: string, d?: Record<string, unknown>) => process.env.DEBUG && emit("debug", m, d),
  info: (m: string, d?: Record<string, unknown>) => emit("info", m, d),
  warn: (m: string, d?: Record<string, unknown>) => emit("warn", m, d),
  error: (m: string, d?: Record<string, unknown>) => emit("error", m, d),
};
