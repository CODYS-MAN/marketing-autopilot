"use client";
import { buildUgcPrompt, UGC_BRIEF_FIELDS, UGC_CSV_EXAMPLE, UGC_CSV_TEMPLATE, type UgcBrief } from "@ma/core";
import { useEffect, useMemo, useState } from "react";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** The brief is kept in this browser only (localStorage); nothing is saved on the server. */
export function PromptBuilder({ storageKey, defaults }: { storageKey: string; defaults: UgcBrief }) {
  const [brief, setBrief] = useState<UgcBrief>(defaults);
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount, localStorage isn't available on the server
      if (saved) setBrief({ ...defaults, ...(JSON.parse(saved) as UgcBrief) });
    } catch {
      /* a broken saved value: start from the defaults */
    }
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on mount
  }, [storageKey]);

  useEffect(() => {
    if (loaded) localStorage.setItem(storageKey, JSON.stringify(brief));
  }, [brief, loaded, storageKey]);

  const prompt = useMemo(() => buildUgcPrompt(brief), [brief]);
  const missing = UGC_BRIEF_FIELDS.filter((f) => !brief[f.key]?.trim()).length;

  async function copy() {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
      <section className="card h-fit space-y-3">
        <div>
          <h2 className="font-semibold">1. Your offer</h2>
          <p className="help">Saved in this browser only. Empty fields stay as placeholders, and the agent will ask for them.</p>
        </div>
        {UGC_BRIEF_FIELDS.map((f) => {
          const common = {
            id: `ugc-${f.key}`,
            className: "input",
            value: brief[f.key] ?? "",
            placeholder: f.example,
            onChange: (e: { target: { value: string } }) => setBrief((b) => ({ ...b, [f.key]: e.target.value })),
          };
          return (
            <div key={f.key}>
              <label className="label" htmlFor={common.id}>
                {f.label}
              </label>
              {"multiline" in f && f.multiline ? <textarea rows={2} {...common} /> : <input {...common} />}
            </div>
          );
        })}
      </section>

      <div className="space-y-6">
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-semibold">2. Copy the prompt into your agent</h2>
            <button type="button" className="btn-primary ml-auto" onClick={copy}>
              {copied ? "Copied" : "Copy prompt"}
            </button>
          </div>
          <p className="help">
            Paste it as the system prompt or project instructions: a Claude Project, <code>CLAUDE.md</code> in Claude Code,{" "}
            <code>AGENTS.md</code> in Codex, or a custom GPT.
            {missing > 0 && ` ${missing} field${missing === 1 ? " is" : "s are"} still empty.`}
          </p>
          <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 p-3 text-xs text-zinc-700">
            {prompt}
          </pre>
        </section>

        <section className="card space-y-3">
          <h2 className="font-semibold">3. Give it a list of creators</h2>
          <p className="text-sm text-zinc-600">
            One row per creator; only <code>platform</code> and <code>handle</code> are required. Attach the CSV and say
            &ldquo;work through this list&rdquo;. The agent works in batches of 10, shows you a table to approve, and returns
            the CSV with a fit score, contact, draft email and status for each creator.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => download("creators-template.csv", UGC_CSV_TEMPLATE)}>
              Download CSV template
            </button>
            <button type="button" className="btn" onClick={() => download("creators-example.csv", UGC_CSV_EXAMPLE)}>
              Download example (3 made-up creators)
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
