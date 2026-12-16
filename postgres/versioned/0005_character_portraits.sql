CREATE TABLE public.character_portrait_settings (
  character_id uuid PRIMARY KEY REFERENCES public.characters(id) ON DELETE CASCADE,
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 2000)
);

CREATE TABLE public.character_portraits (
  id uuid PRIMARY KEY,
  character_id uuid NOT NULL REFERENCES public.characters(id) ON DELETE CASCADE,
  requested_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed', 'unknown')),
  image_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'ready') = (image_url IS NOT NULL))
);

CREATE INDEX character_portraits_history_idx ON public.character_portraits (character_id, created_at DESC, id DESC);
CREATE INDEX character_portraits_quota_idx ON public.character_portraits (requested_by, created_at DESC);
