ALTER TABLE public_figures ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE public_figures ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'deepnets';
CREATE INDEX IF NOT EXISTS public_figures_name_idx ON public_figures (lower(name));
