-- 1.000 transferências de uma vez, para medir o que cada índice custa na escrita. É sempre desfeita.
WITH pares AS (
  SELECT uuidv7() AS transacao, id AS origem, lead(id) OVER (ORDER BY id) AS destino
    FROM (SELECT id FROM contas WHERE tipo = 'cliente' ORDER BY id LIMIT 1001) c
), novas AS (
  INSERT INTO transacoes (id, tipo) SELECT transacao, 'transferencia' FROM pares WHERE destino IS NOT NULL
)
INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos)
SELECT transacao, conta, valor
  FROM pares CROSS JOIN LATERAL (VALUES (origem, -1), (destino, 1)) lado (conta, valor)
 WHERE destino IS NOT NULL
