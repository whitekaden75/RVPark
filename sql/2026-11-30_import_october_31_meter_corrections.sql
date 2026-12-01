-- Every meter in the user's November billing table is an OCTOBER 31 reading.
-- Payment dates, rent, card totals and the table's electric dollar amounts are
-- not imported. Requires the monthly meter snapshots and winter electricity SQL.
-- Sources are retained even when a booking cannot safely receive the reading.
-- No messages are sent. Safe to rerun: the original audit is never replaced.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
LOCK TABLE reservations,monthly_meter_readings IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS monthly_meter_correction_sources (
  batch text NOT NULL, source_key text NOT NULL, site_number text NOT NULL,
  guest_name text NOT NULL, reading_date date NOT NULL, reading numeric,
  source_usage numeric, reservation_id bigint REFERENCES reservations(id),
  result text NOT NULL, detail text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(batch,source_key)
);
CREATE TABLE IF NOT EXISTS monthly_meter_corrections (
  id bigserial PRIMARY KEY, batch text NOT NULL, reservation_id bigint NOT NULL REFERENCES reservations(id),
  meter_id bigint NOT NULL REFERENCES monthly_meter_readings(id), reading_date date NOT NULL,
  old_previous_date date, old_previous_reading numeric, old_usage_kwh numeric, old_electric_charge numeric,
  new_previous_reading numeric, new_usage_kwh numeric, new_electric_charge numeric,
  original_row jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch,meter_id)
);
CREATE INDEX IF NOT EXISTS monthly_meter_corrections_reservation_idx ON monthly_meter_corrections(reservation_id,reading_date);

CREATE TEMP TABLE october31_input (
  source_key text PRIMARY KEY,site_number text,guest_name text,reading numeric,source_usage numeric,
  expected_id bigint,expected_surname text,detail text DEFAULT ''
) ON COMMIT DROP;
INSERT INTO october31_input VALUES
 ('left-C','C','Weidner/Black',35167,288,295,'Weidner',''),
 ('left-D','D','White',7395,570,293,'White',''),
 ('left-H','H','Sandiford',60797,125,876,'Sandiford',''),
 ('left-O','O','Morse',39708,171,249,'Morse',''),
 ('left-2','2','Kiernan',92558,640,897,'Kiernan',''),
 ('left-3','3','Hoffman',55588,521,244,'Hoffman',''),
 ('left-7','7','Townsend',70237,765,232,'Townsend',''),
 ('left-18','18','Nollete',42293,1091,256,'Nollette','Source site 18 differs from saved site L; surname and 41202 + 1091 = 42293 verify the meter.'),
 ('left-24','24','Booker',10086,1044,369,'Booker','Prior reading is October 7, not October 1; correct usage but exclude from the October 1 resend list.'),
 ('left-28','28','Moodie/',9622,1025,347,'Moodie',''),
 ('left-30','30','Hodgson',97374,825,351,'Hodgson',''),
 ('right-E','E','Cummings',49872,343,NULL,NULL,'Historical site E meter. Guest moved to Q and already has the correct October 31 Q reading; retain this source without replacing that meter.'),
 ('right-F','F','Swartzendruber',5117,609,943,'Swartzendruber',''),
 ('right-P','P','Touvell',53397,934,248,'Touvell',''),
 ('right-1','1','Eichler',5147,576,1095,'Eichler',''),
 ('right-4','4','Skaar',51006,NULL,1077,'Skaar',''),
 ('right-13','13','Rose/Nelson',16400,307,1142,'Rose',''),
 ('right-17','17','Shea',77821,51,1126,'Shea',''),
 ('right-19','19','Leson',26845,90,1001,'Leson',''),
 ('right-25','25','Summers',113,NULL,1160,'Summers',''),
 ('right-26','26','Eckhardt',16767,510,1017,'Eckhardt',''),
 ('right-27','27','Vazquez/Alexy',53741,157,717,'Vasquez','Saved surname is Vasquez.'),
 ('right-29','29','Wolvers',30691,817,348,'Wolvers',''),
 ('right-Q','Q','',74710,NULL,994,'Cummings','Unnamed source matches Cummings current Q meter and saved October 31 reading.'),
 ('right-G','G','',35029,NULL,974,'Foster','Unnamed source: unique long stay on G on October 31; reading lies between saved October 17 and November 2 meters.'),
 ('right-14','14','',9910,NULL,NULL,NULL,'No verified guest; retained as a dated site reading for review.'),
 ('right-16','16','Peterson',79709,827,129,'Peterson',''),
 ('right-18','18','',68919,NULL,NULL,NULL,'Unnamed site baseline matches next-day Landers arrival meter; retained for review rather than assigning a guest before arrival.'),
 ('right-22','22','',38456,NULL,NULL,NULL,'No named guest on October 31; retained for review, not assigned to the next short stay.'),
 ('right-6','6','Polley',45400,115,1161,'Polley',''),
 ('right-I','I','Pate',NULL,NULL,NULL,NULL,'No cumulative meter reading supplied.');

CREATE TEMP TABLE october31_plan ON COMMIT DROP AS
SELECT i.*,r.id AS reservation_id,
 CASE WHEN i.reading IS NULL THEN 'MISSING READING'
 WHEN i.expected_id IS NULL THEN 'REVIEW SOURCE ONLY'
 WHEN r.id IS NULL THEN 'REVIEW IDENTITY'
 WHEN EXISTS(SELECT 1 FROM monthly_meter_readings m WHERE m.reservation_id=r.id AND m.reading_date='2026-10-31')
   THEN 'ALREADY HAS OCTOBER 31'
 WHEN i.source_key='left-18' AND NOT EXISTS(SELECT 1 FROM monthly_meter_readings m WHERE m.reservation_id=r.id
   AND m.reading_date='2026-10-01' AND m.reading=41202) THEN 'REVIEW METER CONTINUITY'
 WHEN EXISTS(SELECT 1 FROM monthly_meter_readings m WHERE m.reservation_id=r.id AND m.reading_date<'2026-10-31' AND m.reading>i.reading)
   OR EXISTS(SELECT 1 FROM monthly_meter_readings m WHERE m.reservation_id=r.id AND m.reading_date>'2026-10-31' AND m.reading<i.reading)
   THEN 'REVIEW METER CONTINUITY'
 ELSE 'ADDED' END AS result
FROM october31_input i
LEFT JOIN reservations r ON r.id=i.expected_id AND to_jsonb(r)->>'merged_into_reservation_id' IS NULL
 AND lower(r.status) NOT IN ('cancelled','canceled')
 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=r.customer_id AND lower(c.last_name)=lower(i.expected_surname))
 AND EXISTS(SELECT 1 FROM reservation_site_stays st JOIN rv_sites s ON s.id=st.site_id
   WHERE st.reservation_id=r.id AND st.arrival_date<='2026-10-31' AND st.leave_date>='2026-10-31'
    AND s.site_number::text=CASE WHEN i.source_key='left-18' THEN 'L' ELSE i.site_number END);

-- Keep the original decision on reruns, including whether October 31 existed.
INSERT INTO monthly_meter_correction_sources(batch,source_key,site_number,guest_name,reading_date,reading,source_usage,reservation_id,result,detail)
SELECT 'october31-2026',source_key,site_number,guest_name,'2026-10-31',reading,source_usage,reservation_id,result,detail
FROM october31_plan ON CONFLICT DO NOTHING;

-- Capture the ORIGINAL interval before inserting a baseline. Include legacy
-- null snapshots (Jodi) by falling back to the chronological predecessor.
INSERT INTO monthly_meter_corrections(batch,reservation_id,meter_id,reading_date,
 old_previous_date,old_previous_reading,old_usage_kwh,old_electric_charge,original_row)
SELECT 'october31-2026',m.reservation_id,m.id,m.reading_date,
 prior.reading_date,COALESCE(m.previous_reading,prior.reading),
 COALESCE(m.usage_kwh,CASE WHEN m.reading>=prior.reading THEN m.reading-prior.reading END),
 COALESCE(m.electric_charge,monthly_electricity_charge(m.reading-prior.reading,m.reading_date)),to_jsonb(m)
FROM monthly_meter_readings m JOIN october31_plan p ON p.reservation_id=m.reservation_id AND p.result='ADDED'
LEFT JOIN LATERAL(SELECT old.reading_date,old.reading FROM monthly_meter_readings old
 WHERE old.reservation_id=m.reservation_id AND (old.reading_date,old.id)<(m.reading_date,m.id)
 ORDER BY old.reading_date DESC,old.id DESC LIMIT 1) prior ON true
WHERE m.reading_date>'2026-10-31' AND m.reading_date<='2026-11-30'
ON CONFLICT DO NOTHING;

INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date,note,previous_reading,usage_kwh,electric_charge)
SELECT p.reservation_id,p.reading,'2026-10-31','October 31 month-end correction from user November 2026 table.',
 COALESCE(prior.reading,p.reading-p.source_usage),
 p.reading-COALESCE(prior.reading,p.reading-p.source_usage),
 monthly_electricity_charge(p.reading-COALESCE(prior.reading,p.reading-p.source_usage),'2026-10-31')
FROM october31_plan p
LEFT JOIN LATERAL(SELECT m.reading FROM monthly_meter_readings m WHERE m.reservation_id=p.reservation_id
 AND m.reading_date<'2026-10-31' ORDER BY m.reading_date DESC,m.id DESC LIMIT 1) prior ON true
WHERE p.result='ADDED';

WITH revised AS (
 SELECT m.id,prior.reading AS previous_reading,m.reading-prior.reading AS usage_kwh
 FROM monthly_meter_readings m JOIN october31_plan p ON p.reservation_id=m.reservation_id AND p.result='ADDED'
 JOIN LATERAL(SELECT old.reading FROM monthly_meter_readings old WHERE old.reservation_id=m.reservation_id
  AND (old.reading_date,old.id)<(m.reading_date,m.id) ORDER BY old.reading_date DESC,old.id DESC LIMIT 1) prior ON true
 WHERE m.reading_date>'2026-10-31' AND m.reading_date<='2026-11-30'
)
UPDATE monthly_meter_readings m SET previous_reading=v.previous_reading,usage_kwh=v.usage_kwh,
 electric_charge=monthly_electricity_charge(v.usage_kwh,m.reading_date)
FROM revised v WHERE m.id=v.id;

UPDATE monthly_meter_corrections c SET new_previous_reading=m.previous_reading,new_usage_kwh=m.usage_kwh,new_electric_charge=m.electric_charge
FROM monthly_meter_readings m WHERE c.batch='october31-2026' AND c.meter_id=m.id AND c.new_previous_reading IS NULL;

WITH latest AS (SELECT DISTINCT ON(m.reservation_id) m.reservation_id,m.reading FROM monthly_meter_readings m
 JOIN october31_plan p ON p.reservation_id=m.reservation_id AND p.result='ADDED'
 WHERE m.reading_date<=(now() AT TIME ZONE 'America/Los_Angeles')::date
 ORDER BY m.reservation_id,m.reading_date DESC,m.id DESC)
UPDATE reservations r SET electric_meter_reading=l.reading FROM latest l WHERE r.id=l.reservation_id;

SELECT site_number,guest_name,reading_date,reading,reservation_id,result,detail
FROM monthly_meter_correction_sources WHERE batch='october31-2026' ORDER BY source_key;
SELECT reservation_id,reading_date,old_previous_date,old_usage_kwh,new_usage_kwh,old_electric_charge,new_electric_charge
FROM monthly_meter_corrections WHERE batch='october31-2026' ORDER BY reservation_id;
COMMIT;
