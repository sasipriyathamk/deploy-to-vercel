CREATE TABLE IF NOT EXISTS public_figures (
  slug text PRIMARY KEY,
  name text NOT NULL,
  handle text,
  socials jsonb NOT NULL DEFAULT '[]'::jsonb,
  tokens jsonb NOT NULL DEFAULT '[]'::jsonb,
  observed_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public_figure_wallets (
  slug text NOT NULL REFERENCES public_figures(slug) ON DELETE CASCADE,
  address text NOT NULL,
  label text,
  PRIMARY KEY (slug, address)
);
CREATE INDEX IF NOT EXISTS public_figure_wallet_address_idx ON public_figure_wallets(address);
