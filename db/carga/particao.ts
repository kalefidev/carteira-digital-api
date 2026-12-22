import { readFile } from 'node:fs/promises'
import { clienteLocal, medir } from './local.ts'

// Página distante por OFFSET contra cursor, e as consultas do razão na tabela inteira contra a
// dividida por mês. Exige a carga pronta. "npm run medir:particao -- planos" imprime os planos.
const cliente = clienteLocal(process.env.DATABASE_URL_CARGA)
await cliente.connect()
const ler = (caminho: string) => readFile(new URL(caminho, import.meta.url), 'utf8')
const porOffset = await ler('../consultas/extrato-offset.sql')
const extrato = await ler('../consultas/extrato.sql')
const saldoEmData = await ler('../consultas/saldo-em-data.sql')
const relatorio = await ler('../consultas/relatorio-mensal.sql')

const { rows: contas } = await cliente.query<{ conta_id: string }>(`
  SELECT conta_id FROM lancamentos WHERE conta_id <> '00000000-0000-0000-0000-000000000001'
   GROUP BY conta_id ORDER BY count(*) DESC, conta_id`)
const movimentada = contas[0]!.conta_id
const comum = contas[contas.length >> 1]!.conta_id

async function paginas() {
  console.log('\n## conta movimentada, páginas de 20')
  for (const pagina of [1, 100, 1000, 2000]) {
    const pular = (pagina - 1) * 20
    const ultimo = pular
      ? (await cliente.query(porOffset, [movimentada, pular - 1, 1])).rows[0].id
      : null
    await medir(cliente, `página ${pagina}, OFFSET`, porOffset, [movimentada, pular, 21])
    await medir(cliente, `página ${pagina}, cursor`, extrato, [movimentada, ultimo, null, null, 21])
  }
}

async function razao(titulo: string) {
  console.log(`\n## ${titulo}`)
  const { rows } = await cliente.query(`
    SELECT min(criado_em) + (max(criado_em) - min(criado_em)) / 2 AS meio,
           date_trunc('month', max(criado_em)) AS mes,
           (array_agg(transacao_id ORDER BY id))[500001] AS transacao FROM lancamentos`)
  const { meio, mes, transacao } = rows[0]
  for (const [nome, conta] of Object.entries({ movimentada, comum })) {
    await medir(cliente, `extrato, 1ª página, ${nome}`, extrato, [conta, null, null, null, 21])
    await medir(cliente, `extrato até 1 ano atrás, ${nome}`, extrato, [conta, null, null, meio, 21])
    await medir(cliente, `saldo em data, ${nome}`, saldoEmData, [conta, meio])
    await medir(cliente, `relatório mensal, ${nome}`, relatorio, [conta])
  }
  // A conferência que o gatilho de soma zero faz a cada transação.
  await medir(
    cliente,
    'soma de uma transação',
    'SELECT count(*), sum(valor_centavos) FROM lancamentos WHERE transacao_id = $1',
    [transacao],
  )
  // O melhor caso da partição: um mês inteiro, todas as contas.
  await medir(
    cliente,
    'volume do último mês, todas as contas',
    'SELECT sum(valor_centavos) FROM lancamentos WHERE valor_centavos > 0 AND criado_em >= $1',
    [mes],
  )
}

try {
  await paginas()
  await razao('tabela inteira')
  await cliente.query(await ler('particao.sql'))
  // Sem VACUUM a cópia não teria leitura só pelo índice e a comparação seria injusta com ela.
  await cliente.query('VACUUM (ANALYZE) particao.lancamentos')
  await cliente.query('SET search_path = particao, public')
  await razao('dividida por mês')
} finally {
  await cliente.query('DROP SCHEMA IF EXISTS particao CASCADE')
  await cliente.end()
}
