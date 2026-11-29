-- 0021: timestamps of jobs and IAM tables become fixed width (ticket 120).
--
-- These tables were written with RFC3339Nano, which drops trailing zeros of
-- the fraction, so the text order of two values in the same second was not
-- always their time order. The conversion is done in Go (timestamps.go,
-- migration hook "fixed_width_timestamps"): every such value is padded to
-- nine fraction digits. The instant it names does not change.
SELECT 1;
