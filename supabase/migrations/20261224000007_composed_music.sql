-- Music Claude composes for a Reel: it writes the notes and the worker plays them.
-- See packages/core/src/score.ts and worker/src/composer.ts.

alter table public.playbooks drop constraint playbooks_reel_mood_check;
alter table public.playbooks add constraint playbooks_reel_mood_check
  check (reel_mood in ('any', 'none', 'calm', 'focus', 'upbeat', 'composed'));

-- The last score written for this brief's Reel. A retry plays it again, and the next Reels are told
-- to sound different.
alter table public.briefs add column reel_score jsonb
  check (reel_score is null or jsonb_typeof(reel_score) = 'object');
