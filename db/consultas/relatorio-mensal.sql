-- Entradas, saídas e saldo no fim de cada mês da conta $1. A janela acumula os totais já agrupados.
SELECT date_trunc('month', criado_em, 'America/Sao_Paulo') AS mes,
       coalesce(sum(valor_centavos) FILTER (WHERE valor_centavos > 0), 0)::bigint AS entradas,
       coalesce(sum(valor_centavos) FILTER (WHERE valor_centavos < 0), 0)::bigint AS saidas,
       sum(sum(valor_centavos)) OVER (ORDER BY date_trunc('month', criado_em, 'America/Sao_Paulo'))::bigint
         AS saldo_no_fim
  FROM lancamentos
 WHERE conta_id = $1
 GROUP BY mes
 ORDER BY mes
