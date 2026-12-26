-- Copyright (c) 2024-2027 EVtivity. All rights reserved.
-- SPDX-License-Identifier: BUSL-1.1
--
-- Finds sessions that releases before 0.1.57 may have billed wrongly because a station
-- sent an impossible meter reading or an impossible time. It only reads: run it, look at
-- each session, then decide on a refund.
--
--   Docker Compose: docker compose exec -T postgres psql -U evtivity -d evtivity \
--                     < scripts/find-misbilled-sessions.sql
--   Any database:   psql "$DATABASE_URL" -f scripts/find-misbilled-sessions.sql
--
-- The payments column shows what was captured. Empty means no payment record, for example
-- a session billed to a fleet account.

BEGIN READ ONLY;

\echo 'List 1: energy counted too high after a wrong meter reading'
-- Sessions where the meter reading fell during the session and the billed energy is above
-- the last reading minus the first.
--
-- Can list a correct session: the meter was really replaced during the session, and the new
--   one ends above the start value of the old one. Compare the meter values first.
-- Misses: sessions whose last reading is below the first, and sessions before 0.1.43.
-- excess_cents_before_tax uses the tariff at the start. It is an estimate when the tariff
--   changed during the session or a card limit capped the cost.
SELECT s.id AS session_id, st.station_id, s.started_at, s.status, s.stopped_reason,
       s.energy_delivered_wh AS billed_wh, r.register_wh,
       s.energy_delivered_wh - r.register_wh AS excess_wh,
       s.final_cost_cents, s.currency,
       round((s.energy_delivered_wh - r.register_wh) / 1000 * s.tariff_price_per_kwh * 100)
         AS excess_cents_before_tax,
       (SELECT string_agg(p.status::text || ' ' || coalesce(p.captured_amount_cents, 0), ', ')
        FROM payment_records p WHERE p.session_id = s.id) AS payments
FROM charging_sessions s
JOIN charging_stations st ON st.id = s.station_id
CROSS JOIN LATERAL (
  SELECT coalesce(s.meter_stop, s.meter_last_register_wh) - s.meter_start AS register_wh
) r
WHERE s.meter_register_offset_wh > 0
  AND r.register_wh >= 0
  AND s.energy_delivered_wh > r.register_wh + 1
ORDER BY excess_wh DESC;

\echo 'List 2: time counted from a wrong station clock'
-- Sessions that start more than a day before the CSMS received the start, and whose billed
-- time is more than a day longer than the time between the start and the end arriving.
--
-- before_station_existed = t is the clearest sign: the start is older than the station.
-- The amount is wrong only where a price per minute applied. tariff_price_per_minute is the
--   tariff at the start; a later one can have its own.
-- Can list a correct session: one that lasted more than a day and was sent late.
-- Misses: clocks that are wrong by less than a day (lower both '1 day' values to look closer)
--   and clocks that ran ahead, which bill too little.
SELECT s.id AS session_id, st.station_id, s.started_at, s.created_at AS start_received_at,
       s.ended_at, s.status,
       round(extract(epoch FROM s.ended_at - s.started_at) / 60) AS billed_minutes,
       round(extract(epoch FROM e.end_received_at - s.created_at) / 60) AS received_minutes,
       s.final_cost_cents, s.currency, s.tariff_price_per_minute,
       s.started_at < st.created_at AS before_station_existed,
       (SELECT string_agg(p.status::text || ' ' || coalesce(p.captured_amount_cents, 0), ', ')
        FROM payment_records p WHERE p.session_id = s.id) AS payments
FROM charging_sessions s
JOIN charging_stations st ON st.id = s.station_id
CROSS JOIN LATERAL (
  SELECT max(te.created_at) AS end_received_at
  FROM transaction_events te WHERE te.session_id = s.id AND te.event_type = 'ended'
) e
WHERE s.ended_at IS NOT NULL
  AND s.started_at < s.created_at - interval '1 day'
  AND s.ended_at - s.started_at > e.end_received_at - s.created_at + interval '1 day'
  AND s.final_cost_cents > 0
ORDER BY s.final_cost_cents DESC;

\echo 'List 3: time counted after the station was last heard of'
-- Sessions the CSMS ended without a stop from the station (a newer session started there,
-- the station lost power, an operator ended it), billed for more than 10 minutes after the
-- last meter value or event of the session.
--
-- billed_minutes minus plausible_minutes is the time to question. The energy is right.
-- The amount is wrong only where a price per minute or an idle fee applied:
--   tariff_price_per_minute is the tariff at the start, a later one can have its own.
-- Can list a correct session: a station that sends few or no meter values and really charged
--   on until it was cut off, or one whose old meter values were already deleted
--   (Settings, meter value retention).
-- Misses: sessions the station still reported something about while the car was gone.
SELECT s.id AS session_id, st.station_id, s.started_at, s.ended_at, s.stopped_reason,
       round(extract(epoch FROM s.ended_at - s.started_at) / 60) AS billed_minutes,
       round(extract(epoch FROM r.last_report_at - s.started_at) / 60) AS plausible_minutes,
       s.final_cost_cents, s.currency, s.tariff_price_per_minute,
       (SELECT string_agg(p.status::text || ' ' || coalesce(p.captured_amount_cents, 0), ', ')
        FROM payment_records p WHERE p.session_id = s.id) AS payments
FROM charging_sessions s
JOIN charging_stations st ON st.id = s.station_id
CROSS JOIN LATERAL (
  SELECT greatest(
    s.started_at,
    (SELECT max(mv.timestamp) FROM meter_values mv WHERE mv.session_id = s.id),
    (SELECT max(te.timestamp) FROM transaction_events te
     WHERE te.session_id = s.id AND te.event_type <> 'ended')
  ) AS last_report_at
) r
WHERE s.stopped_reason IN ('Superseded', 'GhostRecovered', 'OperatorEnded', 'PowerLoss')
  AND s.ended_at > r.last_report_at + interval '10 minutes'
  AND s.final_cost_cents > 0
ORDER BY s.final_cost_cents DESC;

\echo 'List 4: energy far above what the connector is rated for'
-- Sessions billed for more than twice the maximum power of the connector times the billed
-- time. A single wrong reading or a wrong stop that was too high ends up here.
--
-- most_wh is the maximum power times the billed time.
-- Can list a correct session: the maximum power set on the connector is too low. Then every
--   session of that connector is here: correct the setting instead.
-- Misses: wrong energy below twice the maximum power, and connectors without one.
SELECT s.id AS session_id, st.station_id, s.started_at, s.ended_at, s.status,
       c.rated_kw, round(extract(epoch FROM s.ended_at - s.started_at) / 60) AS billed_minutes,
       s.energy_delivered_wh AS billed_wh, round(m.most_wh) AS most_wh,
       s.final_cost_cents, s.currency, s.tariff_price_per_kwh,
       (SELECT string_agg(p.status::text || ' ' || coalesce(p.captured_amount_cents, 0), ', ')
        FROM payment_records p WHERE p.session_id = s.id) AS payments
FROM charging_sessions s
JOIN charging_stations st ON st.id = s.station_id
CROSS JOIN LATERAL (
  SELECT max(co.max_power_kw) AS rated_kw FROM connectors co
  WHERE co.evse_id = s.evse_id AND (s.connector_id IS NULL OR co.id = s.connector_id)
) c
CROSS JOIN LATERAL (
  SELECT c.rated_kw * 1000 * extract(epoch FROM s.ended_at - s.started_at) / 3600 AS most_wh
) m
WHERE c.rated_kw > 0
  AND s.energy_delivered_wh > 2 * m.most_wh + 1000
  AND s.final_cost_cents > 0
ORDER BY s.energy_delivered_wh - m.most_wh DESC;

COMMIT;
