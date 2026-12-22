-- 1 milhão de lançamentos fictícios: 500 mil transações em 24 meses fechados, 2.000 contas de cliente.
-- Roda inteiro em uma transação (carga.ts): se um invariante falhar no fim, nada fica gravado.
SELECT setseed(0.42);

INSERT INTO usuarios (nome, email)
SELECT 'Pessoa Fictícia ' || n, 'carga-' || n || '@exemplo.test' FROM generate_series(1, 2000) n;

CREATE TEMP TABLE numeradas ON COMMIT DROP AS
WITH novas AS (INSERT INTO contas (usuario_id) SELECT id FROM usuarios ORDER BY id RETURNING id)
SELECT row_number() OVER (ORDER BY id)::int AS n, id FROM novas;
ALTER TABLE numeradas ADD PRIMARY KEY (n);

-- As 2.000 primeiras são o depósito inicial de cada conta; depois, 10% depósitos e 90% transferências.
-- A conta 1 é a movimentada: está em 1 de cada 10 transferências, enviando ou recebendo.
CREATE TEMP TABLE movimentos ON COMMIT DROP AS
SELECT n, uuidv7(quando - clock_timestamp()) AS id, quando,
       n <= 2000 OR sorteio < 0.1 AS deposito,
       CASE WHEN n <= 2000 THEN 100000000 ELSE 100 + floor(random() * 50000)::bigint END AS centavos,
       CASE WHEN n <= 2000 THEN n WHEN inverte THEN outra ELSE uma END AS a,
       CASE WHEN inverte THEN uma ELSE outra END AS b
  FROM (
    -- Somar de 1 a 1.999 dá a volta em 2.000 sem nunca cair na própria conta.
    SELECT *, (uma + floor(random() * 1999)::int) % 2000 + 1 AS outra, random() < 0.5 AS inverte
      FROM (SELECT n, random() AS sorteio,
               CASE WHEN random() < 0.1 THEN 1 ELSE 1 + floor(random() * 2000)::int END AS uma,
               date_trunc('month', now()) - interval '24 months'
                 + (date_trunc('month', now()) - (date_trunc('month', now()) - interval '24 months'))
                   * (n / 500001.0) AS quando
          FROM generate_series(1, 500000) n) sorteios) movimentos;

-- Por linha seriam 2,5 milhões de execuções de gatilho. O que eles garantem é refeito e conferido abaixo.
-- Chave estrangeira, UNIQUE e CHECK continuam ligados.
ALTER TABLE transacoes DISABLE TRIGGER exigir_soma_zero;
ALTER TABLE lancamentos DISABLE TRIGGER exigir_soma_zero;
ALTER TABLE lancamentos DISABLE TRIGGER atualizar_saldo;

INSERT INTO transacoes (id, tipo, criada_em)
SELECT id, CASE WHEN deposito THEN 'deposito' ELSE 'transferencia' END, quando FROM movimentos ORDER BY n;

-- Na ordem do tempo, como na vida real: o id cresce junto com a data.
INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos, criado_em)
SELECT m.id, lado.conta_id, lado.valor, m.quando
  FROM movimentos m
  JOIN numeradas a ON a.n = m.a
  JOIN numeradas b ON b.n = m.b
 CROSS JOIN LATERAL (VALUES
   (CASE WHEN m.deposito THEN '00000000-0000-0000-0000-000000000001'::uuid ELSE a.id END, -m.centavos),
   (CASE WHEN m.deposito THEN a.id ELSE b.id END, m.centavos)) lado (conta_id, valor)
 ORDER BY m.n, lado.valor;

UPDATE contas c SET saldo_centavos = s.saldo
  FROM (SELECT conta_id, sum(valor_centavos)::bigint AS saldo FROM lancamentos GROUP BY conta_id) s
 WHERE s.conta_id = c.id;

ALTER TABLE transacoes ENABLE TRIGGER exigir_soma_zero;
ALTER TABLE lancamentos ENABLE TRIGGER exigir_soma_zero;
ALTER TABLE lancamentos ENABLE TRIGGER atualizar_saldo;
