import { readFile } from 'node:fs/promises'
import { type Explicado, clienteLocal, medir, VEZES } from './local.ts'

// Compara cada índice candidato nas mesmas consultas. Cada cenário roda dentro de uma transação
// desfeita no fim, então o banco termina como começou. "npm run medir -- planos" imprime os planos.
const ESCOLHIDO = 'CREATE INDEX medido ON lancamentos (conta_id, criado_em, id) INCLUDE (valor_centavos)'
const CENARIOS: Record<string, string> = {
  'sem índice': '',
  '(conta_id, id)': 'CREATE INDEX medido ON lancamentos (conta_id, id)',
  '(conta_id, criado_em, id)': 'CREATE INDEX medido ON lancamentos (conta_id, criado_em, id)',
  '(conta_id, criado_em, id) + valor': ESCOLHIDO,
  '(criado_em)': 'CREATE INDEX medido ON lancamentos (criado_em)',
  'o escolhido e também (criado_em)': `${ESCOLHIDO}; CREATE INDEX por_data ON lancamentos (criado_em)`,
}

const cliente = clienteLocal(process.env.DATABASE_URL_CARGA)
await cliente.connect()
const ler = (nome: string) => readFile(new URL(`../consultas/${nome}.sql`, import.meta.url), 'utf8')
const antes = await ler('extrato-antes')
const extrato = await ler('extrato')
const saldoEmData = await ler('saldo-em-data')
const relatorio = await ler('relatorio-mensal')
const gravar = await ler('gravar')

const contas = await cliente.query<{ conta_id: string; n: bigint }>(`
  SELECT conta_id, count(*) AS n FROM lancamentos
   WHERE conta_id <> '00000000-0000-0000-0000-000000000001' GROUP BY conta_id ORDER BY n DESC, conta_id`)
const pessoas = { movimentada: contas.rows[0]!, comum: contas.rows[contas.rows.length >> 1]! }
const { rows: datas } = await cliente.query<{ meio: Date }>(
  'SELECT min(criado_em) + (max(criado_em) - min(criado_em)) / 2 AS meio FROM lancamentos',
)
const meio = datas[0]!.meio

const consultas = Object.entries(pessoas).flatMap(([nome, { conta_id: conta }]) => [
  { nome: `extrato antigo, 1ª página, ${nome}`, sql: antes, valores: [conta, null, null, null, 21] },
  { nome: `extrato antigo até 1 ano atrás, ${nome}`, sql: antes, valores: [conta, null, null, meio, 21] },
  { nome: `extrato, 1ª página, ${nome}`, sql: extrato, valores: [conta, null, null, null, 21] },
  { nome: `extrato até 1 ano atrás, ${nome}`, sql: extrato, valores: [conta, null, null, meio, 21] },
  { nome: `saldo em data, ${nome}`, sql: saldoEmData, valores: [conta, meio] },
  { nome: `relatório mensal, ${nome}`, sql: relatorio, valores: [conta] },
])

try {
  const { rows } = await cliente.query('SELECT version()')
  console.log(rows[0].version)
  for (const [nome, { n }] of Object.entries(pessoas)) console.log(`conta ${nome}: ${n} lançamentos`)
  await cliente.query('ANALYZE')

  for (const [cenario, ddl] of Object.entries(CENARIOS)) {
    await cliente.query('BEGIN; DROP INDEX IF EXISTS lancamentos_conta')
    if (ddl) await cliente.query(ddl)
    const tamanho = ddl ? (await cliente.query(`SELECT pg_size_pretty(pg_relation_size('medido')) AS t`)).rows[0].t : '-'
    console.log(`\n## ${cenario} · ${tamanho}`)
    for (const { nome, sql, valores } of consultas) {
      await medir(cliente, nome, sql, valores)
    }
    await cliente.query('ROLLBACK')
  }

  // Por último, porque inserção desfeita deixa linhas mortas na tabela até o VACUUM.
  console.log('\n## gravar 1.000 transferências')
  for (const [cenario, ddl] of Object.entries(CENARIOS)) {
    await cliente.query('BEGIN; DROP INDEX IF EXISTS lancamentos_conta')
    if (ddl) await cliente.query(ddl)
    const tempos: number[] = []
    const wal: number[] = []
    for (let vez = 0; vez <= VEZES; vez++) {
      await cliente.query('SAVEPOINT antes')
      const { rows } = await cliente.query(`EXPLAIN (ANALYZE, WAL, FORMAT JSON) ${gravar}`)
      await cliente.query('ROLLBACK TO antes')
      const { Plan: plano, 'Execution Time': tempo } = rows[0]['QUERY PLAN'][0] as Explicado
      if (vez > 0) tempos.push(tempo) && wal.push(Number(plano['WAL Bytes']))
    }
    await cliente.query('ROLLBACK')
    for (const lista of [tempos, wal]) lista.sort((a, b) => a - b)
    const meio = VEZES >> 1
    console.log(
      `${cenario.padEnd(46)} ${tempos[meio]!.toFixed(1).padStart(7)} ms  ` +
        `(${tempos[0]!.toFixed(1)} a ${tempos.at(-1)!.toFixed(1)})  ${Math.round(wal[meio]! / 1024)} kB de WAL`,
    )
  }
} finally {
  await cliente.query('ROLLBACK')
  await cliente.query('VACUUM (ANALYZE) lancamentos, transacoes, contas')
  await cliente.end()
}
