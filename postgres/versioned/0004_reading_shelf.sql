CREATE TABLE public.edition_reading_status (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  edition_id uuid NOT NULL REFERENCES public.editions(id) ON DELETE CASCADE,
  completed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, edition_id)
);

-- Older installations only store percentages. Keep existing text anchors from 029.
ALTER TABLE public.reading_progress ADD COLUMN IF NOT EXISTS position jsonb
  CHECK (position IS NULL OR jsonb_typeof(position) = 'object');
