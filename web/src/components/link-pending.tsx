"use client";
import { useLinkStatus } from "next/link";
import type { ReactNode } from "react";
import { Spinner } from "./spinner";

/**
 * Put inside a <Link>: shows a spinning wheel in place of `children` while the page it opens is
 * loading. For links whose page has no loading screen of its own, e.g. a link that only changes the
 * query string.
 */
export function LinkPending({ children }: { children?: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending ? <Spinner className="size-3.5" /> : children;
}
