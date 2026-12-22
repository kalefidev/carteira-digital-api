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
