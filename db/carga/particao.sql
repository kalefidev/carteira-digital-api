-- Cópia de lancamentos dividida por mês, em outro esquema. Com o search_path trocado, as mesmas
-- consultas passam a ler daqui. particao.ts apaga o esquema no fim.
CREATE SCHEMA particao;
CREATE TABLE particao.lancamentos (
  id             bigint NOT NULL,
  transacao_id   uuid NOT NULL,
  conta_id       uuid NOT NULL,
  valor_centavos bigint NOT NULL,
  criado_em      timestamptz NOT NULL,
  -- Toda restrição única precisa incluir a coluna da partição. Estas duas ficam mais fracas que as originais.
  PRIMARY KEY (id, criado_em),
  UNIQUE (transacao_id, conta_id, criado_em)
) PARTITION BY RANGE (criado_em);

DO $$
DECLARE inicio timestamptz;
BEGIN
  FOR inicio IN
    SELECT generate_series(date_trunc('month', min(criado_em)), max(criado_em), interval '1 month')
      FROM public.lancamentos
  LOOP
    EXECUTE format('CREATE TABLE particao.%I PARTITION OF particao.lancamentos FOR VALUES FROM (%L) TO (%L)',
      'lancamentos_' || to_char(inicio, 'YYYY_MM'), inicio, inicio + interval '1 month');
  END LOOP;
END $$;

INSERT INTO particao.lancamentos SELECT id, transacao_id, conta_id, valor_centavos, criado_em
  FROM public.lancamentos ORDER BY id;
CREATE INDEX ON particao.lancamentos (conta_id, criado_em, id) INCLUDE (valor_centavos);
