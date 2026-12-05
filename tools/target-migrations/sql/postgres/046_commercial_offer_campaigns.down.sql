-- Disable the preproduction feature first; retain a verified export of its history.
DROP TABLE subscriptions.commercial_offer_alert_reads;
DROP POLICY campaign_recipient_revoke ON subscriptions.targeted_commercial_offers;
DROP POLICY campaign_recipient_insert ON subscriptions.targeted_commercial_offers;
DROP POLICY campaign_recipient_select ON subscriptions.targeted_commercial_offers;
ALTER TABLE subscriptions.targeted_commercial_offers DROP COLUMN campaign_id;
DROP TABLE subscriptions.commercial_offer_campaigns;
DROP POLICY campaign_active_company_directory ON organization.companies;
DROP POLICY campaign_active_tenant_directory ON tenancy.tenants;
