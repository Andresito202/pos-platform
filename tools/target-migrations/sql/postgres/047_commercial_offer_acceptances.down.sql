-- For operations, turn off the feature flag rather than discarding evidence.
DROP TRIGGER targeted_offer_acceptance_withdrawal_order ON subscriptions.targeted_commercial_offers;
DROP FUNCTION subscriptions.lock_offer_acceptance_during_withdrawal();
DROP TABLE subscriptions.commercial_offer_acceptances;
ALTER TABLE subscriptions.targeted_commercial_offers DROP CONSTRAINT targeted_offer_scope_key;
