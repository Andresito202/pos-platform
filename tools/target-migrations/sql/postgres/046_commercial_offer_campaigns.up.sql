CREATE TABLE subscriptions.commercial_offer_campaigns (
  id uuid PRIMARY KEY CHECK(platform.is_uuid_v7(id)),
  mode text NOT NULL CHECK(mode IN ('ONE','SELECTED','ALL')),
  title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 3 AND 100),
  request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
  recipient_count smallint NOT NULL CHECK(recipient_count BETWEEN 1 AND 250),
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  published_by uuid NOT NULL REFERENCES identity.users(id),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES identity.users(id),
  CHECK(expires_at > published_at AND expires_at <= published_at + interval '90 days'),
  CHECK((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK(revoked_at IS NULL OR revoked_at >= published_at),
  CHECK((mode <> 'ONE' OR recipient_count = 1) AND (mode <> 'SELECTED' OR recipient_count >= 2))
);
CREATE INDEX commercial_offer_campaigns_recent ON subscriptions.commercial_offer_campaigns(published_at DESC,id DESC);

ALTER TABLE subscriptions.targeted_commercial_offers ADD COLUMN campaign_id uuid
  REFERENCES subscriptions.commercial_offer_campaigns(id) ON DELETE NO ACTION;
CREATE UNIQUE INDEX targeted_offer_campaign_recipient
  ON subscriptions.targeted_commercial_offers(campaign_id,tenant_id,company_id) WHERE campaign_id IS NOT NULL;

-- Cross-tenant access is granted only for an authenticated GLOBAL campaign
-- transaction. The application sets this transaction-local context after
-- locking and revalidating the existing platform identity/credential sources.
CREATE POLICY campaign_active_tenant_directory ON tenancy.tenants FOR SELECT TO pos_platform_app
  USING (current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND status='ACTIVE');
CREATE POLICY campaign_active_company_directory ON organization.companies FOR SELECT TO pos_platform_app
  USING (current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND status='ACTIVE');

ALTER TABLE subscriptions.commercial_offer_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions.commercial_offer_campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY commercial_campaign_select ON subscriptions.commercial_offer_campaigns FOR SELECT TO pos_platform_app
  USING(current_setting('app.targeted_offer_campaign',true)='GLOBAL');
CREATE POLICY commercial_campaign_insert ON subscriptions.commercial_offer_campaigns FOR INSERT TO pos_platform_app
  WITH CHECK(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND revoked_at IS NULL AND revoked_by IS NULL);
CREATE POLICY commercial_campaign_revoke ON subscriptions.commercial_offer_campaigns FOR UPDATE TO pos_platform_app
  USING(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND revoked_at IS NULL)
  WITH CHECK(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL);
GRANT SELECT,INSERT ON subscriptions.commercial_offer_campaigns TO pos_platform_app;
GRANT UPDATE(revoked_at,revoked_by) ON subscriptions.commercial_offer_campaigns TO pos_platform_app;

CREATE POLICY campaign_recipient_select ON subscriptions.targeted_commercial_offers FOR SELECT TO pos_platform_app
  USING(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND campaign_id IS NOT NULL);
CREATE POLICY campaign_recipient_insert ON subscriptions.targeted_commercial_offers FOR INSERT TO pos_platform_app
  WITH CHECK(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND campaign_id IS NOT NULL
    AND revoked_at IS NULL AND revoked_by IS NULL);
CREATE POLICY campaign_recipient_revoke ON subscriptions.targeted_commercial_offers FOR UPDATE TO pos_platform_app
  USING(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND campaign_id IS NOT NULL AND revoked_at IS NULL)
  WITH CHECK(current_setting('app.targeted_offer_campaign',true)='GLOBAL' AND campaign_id IS NOT NULL AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL);

CREATE TABLE subscriptions.commercial_offer_alert_reads (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  offer_id uuid NOT NULL REFERENCES subscriptions.targeted_commercial_offers(id),
  read_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,membership_id,offer_id),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES tenancy.tenant_memberships(tenant_id,id)
);
ALTER TABLE subscriptions.commercial_offer_alert_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions.commercial_offer_alert_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY commercial_offer_read_own ON subscriptions.commercial_offer_alert_reads FOR SELECT TO pos_platform_app
  USING(tenant_id::text=current_setting('app.tenant_id',true)
    AND membership_id::text=current_setting('app.targeted_offer_reader',true));
CREATE POLICY commercial_offer_ack_own ON subscriptions.commercial_offer_alert_reads FOR INSERT TO pos_platform_app
  WITH CHECK(tenant_id::text=current_setting('app.tenant_id',true)
    AND membership_id::text=current_setting('app.targeted_offer_reader',true) AND EXISTS (
      SELECT 1 FROM subscriptions.targeted_commercial_offers o
      WHERE o.id=offer_id AND o.tenant_id=commercial_offer_alert_reads.tenant_id
        AND o.revoked_at IS NULL AND o.expires_at>statement_timestamp()
    ));
GRANT SELECT,INSERT ON subscriptions.commercial_offer_alert_reads TO pos_platform_app;
