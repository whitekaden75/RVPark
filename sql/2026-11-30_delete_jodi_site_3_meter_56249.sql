-- Delete only Jodi's site 3 meter reading: November 30, 2026 / 56249.00.
-- Restores the reservation's current meter to its previous saved reading.
-- Stops if the match is missing/ambiguous or a later reading depends on it.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE reservations, monthly_meter_readings IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  matching_ids bigint[];
  target record;
  restored_reading numeric;
BEGIN
  SELECT array_agg(m.id) INTO matching_ids
  FROM monthly_meter_readings m
  JOIN reservations r ON r.id = m.reservation_id
  JOIN customers c ON c.id = r.customer_id
  WHERE lower(trim(c.first_name)) = 'jodi'
    AND m.reading_date = DATE '2026-11-30'
    AND m.reading = 56249.00
    AND EXISTS (
      SELECT 1
      FROM reservation_site_stays st
      JOIN rv_sites s ON s.id = st.site_id
      WHERE st.reservation_id = r.id
        AND trim(s.site_number::text) = '3'
        AND st.arrival_date <= m.reading_date
        AND st.leave_date >= m.reading_date
    );

  IF COALESCE(cardinality(matching_ids), 0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one matching meter reading; found %. Nothing deleted.',
      COALESCE(cardinality(matching_ids), 0);
  END IF;

  SELECT * INTO STRICT target FROM monthly_meter_readings WHERE id = matching_ids[1];

  IF EXISTS (
    SELECT 1 FROM monthly_meter_readings m
    WHERE m.reservation_id = target.reservation_id
      AND (m.reading_date, m.id) > (target.reading_date, target.id)
  ) THEN
    RAISE EXCEPTION 'A newer meter reading exists. Nothing deleted; review its saved usage first.';
  END IF;

  DELETE FROM monthly_meter_readings WHERE id = target.id;

  SELECT m.reading INTO restored_reading
  FROM monthly_meter_readings m
  WHERE m.reservation_id = target.reservation_id
    AND m.reading_date <= (now() AT TIME ZONE 'America/Los_Angeles')::date
  ORDER BY m.reading_date DESC, m.id DESC LIMIT 1;

  restored_reading := COALESCE(restored_reading, (to_jsonb(target)->>'previous_reading')::numeric);
  UPDATE reservations SET electric_meter_reading = restored_reading
  WHERE id = target.reservation_id;

  RAISE NOTICE 'Deleted meter record % for reservation %. Current meter restored to %.',
    target.id, target.reservation_id, restored_reading;
END;
$$;

COMMIT;
