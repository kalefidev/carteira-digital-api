import pg from 'pg'
import '../../src/infra/banco.ts'

const LOCAIS = ['127.0.0.1', 'localhost', '::1']

/** Cliente para os scripts de carga e medição. Recusa qualquer banco que não seja desta máquina. */
export function clienteLocal(url: string | undefined): pg.Client {
  if (!url) throw new Error('DATABASE_URL_CARGA não configurada (veja .env.example)')
  const cliente = new pg.Client({ connectionString: url })
  // O host que o pg vai usar, e não o do texto da URL: "?host=" troca um pelo outro.
  if (!LOCAIS.includes(cliente.host)) throw new Error(`recusado: ${cliente.host} não é local`)
  return cliente
}

export const VEZES = 15

type No = { 'Shared Hit Blocks': number; 'Shared Read Blocks': number; 'WAL Bytes'?: number }
export type Explicado = { Plan: No; 'Execution Time': number }

/** Mostra a mediana de 15 execuções com o cache quente e, com o argumento "planos", o plano de mais uma. */
export async function medir(cliente: pg.Client, nome: string, sql: string, valores: unknown[]) {
  const tempos: number[] = []
  let ultimo: Explicado | undefined
  // A primeira execução só aquece o cache e não conta.
  for (let vez = 0; vez <= VEZES; vez++) {
    const { rows } = await cliente.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, valores)
    ultimo = rows[0]['QUERY PLAN'][0] as Explicado
    if (vez > 0) tempos.push(ultimo['Execution Time'])
  }
  tempos.sort((a, b) => a - b)
  const { 'Shared Hit Blocks': achados, 'Shared Read Blocks': lidos } = ultimo!.Plan
  const [mediana, min, max] = [tempos[VEZES >> 1]!, tempos[0]!, tempos.at(-1)!].map((t) => t.toFixed(3))
  console.log(
    `${nome.padEnd(46)} ${mediana!.padStart(9)} ms  (${min} a ${max})  ${achados + lidos} blocos, ${lidos} fora do cache`,
  )
  if (!process.argv.includes('planos')) return
  const plano = await cliente.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, valores)
  console.log(plano.rows.map((linha) => `    ${linha['QUERY PLAN']}`).join('\n'))
}
