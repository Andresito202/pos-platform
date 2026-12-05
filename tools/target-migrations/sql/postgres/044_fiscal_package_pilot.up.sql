-- Pilot intake is separate from the existing package ledger. A receipt is not
-- a package: only verified partner-panel evidence may create the ledger row.
CREATE TABLE fiscal.package_pilot_orders (
  id uuid PRIMARY KEY CHECK (platform.is_uuid_v7(id)),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  tax_id text NOT NULL CHECK (tax_id ~ '^[0-9]{5,15}$'),
  order_id text NOT NULL UNIQUE CHECK (length(order_id) BETWEEN 1 AND 96),
  payment_reference text NOT NULL UNIQUE CHECK (length(payment_reference) BETWEEN 1 AND 96),
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
  paid_at timestamptz NOT NULL,
  paid_cop bigint NOT NULL CHECK (paid_cop > 0),
  document_count integer NOT NULL REFERENCES fiscal.document_package_offers(document_count),
  state text NOT NULL DEFAULT 'AWAITING_PROVIDER' CHECK (state IN ('AWAITING_PROVIDER','ENABLED','SUSPENDED')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  purchase_id uuid,
  provider_reference text UNIQUE CHECK (provider_reference IS NULL OR length(provider_reference) BETWEEN 1 AND 120),
  expires_at timestamptz,
  certificate_expires_at timestamptz,
  UNIQUE (tenant_id,company_id,id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES organization.companies(tenant_id,id),
  FOREIGN KEY (tenant_id,company_id,purchase_id) REFERENCES fiscal.document_package_purchases(tenant_id,company_id,id),
  CHECK ((state = 'AWAITING_PROVIDER' AND version=1 AND purchase_id IS NULL AND provider_reference IS NULL AND expires_at IS NULL AND certificate_expires_at IS NULL)
      OR (((state='ENABLED' AND version=2) OR (state='SUSPENDED' AND version=3)) AND purchase_id IS NOT NULL AND purchase_id=id AND provider_reference IS NOT NULL AND expires_at IS NOT NULL AND certificate_expires_at IS NOT NULL))
);
CREATE TABLE fiscal.package_pilot_events (
  id uuid PRIMARY KEY CHECK (platform.is_uuid_v7(id)),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  order_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES identity.users(id),
  version integer NOT NULL CHECK (version > 1),
  previous_state text NOT NULL,
  next_state text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('PROVIDER_EVIDENCE_VERIFIED','CUSTOMER_REQUEST','REVIEW_REQUIRED')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,company_id,order_id,version),
  FOREIGN KEY (tenant_id,company_id,order_id) REFERENCES fiscal.package_pilot_orders(tenant_id,company_id,id),
  CHECK ((previous_state='AWAITING_PROVIDER' AND next_state='ENABLED' AND reason='PROVIDER_EVIDENCE_VERIFIED')
      OR (previous_state='ENABLED' AND next_state='SUSPENDED' AND reason IN ('CUSTOMER_REQUEST','REVIEW_REQUIRED')))
);
ALTER TABLE fiscal.package_pilot_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE fiscal.package_pilot_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_pilot_orders_scope ON fiscal.package_pilot_orders TO pos_platform_app,pos_schema_owner
  USING (tenant_id=platform.current_tenant_id() AND company_id::text=current_setting('app.company_id',true))
  WITH CHECK (tenant_id=platform.current_tenant_id() AND company_id::text=current_setting('app.company_id',true));
ALTER TABLE fiscal.package_pilot_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE fiscal.package_pilot_events FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_pilot_events_scope ON fiscal.package_pilot_events TO pos_platform_app
  USING (tenant_id=platform.current_tenant_id() AND company_id::text=current_setting('app.company_id',true))
  WITH CHECK (tenant_id=platform.current_tenant_id() AND company_id::text=current_setting('app.company_id',true));
GRANT SELECT, INSERT ON fiscal.package_pilot_orders TO pos_platform_app;
GRANT UPDATE (state,version,purchase_id,provider_reference,expires_at,certificate_expires_at) ON fiscal.package_pilot_orders TO pos_platform_app;
GRANT SELECT, INSERT ON fiscal.package_pilot_events TO pos_platform_app;

-- Protect the existing reserve path without touching the accepted/release
-- transitions. Older manually provisioned packages do not enter the pilot.
CREATE FUNCTION fiscal.check_pilot_reservation_is_enabled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE order_row fiscal.package_pilot_orders%ROWTYPE;
BEGIN
  IF NEW.state <> 'RESERVED' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.state='RESERVED' THEN RETURN NEW; END IF;
  END IF;
  SELECT * INTO order_row FROM fiscal.package_pilot_orders
    WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND purchase_id=NEW.purchase_id
    FOR SHARE;
  IF FOUND AND (order_row.state<>'ENABLED' OR order_row.expires_at<=clock_timestamp()
      OR order_row.certificate_expires_at<=clock_timestamp()) THEN
    RAISE EXCEPTION 'FISCAL_PILOT_RESERVATION_DISABLED';
  END IF;
  RETURN NEW;
END;
$body$;
REVOKE ALL ON FUNCTION fiscal.check_pilot_reservation_is_enabled() FROM PUBLIC;
CREATE TRIGGER fiscal_pilot_reservation_guard BEFORE INSERT OR UPDATE OF state ON fiscal.document_package_reservations
  FOR EACH ROW EXECUTE FUNCTION fiscal.check_pilot_reservation_is_enabled();
