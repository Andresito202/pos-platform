-- Operational rollback is to disable the feature; export and retain the
-- offer history before using this destructive schema rollback.
DROP TABLE subscriptions.targeted_commercial_offers;
