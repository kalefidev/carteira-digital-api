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
