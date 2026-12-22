-- O razão inteiro. Usada depois da carga e depois de restaurar um backup.
SELECT
  (SELECT count(*) FROM usuarios) AS usuarios,
  (SELECT count(*) FROM contas) AS contas,
  (SELECT count(*) FROM transacoes) AS transacoes,
  (SELECT count(*) FROM lancamentos) AS lancamentos,
  (SELECT coalesce(sum(valor_centavos), 0)::bigint FROM lancamentos) AS soma_de_tudo,
  (SELECT count(*) FROM (
     SELECT 1 FROM transacoes t LEFT JOIN lancamentos l ON l.transacao_id = t.id
     GROUP BY t.id HAVING count(l.id) <> 2 OR sum(l.valor_centavos) <> 0) x) AS transacoes_erradas,
  (SELECT count(*) FROM (
     SELECT 1 FROM contas c LEFT JOIN lancamentos l ON l.conta_id = c.id
     GROUP BY c.id HAVING c.saldo_centavos <> coalesce(sum(l.valor_centavos), 0)) x) AS saldos_errados,
  (SELECT count(*) FROM pg_trigger
    WHERE tgname IN ('exigir_soma_zero', 'atualizar_saldo') AND tgenabled = 'O') AS gatilhos_ligados;
