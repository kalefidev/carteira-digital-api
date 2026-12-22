import type pg from 'pg'
import {
  ChaveReutilizada,
  ContaNaoEncontrada,
  EstornoNaoPermitido,
  SaldoInsuficiente,
  TransacaoJaEstornada,
} from '../dominio/erros.ts'
import { validarMovimento } from '../dominio/movimento.ts'
import { emTransacao } from '../infra/banco.ts'

/** Criada pela migration 0001: a contrapartida de todo depósito. */
const CONTA_EXTERNA = '00000000-0000-0000-0000-000000000001'

type Autor = { usuarioId: string; chave: string }
export type Resultado = { transacaoId: string; repetida: boolean }

export function transferir(
  pool: pg.Pool,
  { origemId, destinoId, centavos, ...autor }: Autor & { origemId: string; destinoId: string; centavos: bigint },
): Promise<Resultado> {
  return criar(pool, autor, 'transferencia', origemId, destinoId, centavos)
}

export function depositar(
  pool: pg.Pool,
  { contaId, centavos, ...autor }: Autor & { contaId: string; centavos: bigint },
): Promise<Resultado> {
  return criar(pool, autor, 'deposito', CONTA_EXTERNA, contaId, centavos)
}

function criar(
  pool: pg.Pool,
  autor: Autor,
  tipo: 'deposito' | 'transferencia',
  debitarId: string,
  creditarId: string,
  centavos: bigint,
): Promise<Resultado> {
  validarMovimento(debitarId, creditarId, centavos)
  const pedido = { tipo, debitarId, creditarId, centavos: String(centavos) }
  return comChave(pool, autor, pedido, (cliente, transacaoId) =>
    mover(cliente, { transacaoId, usuarioId: autor.usuarioId, tipo, debitarId, creditarId, centavos }),
  )
}

/**
 * Devolve uma transação inteira, com os lados invertidos. Só quem recebeu o valor pode devolver:
 * se quem enviou pudesse, puxaria o dinheiro de volta sem o consentimento de quem recebeu.
 */
export function estornar(
  pool: pg.Pool,
  { transacaoId: originalId, ...autor }: Autor & { transacaoId: string },
): Promise<Resultado> {
  return comChave(pool, autor, { tipo: 'estorno', estornaId: originalId }, async (cliente, transacaoId) => {
    // Lido sem trava: transação e lançamentos não mudam.
    const { rows } = await cliente.query<{
      tipo: string
      conta_id: string
      usuario_id: string | null
      valor_centavos: bigint
    }>(
      `SELECT t.tipo, l.conta_id, l.valor_centavos, c.usuario_id
         FROM transacoes t
         JOIN lancamentos l ON l.transacao_id = t.id
         JOIN contas c ON c.id = l.conta_id
        WHERE t.id = $1`,
      [originalId],
    )
    if (!rows.some((linha) => linha.usuario_id === autor.usuarioId)) {
      throw new ContaNaoEncontrada('transação não encontrada')
    }
    const recebeu = rows.find((linha) => linha.valor_centavos > 0n)!
    const pagou = rows.find((linha) => linha.valor_centavos < 0n)!
    if (recebeu.tipo === 'estorno') throw new EstornoNaoPermitido('um estorno não pode ser estornado')
    if (recebeu.usuario_id !== autor.usuarioId) {
      throw new EstornoNaoPermitido('só quem recebeu o valor pode estornar')
    }
    await mover(cliente, {
      transacaoId,
      usuarioId: autor.usuarioId,
      tipo: 'estorno',
      debitarId: recebeu.conta_id,
      creditarId: pagou.conta_id,
      centavos: recebeu.valor_centavos,
      estornaId: originalId,
    })
  })
}

/** Reserva a chave de idempotência e executa `fn` na mesma transação. Chave repetida não executa de novo. */
function comChave(
  pool: pg.Pool,
  { usuarioId, chave }: Autor,
  conteudo: object,
  fn: (cliente: pg.PoolClient, transacaoId: string) => Promise<void>,
): Promise<Resultado> {
  const pedido = JSON.stringify(conteudo)
  return emTransacao(pool, async (cliente) => {
    // Se outra transação aberta tem a mesma chave, o INSERT espera ela terminar.
    const reserva = await cliente.query<{ transacao_id: string }>(
      `INSERT INTO chaves_idempotencia (usuario_id, chave, pedido, transacao_id)
       VALUES ($1, $2, $3, uuidv7())
       ON CONFLICT (usuario_id, chave) DO NOTHING
       RETURNING transacao_id`,
      [usuarioId, chave, pedido],
    )
    const transacaoId = reserva.rows[0]?.transacao_id
    if (!transacaoId) return repetir(cliente, usuarioId, chave, pedido)

    await fn(cliente, transacaoId)
    return { transacaoId, repetida: false }
  })
}

type Movimento = {
  transacaoId: string
  usuarioId: string
  tipo: 'deposito' | 'transferencia' | 'estorno'
  debitarId: string
  creditarId: string
  centavos: bigint
  estornaId?: string
}

async function mover(cliente: pg.PoolClient, movimento: Movimento): Promise<void> {
  const { transacaoId, usuarioId, tipo, debitarId, creditarId, centavos, estornaId = null } = movimento

  // Trava as duas contas, sempre em ordem de id: A→B e B→A disputam a mesma primeira trava.
  const { rows: contas } = await cliente.query<{
    id: string
    usuario_id: string | null
    tipo: 'cliente' | 'externa'
    saldo_centavos: bigint
  }>(
    `SELECT id, usuario_id, tipo, saldo_centavos
       FROM contas WHERE id = ANY($1::uuid[])
      ORDER BY id FOR UPDATE`,
    [[debitarId, creditarId]],
  )
  const debitada = contas.find((conta) => conta.id === debitarId)
  const creditada = contas.find((conta) => conta.id === creditarId)
  const doUsuario = tipo === 'deposito' ? creditada : debitada
  // Só o estorno de um depósito credita a conta externa.
  const destinoValido = creditada?.tipo === 'cliente' || tipo === 'estorno'
  // Conta alheia responde igual a conta inexistente, para não revelar que ela existe.
  if (!debitada || !creditada || !destinoValido || doUsuario?.usuario_id !== usuarioId) {
    throw new ContaNaoEncontrada('conta não encontrada')
  }

  // Com as contas travadas, um estorno concorrente da mesma transação já terminou e aparece aqui.
  if (estornaId) {
    const feito = await cliente.query('SELECT 1 FROM transacoes WHERE estorna_id = $1', [estornaId])
    if (feito.rowCount) throw new TransacaoJaEstornada('esta transação já foi estornada')
  }

  // Saldo lido com a trava na mão: ninguém o muda até o COMMIT.
  if (debitada.tipo === 'cliente' && debitada.saldo_centavos < centavos) {
    throw new SaldoInsuficiente('saldo insuficiente')
  }

  // Grava os dois lados. O saldo é atualizado pelo gatilho do banco.
  await cliente.query('INSERT INTO transacoes (id, tipo, estorna_id) VALUES ($1, $2, $3)', [
    transacaoId,
    tipo,
    estornaId,
  ])
  await cliente.query(
    `INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos)
     VALUES ($1, $2, -$4::bigint), ($1, $3, $4::bigint)`,
    [transacaoId, debitarId, creditarId, centavos],
  )
}

async function repetir(cliente: pg.PoolClient, usuarioId: string, chave: string, pedido: string): Promise<Resultado> {
  const { rows } = await cliente.query<{ transacao_id: string; mesmo_pedido: boolean }>(
    `SELECT transacao_id, pedido = $3::jsonb AS mesmo_pedido
       FROM chaves_idempotencia WHERE usuario_id = $1 AND chave = $2`,
    [usuarioId, chave, pedido],
  )
  const anterior = rows[0]!
  if (!anterior.mesmo_pedido) throw new ChaveReutilizada('esta chave já foi usada em outro pedido')
  return { transacaoId: anterior.transacao_id, repetida: true }
}
