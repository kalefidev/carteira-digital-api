import type pg from 'pg'
import { afterAll, beforeEach, describe, expect, test } from 'vitest'
import { criarPool } from '../../src/infra/banco.ts'
import { auditar, criarConta, RAZAO_INTEGRO, saldoDe } from '../apoio.ts'

// Aqui o SQL é escrito direto, sem passar pela aplicação: a regra tem que valer no banco.

const EXTERNA = '00000000-0000-0000-0000-000000000001'
const FALTA_PRIVILEGIO = '42501'
const VIOLA_CHECK = '23514'
const VIOLA_UNICO = '23505'

const pool = criarPool(process.env.DATABASE_URL, 2)
let contaId: string
let outraId: string

beforeEach(async () => {
  contaId = (await criarConta(pool)).contaId
  outraId = (await criarConta(pool)).contaId
})

afterAll(async () => {
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await pool.end()
})

/** Grava uma transação com os lançamentos dados e devolve o id. */
async function lancar(tipo: string, itens: [string, bigint][], estornaId: string | null = null) {
  const cliente: pg.PoolClient = await pool.connect()
  try {
    await cliente.query('BEGIN')
    const { rows } = await cliente.query<{ id: string }>(
      'INSERT INTO transacoes (tipo, estorna_id) VALUES ($1, $2) RETURNING id',
      [tipo, estornaId],
    )
    const id = rows[0]!.id
    for (const [conta, valor] of itens) {
      await cliente.query(
        'INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos) VALUES ($1, $2, $3)',
        [id, conta, valor],
      )
    }
    await cliente.query('COMMIT')
    return id
  } catch (erro) {
    await cliente.query('ROLLBACK')
    throw erro
  } finally {
    cliente.release()
  }
}

const depositar = (valor: bigint) => lancar('deposito', [[EXTERNA, -valor], [contaId, valor]])

test('lançamentos que somam zero entram e atualizam o saldo', async () => {
  await depositar(1000n)
  expect(await saldoDe(pool, contaId)).toBe(1000n)
})

describe('o banco recusa', () => {
  test('transação que não soma zero', async () => {
    await expect(lancar('deposito', [[EXTERNA, -1000n], [contaId, 999n]])).rejects.toMatchObject({
      code: VIOLA_CHECK,
      constraint: 'transacao_soma_zero',
    })
    expect(await saldoDe(pool, contaId)).toBe(0n)
  })

  test('transação sem lançamento', async () => {
    await expect(lancar('deposito', [])).rejects.toMatchObject({ constraint: 'transacao_soma_zero' })
  })

  test('lançamento avulso somado depois a uma transação fechada', async () => {
    const id = await depositar(1000n)
    await expect(
      pool.query('INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos) VALUES ($1, $2, 5)', [id, outraId]),
    ).rejects.toMatchObject({ constraint: 'transacao_soma_zero' })
  })

  test('par que soma zero acrescentado depois a uma transação fechada', async () => {
    const id = await depositar(1000n)
    const terceiraId = (await criarConta(pool)).contaId
    await lancar('deposito', [[EXTERNA, -5n], [terceiraId, 5n]])
    await expect(
      pool.query(
        `INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos)
         VALUES ($1, $2, -5), ($1, $3, 5)`,
        [id, terceiraId, outraId],
      ),
    ).rejects.toMatchObject({ constraint: 'transacao_soma_zero' })
    expect(await saldoDe(pool, outraId)).toBe(0n)
  })

  test('saldo negativo em conta de cliente', async () => {
    await depositar(100n)
    await expect(lancar('transferencia', [[contaId, -101n], [outraId, 101n]])).rejects.toMatchObject({
      constraint: 'contas_saldo_nao_negativo',
    })
  })

  test('valor zero e a mesma conta nos dois lados', async () => {
    await expect(lancar('deposito', [[EXTERNA, 0n], [contaId, 0n]])).rejects.toMatchObject({ code: VIOLA_CHECK })
    await expect(lancar('transferencia', [[contaId, 5n], [contaId, -5n]])).rejects.toMatchObject({
      code: VIOLA_UNICO,
    })
  })

  test('estornar duas vezes, e estorno sem apontar a origem', async () => {
    const id = await depositar(100n)
    const volta: [string, bigint][] = [[contaId, -100n], [EXTERNA, 100n]]
    await lancar('estorno', volta, id)
    await depositar(100n)
    await expect(lancar('estorno', volta, id)).rejects.toMatchObject({ code: VIOLA_UNICO })
    await expect(lancar('estorno', volta)).rejects.toMatchObject({ code: VIOLA_CHECK })
  })
})

describe('o papel da aplicação não consegue', () => {
  test.each([
    ['alterar lançamento', 'UPDATE lancamentos SET valor_centavos = 1'],
    ['apagar lançamento', 'DELETE FROM lancamentos'],
    ['esvaziar lançamentos', 'TRUNCATE lancamentos'],
    ['alterar transação', `UPDATE transacoes SET tipo = 'deposito'`],
    ['apagar transação', 'DELETE FROM transacoes'],
    ['mexer no saldo', 'UPDATE contas SET saldo_centavos = 1'],
    ['liberar uma chave de idempotência', 'DELETE FROM chaves_idempotencia'],
    ['criar conta já com saldo', 'INSERT INTO contas (usuario_id, saldo_centavos) VALUES (uuidv7(), 1)'],
    ['criar conta que pode ficar negativa', `INSERT INTO contas (tipo) VALUES ('externa')`],
    ['desligar o gatilho', 'ALTER TABLE lancamentos DISABLE TRIGGER ALL'],
  ])('%s', async (_nome, sql) => {
    await expect(pool.query(sql)).rejects.toMatchObject({ code: FALTA_PRIVILEGIO })
  })
})
