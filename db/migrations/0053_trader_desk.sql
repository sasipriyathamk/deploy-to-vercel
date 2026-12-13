-- Retain the review if a lock is purged. All reads and writes require a current lock.
CREATE TABLE IF NOT EXISTS desk_manual_inputs (
 mint text PRIMARY KEY,
 social_score smallint CHECK(social_score BETWEEN 0 AND 100),
 social_notes text NOT NULL,
 fomo_score smallint CHECK(fomo_score BETWEEN 0 AND 100),
 fomo_text text NOT NULL,
 deepnets_intel_count integer CHECK(deepnets_intel_count>=0),
 deepnets_notes text NOT NULL,
 manual_score smallint CHECK(manual_score BETWEEN 0 AND 100),
 manual_reason text NOT NULL,
 review_status text NOT NULL CHECK(review_status IN ('Unreviewed','Reviewed','Needs follow-up')),
 lesson text NOT NULL,
 safety_checked boolean NOT NULL, thesis_checked boolean NOT NULL, social_checked boolean NOT NULL,
 editor text NOT NULL CHECK(length(trim(editor))>0),
 revision integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(manual_score IS NULL OR length(trim(manual_reason))>0)
);
CREATE INDEX IF NOT EXISTS desk_snap_time ON capture_snapshots(mint,completed_at DESC) WHERE completed_at IS NOT NULL;
