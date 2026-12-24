"use client";
import { progressAt, type ProgressTrack } from "@ma/core";
import { useEffect, useState } from "react";

function duration(seconds: number): string {
  return seconds < 50 ? "less than a minute" : `about ${Math.ceil(seconds / 60)} min`;
}

/** A long background job: what it's doing now, how far along it is and roughly how long is left. */
export function ProgressBar({ track }: { track: ProgressTrack }) {
  // Between page refreshes the bar moves on by itself, counting from the time the server sent.
  const [tick, setTick] = useState({ track, seconds: 0 });
  useEffect(() => {
    if (track.waiting) return;
    const start = Date.now();
    const t = setInterval(() => setTick({ track, seconds: (Date.now() - start) / 1000 }), 1000);
    return () => clearInterval(t);
  }, [track]);
  const { percent, secondsLeft, slow } = progressAt(track, track.elapsed + (tick.track === track ? tick.seconds : 0));
  const note = track.waiting ? `${duration(secondsLeft)} once it starts` : slow ? "taking longer than usual" : `${duration(secondsLeft)} left`;
  return (
    <div className="space-y-1.5" role="status">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm text-zinc-700">
        <span>{track.label}</span>
        <span className="text-zinc-500 tabular-nums">
          {Math.round(percent)}% · {note}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-zinc-200"
        role="progressbar"
        aria-label={track.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
      >
        <div
          className={`h-full rounded-full bg-zinc-900 transition-[width] duration-1000 ease-linear ${track.waiting ? "animate-pulse" : ""}`}
          style={{ width: `${Math.max(2, percent)}%` }}
        />
      </div>
    </div>
  );
}
