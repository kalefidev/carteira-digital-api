import { randomUUID } from 'node:crypto'
import type pg from 'pg'

// Os testes não limpam o banco: cada um cria as próprias contas. Assim a soma zero é
// conferida sobre tudo o que todas as execuções já gravaram.

export type ContaDeTeste = { usuarioId: string; contaId: string }

export async function criarConta(pool: pg.Pool): Promise<ContaDeTeste> {
  const usuario = await pool.query<{ id: string }>(
    'INSERT INTO usuarios (nome, email) VALUES ($1, $2) RETURNING id',
    ['Pessoa Fictícia', `${randomUUID()}@exemplo.test`],
  )
  const usuarioId = usuario.rows[0]!.id
  const conta = await pool.query<{ id: string }>(
    'INSERT INTO contas (usuario_id) VALUES ($1) RETURNING id',
    [usuarioId],
  )
  return { usuarioId, contaId: conta.rows[0]!.id }
}

export async function saldoDe(pool: pg.Pool, contaId: string): Promise<bigint> {
  const { rows } = await pool.query<{ saldo_centavos: bigint }>(
    'SELECT saldo_centavos FROM contas WHERE id = $1',
    [contaId],
  )
  return rows[0]!.saldo_centavos
}

/** Três invariantes do razão inteiro. Tudo tem que ser zero. */
export async function auditar(pool: pg.Pool) {
  const { rows } = await pool.query<Record<string, bigint>>(`
    SELECT
      (SELECT coalesce(sum(valor_centavos), 0)::bigint FROM lancamentos) AS soma_de_tudo,
      (SELECT count(*) FROM (
         SELECT 1 FROM transacoes t LEFT JOIN lancamentos l ON l.transacao_id = t.id
         GROUP BY t.id HAVING count(l.id) < 2 OR sum(l.valor_centavos) <> 0) x
      ) AS transacoes_desbalanceadas,
      (SELECT count(*) FROM (
         SELECT 1 FROM contas c LEFT JOIN lancamentos l ON l.conta_id = c.id
         GROUP BY c.id HAVING c.saldo_centavos <> coalesce(sum(l.valor_centavos), 0)) x
      ) AS saldos_divergentes`)
  return rows[0]!
}

export const RAZAO_INTEGRO = {
  soma_de_tudo: 0n,
  transacoes_desbalanceadas: 0n,
  saldos_divergentes: 0n,
}
