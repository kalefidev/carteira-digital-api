import { readdir, readFile } from 'node:fs/promises'
import { criarPool } from './banco.ts'

const PASTA = new URL('../../db/migrations/', import.meta.url)

/** Aplica, em ordem, os arquivos .sql que faltam. Cada um roda em uma transação própria. */
export async function migrar(url: string | undefined): Promise<string[]> {
  const pool = criarPool(url, 1)
  const cliente = await pool.connect()
  const aplicadas: string[] = []
  try {
    // Dois deploys ao mesmo tempo: o segundo espera e não encontra nada a fazer.
    await cliente.query(`SELECT pg_advisory_lock(hashtext('carteira:migrations'))`)
    await cliente.query(`
      CREATE TABLE IF NOT EXISTS migrations (
        arquivo text PRIMARY KEY,
        aplicada_em timestamptz NOT NULL DEFAULT now()
      )`)
    const { rows } = await cliente.query<{ arquivo: string }>('SELECT arquivo FROM migrations')
    const feitas = new Set(rows.map((linha) => linha.arquivo))
    const arquivos = (await readdir(PASTA)).filter((nome) => nome.endsWith('.sql')).sort()

    for (const arquivo of arquivos) {
      if (feitas.has(arquivo)) continue
      const sql = await readFile(new URL(arquivo, PASTA), 'utf8')
      try {
        await cliente.query('BEGIN')
        await cliente.query(sql)
        await cliente.query('INSERT INTO migrations (arquivo) VALUES ($1)', [arquivo])
        await cliente.query('COMMIT')
      } catch (erro) {
        await cliente.query('ROLLBACK')
        throw new Error(`falha na migration ${arquivo}`, { cause: erro })
      }
      aplicadas.push(arquivo)
    }
    return aplicadas
  } finally {
    // Fechar a conexão solta a trava consultiva.
    cliente.release(true)
    await pool.end()
  }
}

if (import.meta.main) {
  const aplicadas = await migrar(process.env.DATABASE_URL_DONO)
  console.log(aplicadas.length ? `aplicadas: ${aplicadas.join(', ')}` : 'nada a aplicar')
}
