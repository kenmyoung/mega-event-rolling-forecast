-- Marking a client rate Submitted or Agreed writes a new version, and until
-- this fix those versions left the day prices behind. Copy them forward from the
-- version before, in version order, so a chain (Submitted then Agreed) heals.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT cr.id, cr.item_id, cr.version_no
    FROM client_rates cr
    JOIN rate_changes ch ON ch.id = cr.change_id
    WHERE ch.kind = 'agreement' AND cr.day_prices = '{}'::jsonb
    ORDER BY cr.item_id, cr.version_no
  LOOP
    UPDATE client_rates SET day_prices = prev.day_prices
    FROM client_rates prev
    WHERE client_rates.id = r.id
      AND prev.item_id = r.item_id
      AND prev.version_no = r.version_no - 1
      AND prev.day_prices <> '{}'::jsonb;
  END LOOP;
END $$;
