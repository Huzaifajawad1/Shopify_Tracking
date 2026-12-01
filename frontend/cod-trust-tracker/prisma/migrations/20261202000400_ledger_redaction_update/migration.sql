-- Customer redaction must anonymise order-linked ledger text without touching money.
-- Under the transaction-local ledger.allow_redaction flag, UPDATE is allowed only when every
-- column other than the free-text identifiers is unchanged. Without the flag rows stay append-only.
CREATE OR REPLACE FUNCTION "ledger_reject_change"() RETURNS trigger AS $$
BEGIN
  IF current_setting('ledger.allow_redaction', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
      AND (to_jsonb(NEW) - ARRAY['reference', 'sourceId', 'note']) = (to_jsonb(OLD) - ARRAY['reference', 'sourceId', 'note']) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only; record a reversal entry instead', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
