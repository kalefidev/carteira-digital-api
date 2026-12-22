-- Razão contábil em partidas dobradas. Exige PostgreSQL 18 (uuidv7) e o papel de db/papeis.sql.

CREATE TABLE usuarios (
  id        uuid PRIMARY KEY DEFAULT uuidv7(),
  nome      text NOT NULL CHECK (nome <> ''),
  email     text NOT NULL UNIQUE CHECK (email = lower(email)),
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contas (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  usuario_id     uuid REFERENCES usuarios,
  tipo           text NOT NULL DEFAULT 'cliente' CHECK (tipo IN ('cliente', 'externa')),
  -- Cópia da soma dos lançamentos, mantida só pelo gatilho atualizar_saldo.
  saldo_centavos bigint NOT NULL DEFAULT 0,
  criada_em      timestamptz NOT NULL DEFAULT now(),
  atualizada_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contas_saldo_nao_negativo CHECK (tipo = 'externa' OR saldo_centavos >= 0),
  CONSTRAINT contas_dono CHECK ((tipo = 'externa') = (usuario_id IS NULL))
);

-- Contrapartida dos depósitos: o dinheiro que entra na carteira sai daqui, por isso pode ser negativa.
INSERT INTO contas (id, tipo) VALUES ('00000000-0000-0000-0000-000000000001', 'externa');

CREATE TABLE transacoes (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  tipo       text NOT NULL CHECK (tipo IN ('deposito', 'transferencia', 'estorno')),
  -- UNIQUE: uma transação só pode ser estornada uma vez.
  estorna_id uuid UNIQUE REFERENCES transacoes,
  criada_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transacoes_estorno CHECK ((tipo = 'estorno') = (estorna_id IS NOT NULL))
);

CREATE TABLE lancamentos (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transacao_id   uuid NOT NULL REFERENCES transacoes,
  conta_id       uuid NOT NULL REFERENCES contas,
  -- Positivo credita a conta, negativo debita.
  valor_centavos bigint NOT NULL CHECK (valor_centavos <> 0),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  -- Impede transferir para a própria conta e serve de índice para somar a transação.
  UNIQUE (transacao_id, conta_id)
);

CREATE TABLE chaves_idempotencia (
  usuario_id   uuid NOT NULL REFERENCES usuarios,
  chave        text NOT NULL CHECK (length(chave) BETWEEN 1 AND 255),
  -- O que foi pedido, para recusar a mesma chave com outro conteúdo.
  pedido       jsonb NOT NULL,
  -- Adiada: a chave é gravada antes da transação, para o pedido repetido esperar aqui.
  transacao_id uuid NOT NULL UNIQUE REFERENCES transacoes DEFERRABLE INITIALLY DEFERRED,
  criada_em    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, chave)
);

-- SECURITY DEFINER: roda como dono da tabela, porque a aplicação não pode escrever no saldo.
CREATE FUNCTION atualizar_saldo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE contas
     SET saldo_centavos = saldo_centavos + NEW.valor_centavos, atualizada_em = now()
   WHERE id = NEW.conta_id;
  RETURN NULL;
END $$;

CREATE TRIGGER atualizar_saldo AFTER INSERT ON lancamentos
  FOR EACH ROW EXECUTE FUNCTION atualizar_saldo();

-- Adiado até o COMMIT: no meio da transação a soma ainda não é zero.
CREATE FUNCTION exigir_soma_zero() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF quantidade < 2 OR soma <> 0 THEN
    RAISE EXCEPTION 'transação % com % lançamento(s) somando %', id_transacao, quantidade, soma
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transacao_soma_zero';
  END IF;
  RETURN NULL;
END $$;

-- Em transacoes pega a transação sem lançamento; em lancamentos, o acréscimo feito depois.
CREATE CONSTRAINT TRIGGER exigir_soma_zero AFTER INSERT ON transacoes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION exigir_soma_zero();
CREATE CONSTRAINT TRIGGER exigir_soma_zero AFTER INSERT ON lancamentos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION exigir_soma_zero();

-- A aplicação só acrescenta. Sem UPDATE nem DELETE no razão, correção é estorno.
GRANT SELECT ON usuarios, contas, transacoes, lancamentos, chaves_idempotencia TO carteira_app;
GRANT INSERT ON usuarios, transacoes, lancamentos, chaves_idempotencia TO carteira_app;
-- Por coluna: não dá para criar conta com saldo nem do tipo que pode ficar negativo.
GRANT INSERT (usuario_id) ON contas TO carteira_app;
-- SELECT ... FOR UPDATE exige UPDATE em ao menos uma coluna; esta não vale dinheiro.
GRANT UPDATE (atualizada_em) ON contas TO carteira_app;
