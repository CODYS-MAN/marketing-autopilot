/** Rows of the research tables (supabase/migrations/20261229000001_research.sql). */

export interface ResearchSettings {
  brand_id: string;
  running: boolean;
  last_error: string | null;
  last_run_at: string | null;
  /** Of the last run: */
  apps_read: number;
  reviews_read: number;
  found: number;
}

/** An App Store app whose reviews are read. */
export interface ResearchApp {
  id: string;
  brand_id: string;
  /** Apple's number for the app. */
  app_id: string;
  competitor_id: string | null;
  name: string;
  developer: string;
  url: string;
  /** How we know it's the right app. link: a person added it. */
  matched_by: "name" | "website" | "link";
  status: "active" | "removed";
  /** null = not read yet. */
  reviews_read: number | null;
  last_read_at: string | null;
}

export interface ReviewEvidence {
  kind: "review";
  app: string;
  country: string;
  rating: number;
  /** YYYY-MM-DD */
  date: string;
  /** Word for word from the review. */
  quote: string;
}

export interface AdEvidence {
  kind: "ad";
  competitor_id: string;
  competitor: string;
  point: string;
  ads: number;
}

export interface ResearchSuggestion {
  id: string;
  brand_id: string;
  audience_id: string | null;
  pain: string;
  /** What our product does about it. */
  fit: string;
  /** Reviews that say so. */
  mentions: number;
  evidence: (ReviewEvidence | AdEvidence)[];
  status: "new" | "accepted" | "rejected";
  created_at: string;
}
