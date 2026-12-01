-- Run after 2026-11-30_monthly_meter_usage_and_seasonal_rates.sql.
-- Winter electricity (November–April): usage * $0.17, no allowance.
-- Summer electricity (May–October): usage * $0.17 less $75, minimum $0.
-- Uses the electricity/reading month, independently of next month's rent.
-- Corrects saved meter calculations; does not alter recorded payments or
-- imported source bills. Previously signed payment links must be regenerated.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION monthly_electricity_charge(p_usage numeric,p_date date)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT round(greatest(p_usage * 0.17 - CASE
    WHEN extract(month FROM p_date) BETWEEN 5 AND 10 THEN 75 ELSE 0 END,0),2);
$$;

UPDATE monthly_meter_readings
SET electric_charge=monthly_electricity_charge(usage_kwh,reading_date)
WHERE extract(month FROM reading_date) NOT BETWEEN 5 AND 10
  AND usage_kwh IS NOT NULL
  AND electric_charge IS DISTINCT FROM monthly_electricity_charge(usage_kwh,reading_date);

CREATE OR REPLACE VIEW monthly_meter_reading_details AS
WITH ordered AS (
  SELECT m.*,lag(reading) OVER (PARTITION BY reservation_id ORDER BY reading_date,id) AS prior
  FROM monthly_meter_readings m
), usage AS (
  SELECT id,reservation_id,reading,reading_date,note,created_at,
    COALESCE(previous_reading,prior) AS previous_reading,
    COALESCE(usage_kwh,CASE WHEN reading>=prior THEN reading-prior END) AS usage_kwh,
    electric_charge
  FROM ordered
)
SELECT id,reservation_id,reading,reading_date,note,created_at,previous_reading,usage_kwh,
  CASE WHEN extract(month FROM reading_date) BETWEEN 5 AND 10
    THEN COALESCE(electric_charge,monthly_electricity_charge(usage_kwh,reading_date))
    ELSE monthly_electricity_charge(usage_kwh,reading_date) END AS electric_charge
FROM usage;

COMMIT;

SELECT id,reservation_id,reading_date,usage_kwh,electric_charge
FROM monthly_meter_readings
WHERE extract(month FROM reading_date) NOT BETWEEN 5 AND 10 AND usage_kwh IS NOT NULL
ORDER BY reading_date DESC,id DESC;
