"use client";
import { useState } from "react";
import { Spinner } from "@/components/spinner";
import { createClient } from "@/lib/supabase/browser";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await createClient().auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    if (error) {
      setState("error");
      setMessage(error.message);
    } else {
      setState("sent");
    }
  }

  if (state === "sent") {
    return <p className="text-sm text-zinc-700">Check {email} for a sign-in link. Locally, open Mailpit at http://127.0.0.1:54324.</p>;
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <input className="input" type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <button className="btn-primary w-full" disabled={state === "sending"}>
        {state === "sending" && <Spinner />}
        {state === "sending" ? "Sending…" : "Send magic link"}
      </button>
      {state === "error" && <p className="text-sm text-red-600">{message}</p>}
    </form>
  );
}
