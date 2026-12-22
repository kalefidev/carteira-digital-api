-- Como o extrato era antes de docs/desempenho.md, em ordem de id. Fica só para a comparação.
SELECT l.id, l.transacao_id, t.tipo, t.estorna_id, l.valor_centavos, l.criado_em
  FROM lancamentos l JOIN transacoes t ON t.id = l.transacao_id
 WHERE l.conta_id = $1
   AND ($2::bigint IS NULL OR l.id < $2)
   AND ($3::timestamptz IS NULL OR l.criado_em >= $3)
   AND ($4::timestamptz IS NULL OR l.criado_em < $4)
 ORDER BY l.id DESC
 LIMIT $5
