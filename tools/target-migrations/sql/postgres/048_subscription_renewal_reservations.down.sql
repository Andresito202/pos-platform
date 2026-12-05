DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM subscriptions.subscription_renewal_reservations) THEN
    RAISE EXCEPTION '048 down refused: retained renewal reservations';
  END IF;
END $$;
DROP TABLE subscriptions.subscription_renewal_reservations;
DROP FUNCTION subscriptions.guard_subscription_renewal_period();
