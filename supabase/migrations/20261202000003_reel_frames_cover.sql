-- Reels: frames captured from the video in the browser at upload time, and the cover.
-- Claude can't watch a video, so it looks at the frames (with the creator's notes) to write the
-- caption. The cover is one of those frames or an image uploaded for it; Instagram shows it on the
-- profile grid. Both are JPEGs in the uploader's media folder, like the video itself.
alter table public.briefs
  add column frames jsonb not null default '[]'::jsonb check (jsonb_typeof(frames) = 'array'),
  add column cover_path text;
