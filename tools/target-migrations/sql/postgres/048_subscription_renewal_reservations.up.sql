CREATE TABLE subscriptions.subscription_renewal_reservations (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  license_id uuid NOT NULL REFERENCES licensing.licenses(id),
  original_quote_id uuid NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL CHECK (period_end > period_start),
  eligible_until timestamptz NOT NULL,
  regular_minor bigint NOT NULL CHECK (regular_minor BETWEEN 1 AND 9007199254740991),
  discount_minor bigint NOT NULL CHECK (discount_minor > 0 AND discount_minor < regular_minor),
  reserved_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (reserved_at < eligible_until),
  PRIMARY KEY(tenant_id,license_id,period_start,offer_id),
  FOREIGN KEY(tenant_id,company_id,offer_id) REFERENCES subscriptions.commercial_offer_acceptances(tenant_id,company_id,offer_id),
  FOREIGN KEY(tenant_id,company_id,original_quote_id) REFERENCES subscriptions.license_quotes(tenant_id,company_id,id)
);

CREATE FUNCTION subscriptions.guard_subscription_renewal_period()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('renewal-reservation:'||NEW.tenant_id::text||':'||NEW.license_id::text,0));
  IF EXISTS (
    SELECT 1 FROM subscriptions.subscription_renewal_reservations r
    JOIN subscriptions.targeted_commercial_offers o ON o.id=r.offer_id AND o.tenant_id=r.tenant_id AND o.company_id=r.company_id
    WHERE r.tenant_id=NEW.tenant_id AND r.license_id=NEW.license_id AND r.period_start=NEW.period_start
      AND r.offer_id<>NEW.offer_id AND r.eligible_until>statement_timestamp() AND o.revoked_at IS NULL
  ) THEN RAISE EXCEPTION 'Live renewal reservation already exists' USING ERRCODE='P4801'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM licensing.licenses l
    JOIN payments.payments p ON l.commercial_reference='SUBSCRIPTION_PAYMENT:'||p.id::text AND p.status='CONFIRMED'
    JOIN payments.payment_groups g ON g.id=p.payment_group_id AND g.collection_subject_type='SUBSCRIPTION_QUOTE'
    JOIN subscriptions.license_quotes q ON q.id=g.collection_subject_id AND q.tenant_id=l.tenant_id AND q.plan_id=l.plan_id
    JOIN subscriptions.targeted_commercial_offers o ON o.id=NEW.offer_id AND o.tenant_id=q.tenant_id AND o.company_id=q.company_id
    WHERE l.id=NEW.license_id AND l.tenant_id=NEW.tenant_id AND l.deployment_mode='HYBRID'
    AND l.contract_status IN ('ACTIVE','PAST_DUE') AND l.not_before<=statement_timestamp() AND l.expires_at=NEW.period_start
    AND q.id=NEW.original_quote_id AND q.company_id=NEW.company_id AND q.total_minor=NEW.regular_minor
    AND NEW.discount_minor=trunc((q.pricing_snapshot->'offer'->>'price_minor')::numeric*o.discount_percent/100)
    AND NEW.period_end=(((NEW.period_start AT TIME ZONE 'UTC')+
      CASE q.pricing_snapshot->'offer'->>'billing_model' WHEN 'MONTHLY' THEN interval '1 month' WHEN 'ANNUAL' THEN interval '12 months' ELSE NULL END
    ) AT TIME ZONE 'UTC')
    AND q.currency_code='COP' AND q.currency_exponent=2 AND o.kind='EARLY_PAYMENT'
    AND o.revoked_at IS NULL AND o.expires_at>statement_timestamp()
    AND NEW.eligible_until=least(o.expires_at,((l.expires_at AT TIME ZONE 'America/Bogota')::date+1)::timestamp AT TIME ZONE 'America/Bogota')
  ) THEN RAISE EXCEPTION 'Invalid renewal source or period'; END IF;
  RETURN NEW;
END $guard$;

CREATE TRIGGER subscription_renewal_source BEFORE INSERT ON subscriptions.subscription_renewal_reservations
 FOR EACH ROW EXECUTE FUNCTION subscriptions.guard_subscription_renewal_period();
CREATE TRIGGER subscription_renewal_immutable BEFORE UPDATE OR DELETE ON subscriptions.subscription_renewal_reservations
 FOR EACH ROW EXECUTE FUNCTION audit.reject_append_only_mutation();
CREATE TRIGGER subscription_renewal_no_truncate BEFORE TRUNCATE ON subscriptions.subscription_renewal_reservations
 FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_append_only_mutation();

ALTER TABLE subscriptions.subscription_renewal_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions.subscription_renewal_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY renewal_reservation_business ON subscriptions.subscription_renewal_reservations FOR ALL TO pos_platform_app
 USING (tenant_id::text=current_setting('app.tenant_id',true) AND EXISTS (
   SELECT 1 FROM subscriptions.targeted_commercial_offers o WHERE o.id=offer_id AND o.tenant_id=subscription_renewal_reservations.tenant_id
     AND o.company_id=subscription_renewal_reservations.company_id
 ));
CREATE POLICY renewal_reservation_owner ON subscriptions.subscription_renewal_reservations FOR SELECT TO pos_schema_owner USING (true);
REVOKE ALL ON FUNCTION subscriptions.guard_subscription_renewal_period() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION subscriptions.guard_subscription_renewal_period() TO pos_platform_app;
GRANT SELECT,INSERT ON subscriptions.subscription_renewal_reservations TO pos_platform_app;
