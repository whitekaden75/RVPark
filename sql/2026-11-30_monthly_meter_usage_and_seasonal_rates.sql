-- Run before deploying the monthly meter/seasonal-rate update. Safe to rerun.
-- Saves meter differences for later statement previews, without sending texts.
-- Winter: November 1–April 30. Summer starts May 1 (America/Los_Angeles).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE monthly_meter_readings
  ADD COLUMN IF NOT EXISTS previous_reading numeric,
  ADD COLUMN IF NOT EXISTS usage_kwh numeric CHECK (usage_kwh >= 0),
  ADD COLUMN IF NOT EXISTS electric_charge numeric(14,2) CHECK (electric_charge >= 0);

-- First readings are baselines unless an imported source supplies actual usage.
-- Never bill the entire cumulative meter as consumption.
WITH ordered AS (
  SELECT id, reading, lag(reading) OVER (PARTITION BY reservation_id ORDER BY reading_date, id) AS previous
  FROM monthly_meter_readings
)
UPDATE monthly_meter_readings m
SET previous_reading = o.previous,
    usage_kwh = CASE WHEN o.reading >= o.previous THEN o.reading - o.previous END,
    electric_charge = CASE WHEN o.reading >= o.previous
      THEN round(greatest((o.reading - o.previous) * 0.17 - 75, 0), 2) END
FROM ordered o
WHERE m.id = o.id AND m.previous_reading IS NULL AND m.usage_kwh IS NULL;

-- The spreadsheet can supply a valid first interval or a rollover interval.
DO $$
BEGIN
  IF to_regclass('bookkeeping_monthly_utility_sources') IS NOT NULL THEN
    UPDATE monthly_meter_readings m
    SET usage_kwh = u.usage_kwh,
        electric_charge = round(greatest(u.usage_kwh * 0.17 - 75, 0), 2)
    FROM bookkeeping_monthly_utility_sources u
    WHERE to_jsonb(m)->>'import_source_key' = u.source_key
      AND u.source_kind = 'rv_meter' AND u.usage_kwh IS NOT NULL
      AND m.usage_kwh IS NULL;
  END IF;
END;
$$;

-- Legacy/manual SQL imports that omit snapshots still get a dated difference.
CREATE OR REPLACE VIEW monthly_meter_reading_details AS
WITH ordered AS (
  SELECT m.*, lag(reading) OVER (PARTITION BY reservation_id ORDER BY reading_date, id) AS prior
  FROM monthly_meter_readings m
), usage AS (
  SELECT id, reservation_id, reading, reading_date, note, created_at,
    COALESCE(previous_reading, prior) AS previous_reading,
    COALESCE(usage_kwh, CASE WHEN reading >= prior THEN reading - prior END) AS usage_kwh,
    electric_charge
  FROM ordered
)
SELECT id, reservation_id, reading, reading_date, note, created_at, previous_reading, usage_kwh,
  COALESCE(electric_charge, CASE WHEN usage_kwh IS NOT NULL THEN round(greatest(usage_kwh * 0.17 - 75, 0), 2) END) AS electric_charge
FROM usage;

CREATE INDEX IF NOT EXISTS monthly_meter_reservation_date_idx
  ON monthly_meter_readings(reservation_id, reading_date, id);

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS monthly_summer_rate numeric,
  ADD COLUMN IF NOT EXISTS monthly_winter_rate numeric;

INSERT INTO monthly_rate_settings
  (id,on_river_summer_rate,on_river_winter_rate,off_river_summer_rate,off_river_winter_rate)
VALUES (true,1100,700,900,600) ON CONFLICT(id) DO NOTHING;

-- Retain agreed summer prices and existing guest-specific winter overrides.
-- Apply RV defaults only to RV sites; cabin agreements keep their own rates.
WITH accounts AS (
  SELECT r.id, site.site_number, site.river_category,
    settings.on_river_summer_rate, settings.off_river_summer_rate,
    settings.on_river_winter_rate, settings.off_river_winter_rate
  FROM reservations r
  CROSS JOIN monthly_rate_settings settings
  LEFT JOIN LATERAL (
    SELECT s.site_number, s.river_category
    FROM reservation_site_stays st JOIN rv_sites s ON s.id = st.site_id
    WHERE st.reservation_id = r.id
    ORDER BY CASE
      WHEN st.arrival_date <= (now() AT TIME ZONE 'America/Los_Angeles')::date
        AND st.leave_date > (now() AT TIME ZONE 'America/Los_Angeles')::date THEN 0
      WHEN st.arrival_date > (now() AT TIME ZONE 'America/Los_Angeles')::date THEN 1 ELSE 2 END,
      CASE WHEN st.arrival_date > (now() AT TIME ZONE 'America/Los_Angeles')::date THEN st.arrival_date END,
      st.arrival_date DESC
    LIMIT 1
  ) site ON true
  WHERE settings.id = true AND r.status IN ('active', 'pending')
    AND to_jsonb(r)->>'merged_into_reservation_id' IS NULL
    AND (r.billing_mode = 'monthly' OR r.reservation_term = 'yearly'
      OR COALESCE((to_jsonb(r)->>'monthly_classification')::boolean, false)
      OR EXISTS (SELECT 1 FROM reservation_site_stays st WHERE st.reservation_id = r.id AND st.leave_date = '9999-12-31')
      OR (SELECT sum(st.leave_date - st.arrival_date) FROM reservation_site_stays st WHERE st.reservation_id = r.id) >= 28)
), seasonal AS (
  SELECT r.id,
    COALESCE(r.monthly_summer_rate, r.monthly_rent_price,
      CASE WHEN a.site_number IS NULL OR lower(a.site_number::text) = 'cabin' THEN NULL
        WHEN a.river_category IN ('prime_river', 'normal_river') THEN a.on_river_summer_rate ELSE a.off_river_summer_rate END) AS summer,
    COALESCE(r.monthly_winter_rate,
      CASE WHEN a.site_number IS NULL OR lower(a.site_number::text) = 'cabin' THEN r.monthly_rent_price
        WHEN a.river_category IN ('prime_river', 'normal_river') THEN least(COALESCE(r.monthly_rent_price,a.on_river_winter_rate),a.on_river_winter_rate)
        ELSE least(COALESCE(r.monthly_rent_price,a.off_river_winter_rate),a.off_river_winter_rate) END) AS winter
  FROM reservations r JOIN accounts a ON a.id = r.id
)
UPDATE reservations r
SET monthly_summer_rate = s.summer, monthly_winter_rate = s.winter,
    monthly_rent_price = CASE WHEN extract(month FROM now() AT TIME ZONE 'America/Los_Angeles') BETWEEN 5 AND 10
      THEN s.summer ELSE s.winter END
FROM seasonal s WHERE r.id = s.id;

COMMIT;

SELECT r.id, c.first_name, c.last_name, r.monthly_rent_price AS current_monthly_rent,
  r.monthly_summer_rate, r.monthly_winter_rate
FROM reservations r JOIN customers c ON c.id = r.customer_id
WHERE r.status IN ('active', 'pending') AND r.monthly_winter_rate IS NOT NULL
ORDER BY c.last_name, r.id;
