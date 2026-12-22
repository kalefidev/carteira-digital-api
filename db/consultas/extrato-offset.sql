-- O extrato com OFFSET no lugar do cursor, só para comparar. $1 conta, $2 quantos pular, $3 limite.
SELECT l.id, l.transacao_id, t.tipo, t.estorna_id, l.valor_centavos, l.criado_em
  FROM lancamentos l JOIN transacoes t ON t.id = l.transacao_id
 WHERE l.conta_id = $1
 ORDER BY l.criado_em DESC, l.id DESC
OFFSET $2 LIMIT $3
