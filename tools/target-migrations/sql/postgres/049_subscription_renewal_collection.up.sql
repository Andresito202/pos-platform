CREATE TABLE subscriptions.subscription_renewal_collections (
  quote_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  license_id uuid NOT NULL,
  period_start timestamptz NOT NULL,
  offer_id uuid NOT NULL,
  UNIQUE(tenant_id,license_id,period_start),
  FOREIGN KEY(tenant_id,company_id,quote_id) REFERENCES subscriptions.license_quotes(tenant_id,company_id,id),
  FOREIGN KEY(tenant_id,license_id,period_start,offer_id)
    REFERENCES subscriptions.subscription_renewal_reservations(tenant_id,license_id,period_start,offer_id)
);

CREATE TABLE subscriptions.subscription_renewal_settlements (
  quote_id uuid PRIMARY KEY REFERENCES subscriptions.subscription_renewal_collections(quote_id),
  payment_id uuid NOT NULL UNIQUE REFERENCES payments.payments(id),
  bank_transfer_fingerprint text NOT NULL UNIQUE CHECK(bank_transfer_fingerprint ~ '^[a-f0-9]{64}$'),
  settled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE licensing.license_capacity_successors (
  activation_id uuid NOT NULL,
  license_id uuid NOT NULL,
  renewal_quote_id uuid NOT NULL REFERENCES subscriptions.subscription_renewal_settlements(quote_id),
  license_version bigint NOT NULL CHECK(license_version>0),
  canonical_payload jsonb NOT NULL CHECK(jsonb_typeof(canonical_payload)='object'),
  payload_checksum bytea NOT NULL CHECK(octet_length(payload_checksum)=32),
  signature bytea NOT NULL CHECK(octet_length(signature)=64),
  PRIMARY KEY(activation_id,renewal_quote_id),
  UNIQUE(license_id,license_version),
  FOREIGN KEY(license_id,activation_id) REFERENCES licensing.license_activations(license_id,id)
);

DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions.subscription_renewal_collections','subscriptions.subscription_renewal_settlements','licensing.license_capacity_successors'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY renewal_central ON %s FOR ALL TO pos_platform_app USING (true) WITH CHECK (true)',t);
    EXECUTE format('CREATE POLICY renewal_owner ON %s FOR SELECT TO pos_schema_owner USING (true)',t);
    EXECUTE format('GRANT SELECT,INSERT ON %s TO pos_platform_app',t);
    EXECUTE format('CREATE TRIGGER renewal_history BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION audit.reject_append_only_mutation()',t);
    EXECUTE format('CREATE TRIGGER renewal_no_truncate BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_append_only_mutation()',t);
  END LOOP;
END $policies$;
