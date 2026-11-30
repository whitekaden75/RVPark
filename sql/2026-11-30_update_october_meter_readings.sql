-- October 2026 meter readings from Meter Readings 2026.xlsx.
-- November contains no entered meter readings. October is the last populated month.
-- Uses Meter columns E/L, not KWH or Electric. No charges/payments are changed.
-- Excludes the cabin bills and October H14 (Corrales), a repeated September
-- reading in the separate deposit-note section with an unconfirmed reading date.
-- Run this entire file in the RV Park PostgreSQL database.
-- Result rows explain any unmatched, ambiguous, or conflicting readings skipped.

BEGIN;
SET LOCAL lock_timeout = '5s';
-- Keep the duplicate check and insert atomic with respect to meter edits.
LOCK TABLE reservations, monthly_meter_readings IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE october_meter_input (
  source_cell text PRIMARY KEY,
  site_number text NOT NULL,
  guest_name text NOT NULL,
  reading_date date NOT NULL,
  reading numeric NOT NULL CHECK (reading >= 0)
) ON COMMIT DROP;

INSERT INTO october_meter_input VALUES
  ('E4',  '1',  'Amparan/Edwards', '2026-10-01', 4571),
  ('E5',  '3',  'Huffman',         '2026-10-01', 55067),
  ('E6',  '7',  'Townsend',        '2026-10-01', 69472),
  ('E7',  '24', 'Booker',          '2026-10-07', 9042),
  ('E8',  '26', 'Sandiford',       '2026-10-01', 16251),
  ('E9',  '28', 'Moodie',          '2026-10-01', 8597),
  ('E10', '30', 'Hodgson',         '2026-10-01', 96549),
  ('E11', 'C',  'Weidner/Black',   '2026-10-01', 34879),
  ('E12', 'D',  'White',           '2026-10-01', 6825),
  ('E13', 'L',  'Nollette',        '2026-10-01', 41202),
  ('E14', 'O',  'Morse',           '2026-10-01', 39537),
  ('L4',  '29', 'Wolvers',         '2026-10-01', 29874),
  ('L5',  '9',  'Gong',            '2026-10-14', 3964),
  ('L6',  '16', 'Peterson',        '2026-10-30', 78882),
  ('L7',  'E',  'Cummings',        '2026-10-01', 49529),
  ('L8',  'F',  'Swartzendruber',  '2026-10-01', 4508),
  ('L9',  'P',  'Touvell',         '2026-10-01', 52463),
  ('L10', 'Q',  'Wagner',          '2026-10-01', 74125),
  ('L11', 'M',  'Leson',           '2026-10-01', 6686);

-- Resolve only a unique surname + site + stay-date match. Multiple stay
-- segments for one reservation count as one match. Include checkout-day reads.
CREATE TEMP TABLE october_meter_matches ON COMMIT DROP AS
SELECT i.*, candidates.match_count, candidates.reservation_id
FROM october_meter_input i
CROSS JOIN LATERAL (
  SELECT count(DISTINCT r.id) AS match_count, min(r.id) AS reservation_id
  FROM rv_sites site
  JOIN reservation_site_stays st ON st.site_id = site.id
  JOIN reservations r ON r.id = st.reservation_id
  JOIN customers c ON c.id = r.customer_id
  WHERE upper(trim(site.site_number::text)) = upper(trim(i.site_number))
    AND st.arrival_date <= i.reading_date
    AND st.leave_date >= i.reading_date
    AND to_jsonb(r)->>'merged_into_reservation_id' IS NULL
    AND lower(COALESCE(to_jsonb(r)->>'status', '')) NOT IN ('cancelled', 'canceled')
    AND regexp_replace(lower(c.last_name), '[^a-z0-9]', '', 'g') = ANY (
      regexp_split_to_array(
        regexp_replace(lower(i.guest_name), '[^a-z0-9/ ]', '', 'g'), '[/ ]+'
      )
    )
) candidates;

CREATE TEMP TABLE october_meter_plan ON COMMIT DROP AS
SELECT i.*,
  CASE
    WHEN i.match_count = 0 THEN 'SKIPPED: no matching reservation'
    WHEN i.match_count > 1 THEN 'SKIPPED: multiple matching reservations'
    WHEN i.reading_date > (now() AT TIME ZONE 'America/Los_Angeles')::date
      THEN 'SKIPPED: future reading date'
    WHEN EXISTS (
      SELECT 1 FROM october_meter_matches other
      WHERE other.match_count = 1 AND other.reservation_id = i.reservation_id
        AND other.reading_date = i.reading_date AND other.reading <> i.reading
    ) THEN 'SKIPPED: conflicting spreadsheet readings for one reservation/date'
    WHEN EXISTS (
      SELECT 1 FROM monthly_meter_readings m
      WHERE m.reservation_id = i.reservation_id AND m.reading_date = i.reading_date
        AND m.reading IS DISTINCT FROM i.reading
    ) THEN 'SKIPPED: different reading already exists on this date'
    WHEN EXISTS (
      SELECT 1 FROM monthly_meter_readings m
      WHERE m.reservation_id = i.reservation_id AND m.reading_date = i.reading_date
        AND m.reading = i.reading
    ) THEN 'ALREADY RECORDED'
    ELSE 'ADDED'
  END AS result
FROM october_meter_matches i;

INSERT INTO monthly_meter_readings (reservation_id, reading, reading_date, note)
SELECT DISTINCT reservation_id, reading, reading_date,
  'Imported from Meter Readings 2026.xlsx / October.'
FROM october_meter_plan
WHERE result = 'ADDED';

-- Refresh only matched reservations, using their newest dated history entry.
-- A newer November/manual reading therefore stays current.
WITH latest AS (
  SELECT DISTINCT ON (m.reservation_id) m.reservation_id, m.reading
  FROM monthly_meter_readings m
  WHERE m.reading_date <= (now() AT TIME ZONE 'America/Los_Angeles')::date
    AND EXISTS (
      SELECT 1 FROM october_meter_plan p
      WHERE p.reservation_id = m.reservation_id
        AND p.result IN ('ADDED', 'ALREADY RECORDED')
    )
  ORDER BY m.reservation_id, m.reading_date DESC, m.id DESC
)
UPDATE reservations r
SET electric_meter_reading = latest.reading
FROM latest
WHERE r.id = latest.reservation_id
  AND r.electric_meter_reading IS DISTINCT FROM latest.reading;

-- Review the result for all 19 input readings. SKIPPED rows need manual review.
SELECT p.site_number, p.guest_name, p.reading_date, p.reading,
  CASE WHEN p.match_count = 1 THEN p.reservation_id END AS reservation_id,
  p.match_count, p.result, r.electric_meter_reading AS current_meter_reading,
  'October!' || p.source_cell AS source_cell
FROM october_meter_plan p
LEFT JOIN reservations r ON r.id = p.reservation_id AND p.match_count = 1
ORDER BY p.reading_date, p.site_number;

COMMIT;
