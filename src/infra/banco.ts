import pg from 'pg'

// Por padrão o pg devolve bigint como texto; dinheiro aqui é sempre BigInt, nunca number.
pg.types.setTypeParser(pg.types.builtins.INT8, BigInt)

export function criarPool(url: string | undefined, max = 10): pg.Pool {
  if (!url) throw new Error('URL do banco não configurada (veja .env.example)')
  const pool = new pg.Pool({ connectionString: url, max })
  // Conexão ociosa que cai emite 'error'; sem ouvinte, o processo inteiro morre.
  pool.on('error', (erro) => console.error('conexão ociosa perdida:', erro.message))
  return pool
}

/** Executa `fn` entre BEGIN e COMMIT na mesma conexão. Qualquer erro desfaz tudo. */
export async function emTransacao<T>(pool: pg.Pool, fn: (cliente: pg.PoolClient) => Promise<T>): Promise<T> {
  const cliente = await pool.connect()
  let quebrada: Error | undefined
  // Fora do pool ninguém ouve o 'error' da conexão, e evento sem ouvinte derruba o processo.
  const aoQuebrar = (erro: Error) => {
    quebrada = erro
  }
  cliente.on('error', aoQuebrar)
  try {
    await cliente.query('BEGIN')
    const resultado = await fn(cliente)
    await cliente.query('COMMIT')
    return resultado
  } catch (erro) {
    await cliente.query('ROLLBACK').catch(aoQuebrar)
    throw erro
  } finally {
    cliente.off('error', aoQuebrar)
    // Com erro, o pool descarta a conexão em vez de reaproveitar.
    cliente.release(quebrada)
  }
}
