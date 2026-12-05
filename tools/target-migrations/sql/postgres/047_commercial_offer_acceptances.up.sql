ALTER TABLE subscriptions.targeted_commercial_offers
  ADD CONSTRAINT targeted_offer_scope_key UNIQUE(tenant_id,company_id,id);

CREATE TABLE subscriptions.commercial_offer_acceptances (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  accepted_by uuid NOT NULL REFERENCES identity.users(id),
  accepted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant_id,company_id,offer_id),
  FOREIGN KEY (tenant_id,company_id,offer_id)
    REFERENCES subscriptions.targeted_commercial_offers(tenant_id,company_id,id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES tenancy.tenant_memberships(tenant_id,id)
);
ALTER TABLE subscriptions.commercial_offer_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions.commercial_offer_acceptances FORCE ROW LEVEL SECURITY;
CREATE POLICY offer_acceptance_read ON subscriptions.commercial_offer_acceptances FOR SELECT TO pos_platform_app
  USING (current_setting('app.targeted_offer_campaign',true)='GLOBAL' OR (
    tenant_id::text=current_setting('app.tenant_id',true) AND EXISTS (
      SELECT 1 FROM subscriptions.targeted_commercial_offers o
      WHERE o.id=offer_id AND o.tenant_id=commercial_offer_acceptances.tenant_id
        AND o.company_id=commercial_offer_acceptances.company_id AND o.campaign_id IS NOT NULL
    )
  ));
CREATE POLICY offer_acceptance_create ON subscriptions.commercial_offer_acceptances FOR INSERT TO pos_platform_app
  WITH CHECK (tenant_id::text=current_setting('app.tenant_id',true)
    AND membership_id::text=current_setting('app.targeted_offer_reader',true) AND EXISTS (
      SELECT 1 FROM tenancy.tenant_memberships m
      WHERE m.tenant_id=commercial_offer_acceptances.tenant_id AND m.id=membership_id
        AND m.user_id=accepted_by AND m.status='ACTIVE'
    ) AND EXISTS (
      SELECT 1 FROM subscriptions.targeted_commercial_offers o
      WHERE o.id=offer_id AND o.tenant_id=commercial_offer_acceptances.tenant_id
        AND o.company_id=commercial_offer_acceptances.company_id AND o.campaign_id IS NOT NULL
        AND o.revoked_at IS NULL AND o.expires_at>statement_timestamp()
    ));
GRANT SELECT,INSERT ON subscriptions.commercial_offer_acceptances TO pos_platform_app;

-- Acceptance and withdrawal share the same transaction lock. No code can
-- accept an already committed withdrawal based on a stale browser.
CREATE FUNCTION subscriptions.lock_offer_acceptance_during_withdrawal()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $lock$
BEGIN
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('offer-acceptance:'||COALESCE(OLD.campaign_id,OLD.id)::text,0));
  END IF;
  RETURN NEW;
END $lock$;
CREATE TRIGGER targeted_offer_acceptance_withdrawal_order
  BEFORE UPDATE OF revoked_at ON subscriptions.targeted_commercial_offers
  FOR EACH ROW EXECUTE FUNCTION subscriptions.lock_offer_acceptance_during_withdrawal();
