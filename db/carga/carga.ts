import { readFile } from 'node:fs/promises'
import { migrar } from '../../src/infra/migrar.ts'
import { clienteLocal } from './local.ts'

const ler = (arquivo: string) => readFile(new URL(arquivo, import.meta.url), 'utf8')

const url = process.env.DATABASE_URL_CARGA
const cliente = clienteLocal(url)
await migrar(url)
await cliente.connect()
try {
  const { rows } = await cliente.query('SELECT 1 FROM usuarios LIMIT 1')
  if (rows.length) throw new Error('recusado: o banco já tem dados; a carga só entra em banco novo')

  await cliente.query('BEGIN')
  await cliente.query(await ler('carga.sql'))
  const total = (await cliente.query(await ler('invariantes.sql'))).rows[0]
  console.log(total)
  if (
    total.lancamentos !== 1_000_000n ||
    total.soma_de_tudo !== 0n ||
    total.transacoes_erradas !== 0n ||
    total.saldos_errados !== 0n ||
    total.gatilhos_ligados !== 3n
  ) {
    throw new Error('invariante quebrado: carga desfeita')
  }
  await cliente.query('COMMIT')
  await cliente.query('VACUUM (ANALYZE)')
} finally {
  // Sem COMMIT, fechar a conexão desfaz tudo.
  await cliente.end()
}
