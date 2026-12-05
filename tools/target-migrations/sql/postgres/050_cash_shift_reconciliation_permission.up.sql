INSERT INTO "authorization".permissions
  (id,code,module,description,status,created_at)
VALUES ('01900000-0000-7050-8000-000000000001','CASH_SHIFT_RECONCILIATION_READ',
  'CASH','Read committed cash reconciliations within the authorized business scope','ACTIVE',now());

INSERT INTO "authorization".role_permission_grants
  (id,role_id,permission_id,grant_version,status,valid_from,created_at)
SELECT ('01900000-0000-7050-8000-'||lpad((row_number() OVER(ORDER BY r.code)+1)::text,12,'0'))::uuid,
  r.id,'01900000-0000-7050-8000-000000000001',1,'ACTIVE',now(),now()
FROM "authorization".roles r
WHERE r.code IN ('OWNER','GENERAL_ADMIN','SUPERVISOR') AND r.scope_type='BUSINESS' AND r.status='ACTIVE';

DO $$ BEGIN
  IF (SELECT count(DISTINCT r.code) FROM "authorization".roles r
      JOIN "authorization".role_permission_grants g ON g.role_id=r.id
      WHERE g.permission_id='01900000-0000-7050-8000-000000000001')<>3
  THEN RAISE EXCEPTION 'Cash reconciliation requires the three existing business roles'; END IF;
END $$;
