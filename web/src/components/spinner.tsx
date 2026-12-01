/** A small spinning wheel that takes the current text color. */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return (
    <svg className={`inline-block shrink-0 animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** Spinner plus a short label, for work that runs in the background ("Generating…"). */
export function Working({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`} role="status">
      <Spinner className="size-3.5" />
      {children}
    </span>
  );
}
