-- A mesma consulta de src/aplicacao/contas.ts. $1 conta, $2 cursor, $3 de, $4 até, $5 limite.
SELECT l.id, l.transacao_id, t.tipo, t.estorna_id, l.valor_centavos, l.criado_em
  FROM lancamentos l JOIN transacoes t ON t.id = l.transacao_id
 WHERE l.conta_id = $1
   AND ($2::bigint IS NULL OR (l.criado_em, l.id) <
        ((SELECT criado_em FROM lancamentos WHERE id = $2 AND conta_id = $1), $2))
   AND ($3::timestamptz IS NULL OR l.criado_em >= $3)
   AND ($4::timestamptz IS NULL OR l.criado_em < $4)
 ORDER BY l.criado_em DESC, l.id DESC
 LIMIT $5
