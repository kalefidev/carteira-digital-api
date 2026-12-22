import type pg from 'pg'
import { ContaNaoEncontrada } from '../dominio/erros.ts'

export type Conta = { id: string; saldo_centavos: bigint; criada_em: Date }

const COLUNAS = 'id, saldo_centavos, criada_em'

export async function abrirConta(pool: pg.Pool, usuarioId: string, chave: string) {
  const nova = await pool.query<Conta>(
    `INSERT INTO contas (usuario_id, chave) VALUES ($1, $2)
     ON CONFLICT (usuario_id, chave) DO NOTHING
     RETURNING ${COLUNAS}`,
    [usuarioId, chave],
  )
  if (nova.rows[0]) return { conta: nova.rows[0], repetida: false }
  const antiga = await pool.query<Conta>(`SELECT ${COLUNAS} FROM contas WHERE usuario_id = $1 AND chave = $2`, [
    usuarioId,
    chave,
  ])
  return { conta: antiga.rows[0]!, repetida: true }
}

export async function listarContas(pool: pg.Pool, usuarioId: string) {
  const { rows } = await pool.query<Conta>(`SELECT ${COLUNAS} FROM contas WHERE usuario_id = $1 ORDER BY id`, [
    usuarioId,
  ])
  return rows
}

/** Conta de outra pessoa responde igual a conta inexistente. */
export async function buscarConta(pool: pg.Pool, usuarioId: string, contaId: string) {
  const { rows } = await pool.query<Conta>(`SELECT ${COLUNAS} FROM contas WHERE id = $1 AND usuario_id = $2`, [
    contaId,
    usuarioId,
  ])
  if (!rows[0]) throw new ContaNaoEncontrada('conta não encontrada')
  return rows[0]
}

export type ItemDoExtrato = {
  id: bigint
  transacao_id: string
  tipo: string
  estorna_id: string | null
  valor_centavos: bigint
  criado_em: Date
}

type Filtro = { limite: number; antesDe?: bigint; de?: string; ate?: string }

/**
 * Do mais novo para o mais antigo, na ordem do índice lancamentos_conta. O cursor é o id do último item
 * visto e a página continua depois da posição dele: lançamento novo não repete nem esconde os antigos.
 */
export async function extrato(pool: pg.Pool, usuarioId: string, contaId: string, filtro: Filtro) {
  await buscarConta(pool, usuarioId, contaId)
  const { limite, antesDe = null, de = null, ate = null } = filtro
  const { rows } = await pool.query<ItemDoExtrato>(
    `SELECT l.id, l.transacao_id, t.tipo, t.estorna_id, l.valor_centavos, l.criado_em
       FROM lancamentos l JOIN transacoes t ON t.id = l.transacao_id
      WHERE l.conta_id = $1
        AND ($2::bigint IS NULL OR (l.criado_em, l.id) <
             ((SELECT criado_em FROM lancamentos WHERE id = $2 AND conta_id = $1), $2))
        AND ($3::timestamptz IS NULL OR l.criado_em >= $3)
        AND ($4::timestamptz IS NULL OR l.criado_em < $4)
      ORDER BY l.criado_em DESC, l.id DESC
      LIMIT $5`,
    // Um a mais, só para saber se existe próxima página.
    [contaId, antesDe, de, ate, limite + 1],
  )
  const itens = rows.slice(0, limite)
  return { itens, proximo: rows.length > limite ? itens.at(-1)!.id : null }
}
