-- Chave de idempotência da abertura de conta. Nula nas contas criadas antes disto.
ALTER TABLE contas ADD COLUMN chave text CHECK (length(chave) BETWEEN 1 AND 255);
ALTER TABLE contas ADD CONSTRAINT contas_chave_unica UNIQUE (usuario_id, chave);
GRANT INSERT (chave) ON contas TO carteira_app;

-- "Pelo menos 2" deixava acrescentar outro par de soma zero a uma transação antiga. Depósito,
-- transferência e estorno têm exatamente 2 lados, então um terceiro lançamento é sempre erro.
CREATE OR REPLACE FUNCTION exigir_soma_zero() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  id_transacao uuid;
  quantidade bigint;
  soma numeric;
BEGIN
  IF TG_TABLE_NAME = 'transacoes' THEN
    id_transacao := NEW.id;
  ELSE
    id_transacao := NEW.transacao_id;
  END IF;
  SELECT count(*), coalesce(sum(valor_centavos), 0) INTO quantidade, soma
    FROM lancamentos WHERE transacao_id = id_transacao;
  IF quantidade <> 2 OR soma <> 0 THEN
    RAISE EXCEPTION 'transação % com % lançamento(s) somando %', id_transacao, quantidade, soma
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transacao_soma_zero';
  END IF;
  RETURN NULL;
END $$;
