CREATE TABLE subscriptions.targeted_commercial_offers (
  id uuid PRIMARY KEY CHECK (platform.is_uuid_v7(id)),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('EARLY_PAYMENT', 'SPECIAL_OFFER')),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 100),
  terms text NOT NULL CHECK (char_length(btrim(terms)) BETWEEN 8 AND 1200),
  discount_percent smallint NOT NULL CHECK (discount_percent IN (5,10,15)),
  published_by uuid NOT NULL REFERENCES identity.users(id),
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_by uuid REFERENCES identity.users(id),
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, company_id) REFERENCES organization.companies(tenant_id, id),
  CHECK (expires_at > published_at AND expires_at <= published_at + interval '90 days'),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL)),
  CHECK (revoked_at IS NULL OR revoked_at >= published_at)
);
CREATE INDEX targeted_offers_company_recent
  ON subscriptions.targeted_commercial_offers (tenant_id, company_id, published_at DESC, id DESC);
CREATE INDEX targeted_offers_inbox_recent
  ON subscriptions.targeted_commercial_offers (tenant_id, published_at DESC, id DESC)
  WHERE revoked_at IS NULL;
ALTER TABLE subscriptions.targeted_commercial_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions.targeted_commercial_offers FORCE ROW LEVEL SECURITY;

CREATE POLICY targeted_offer_select ON subscriptions.targeted_commercial_offers
  FOR SELECT TO pos_platform_app
  USING (tenant_id::text = current_setting('app.tenant_id', true) AND (
    current_setting('app.targeted_offer_writer', true) = 'global-authorized' OR EXISTS (
      SELECT 1
      FROM "authorization".user_role_assignments a
      JOIN "authorization".roles r ON r.id = a.role_id
       AND r.scope_type = 'BUSINESS' AND r.status = 'ACTIVE' AND r.code IN ('OWNER','GENERAL_ADMIN')
      WHERE a.tenant_id = targeted_commercial_offers.tenant_id AND a.company_id = targeted_commercial_offers.company_id
        AND a.tenant_membership_id::text = current_setting('app.targeted_offer_reader', true)
        AND a.branch_id IS NULL AND a.status = 'ACTIVE' AND a.valid_from <= statement_timestamp()
        AND (a.valid_until IS NULL OR a.valid_until > statement_timestamp())
    )
  ));
CREATE POLICY targeted_offer_insert ON subscriptions.targeted_commercial_offers
  FOR INSERT TO pos_platform_app
  WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true)
    AND current_setting('app.targeted_offer_writer', true) = 'global-authorized'
    AND revoked_at IS NULL AND revoked_by IS NULL);
CREATE POLICY targeted_offer_revoke ON subscriptions.targeted_commercial_offers
  FOR UPDATE TO pos_platform_app
  USING (tenant_id::text = current_setting('app.tenant_id', true)
    AND current_setting('app.targeted_offer_writer', true) = 'global-authorized'
    AND revoked_at IS NULL)
  WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true)
    AND current_setting('app.targeted_offer_writer', true) = 'global-authorized'
    AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL);

REVOKE ALL ON subscriptions.targeted_commercial_offers FROM PUBLIC, pos_platform_app;
GRANT SELECT, INSERT ON subscriptions.targeted_commercial_offers TO pos_platform_app;
GRANT UPDATE (revoked_at, revoked_by) ON subscriptions.targeted_commercial_offers TO pos_platform_app;
