-- Refuse to discard fiscal records. Any retained data requires an explicit
-- preservation migration, not automatic rollback.
ALTER TABLE fiscal.package_pilot_orders NO FORCE ROW LEVEL SECURITY;
DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM fiscal.package_pilot_orders) THEN
    RAISE EXCEPTION 'FISCAL_PACKAGE_PILOT_DATA_PRESENT';
  END IF;
END;
$rollback$;
DROP TRIGGER fiscal_pilot_reservation_guard ON fiscal.document_package_reservations;
DROP FUNCTION fiscal.check_pilot_reservation_is_enabled();
DROP TABLE fiscal.package_pilot_events, fiscal.package_pilot_orders;
