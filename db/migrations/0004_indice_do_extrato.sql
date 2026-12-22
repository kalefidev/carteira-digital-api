-- Extrato, saldo em data passada e relatório mensal usam este índice. Medidas em docs/desempenho.md.
-- O valor vai junto para somar sem visitar a tabela.
CREATE INDEX lancamentos_conta ON lancamentos (conta_id, criado_em, id) INCLUDE (valor_centavos);
