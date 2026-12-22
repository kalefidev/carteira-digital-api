import type pg from 'pg'
import { ChaveReutilizada, ContaNaoEncontrada, SaldoInsuficiente } from '../dominio/erros.ts'
import { validarMovimento } from '../dominio/movimento.ts'
import { emTransacao } from '../infra/banco.ts'

/** Criada pela migration 0001: a contrapartida de todo depósito. */
const CONTA_EXTERNA = '00000000-0000-0000-0000-000000000001'

type Pedido = { usuarioId: string; chave: string; centavos: bigint }
export type Resultado = { transacaoId: string; repetida: boolean }

export function transferir(
  pool: pg.Pool,
  { origemId, destinoId, ...pedido }: Pedido & { origemId: string; destinoId: string },
): Promise<Resultado> {
  return mover(pool, { ...pedido, tipo: 'transferencia', debitarId: origemId, creditarId: destinoId })
}

export function depositar(
  pool: pg.Pool,
  { contaId, ...pedido }: Pedido & { contaId: string },
): Promise<Resultado> {
  return mover(pool, { ...pedido, tipo: 'deposito', debitarId: CONTA_EXTERNA, creditarId: contaId })
}

type Movimento = Pedido & { tipo: 'deposito' | 'transferencia'; debitarId: string; creditarId: string }

async function mover(pool: pg.Pool, movimento: Movimento): Promise<Resultado> {
  const { usuarioId, chave, tipo, debitarId, creditarId, centavos } = movimento
  validarMovimento(debitarId, creditarId, centavos)

  return emTransacao(pool, async (cliente) => {
    // 1. Reserva a chave. Se outra transação aberta tem a mesma, o INSERT espera ela terminar.
    const pedido = JSON.stringify({ tipo, debitarId, creditarId, centavos: String(centavos) })
    const reserva = await cliente.query<{ transacao_id: string }>(
      `INSERT INTO chaves_idempotencia (usuario_id, chave, pedido, transacao_id)
       VALUES ($1, $2, $3, uuidv7())
       ON CONFLICT (usuario_id, chave) DO NOTHING
       RETURNING transacao_id`,
      [usuarioId, chave, pedido],
    )
    const transacaoId = reserva.rows[0]?.transacao_id
    if (!transacaoId) return repetir(cliente, usuarioId, chave, pedido)

    // 2. Trava as duas contas, sempre em ordem de id: A→B e B→A disputam a mesma primeira trava.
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
    // Conta alheia responde igual a conta inexistente, para não revelar que ela existe.
    if (!debitada || creditada?.tipo !== 'cliente' || doUsuario?.usuario_id !== usuarioId) {
      throw new ContaNaoEncontrada('conta não encontrada')
    }

    // 3. Saldo lido com a trava na mão: ninguém o muda até o COMMIT.
    if (debitada.tipo === 'cliente' && debitada.saldo_centavos < centavos) {
      throw new SaldoInsuficiente('saldo insuficiente')
    }

    // 4. Grava os dois lados. O saldo é atualizado pelo gatilho do banco.
    await cliente.query('INSERT INTO transacoes (id, tipo) VALUES ($1, $2)', [transacaoId, tipo])
    await cliente.query(
      `INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos)
       VALUES ($1, $2, -$4::bigint), ($1, $3, $4::bigint)`,
      [transacaoId, debitarId, creditarId, centavos],
    )
    return { transacaoId, repetida: false }
  })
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
