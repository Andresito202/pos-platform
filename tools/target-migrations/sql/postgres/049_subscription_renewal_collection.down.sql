DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM subscriptions.subscription_renewal_collections) THEN
    RAISE EXCEPTION '049 down refused: retained renewal collection history';
  END IF;
END $$;
DROP TABLE licensing.license_capacity_successors, subscriptions.subscription_renewal_settlements, subscriptions.subscription_renewal_collections;
