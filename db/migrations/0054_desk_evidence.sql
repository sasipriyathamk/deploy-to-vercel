CREATE TABLE IF NOT EXISTS desk_evidence (
 mint text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 price_at timestamptz, mc double precision, liq double precision,
 vol5 double precision, vol60 double precision, buys integer, sells integer,
 confidence integer, reasons jsonb, PRIMARY KEY(mint,recorded_at)
);
CREATE TABLE IF NOT EXISTS desk_review_history (
 mint text NOT NULL, revision integer NOT NULL, updated_at timestamptz NOT NULL,
 body jsonb NOT NULL, PRIMARY KEY(mint,revision)
);
INSERT INTO desk_review_history SELECT mint,revision,updated_at,to_jsonb(d)
FROM desk_manual_inputs d ON CONFLICT DO NOTHING;
