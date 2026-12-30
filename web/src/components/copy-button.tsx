"use client";
import { useState } from "react";

export function CopyButton({ text, label = "Copy", className = "btn" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // No permission for the clipboard: the text is on the page to select.
        }
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
