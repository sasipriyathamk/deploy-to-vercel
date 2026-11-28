-- Paper trading removed (owner request 2026-11-28). Backups: keel_positions_bak_20261128,
-- keel_signals_paper_bak_20261128, kp_*_bak_20261128.
DROP TABLE IF EXISTS kp_fills;
DROP TABLE IF EXISTS kp_positions;
DROP TABLE IF EXISTS kp_decisions;
DROP TABLE IF EXISTS kp_capital_events;
DROP TABLE IF EXISTS kp_meta;
DROP TABLE IF EXISTS keel_signals;
DROP TABLE IF EXISTS keel_positions;
DELETE FROM gmgn_state WHERE k = 'signals_started_at';
