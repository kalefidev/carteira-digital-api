-- Quanto havia na conta $1 no instante $2.
SELECT coalesce(sum(valor_centavos), 0)::bigint AS saldo_centavos
  FROM lancamentos
 WHERE conta_id = $1 AND criado_em < $2
