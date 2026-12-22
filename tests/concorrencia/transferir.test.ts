import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeEach, describe, expect, test } from 'vitest'
import { depositar, transferir } from '../../src/aplicacao/transferir.ts'
import { SaldoInsuficiente } from '../../src/dominio/erros.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { auditar, type ContaDeTeste, criarConta, RAZAO_INTEGRO, saldoDe } from '../apoio.ts'

const CONEXOES = 20
const pool = criarPool(process.env.DATABASE_URL, CONEXOES)
let ana: ContaDeTeste
let bia: ContaDeTeste

beforeEach(async () => {
  ana = await criarConta(pool)
  bia = await criarConta(pool)
  await depositar(pool, { ...ana, chave: 'inicial', centavos: 1000n })
  await depositar(pool, { ...bia, chave: 'inicial', centavos: 1000n })
})

afterAll(async () => {
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await pool.end()
})

const mover = (de: ContaDeTeste, para: ContaDeTeste, centavos: bigint, chave: string = randomUUID(), em = pool) =>
  transferir(em, {
    usuarioId: de.usuarioId,
    chave,
    origemId: de.contaId,
    destinoId: para.contaId,
    centavos,
  })

const cem = <T>(fn: (i: number) => Promise<T>) => Promise.allSettled(Array.from({ length: 100 }, (_, i) => fn(i)))

test('100 transferências simultâneas: só passam as que o saldo cobre', async () => {
  const resultados = await cem(() => mover(ana, bia, 30n))

  const recusadas = resultados.filter((r) => r.status === 'rejected')
  // 1000 / 30 = 33 transferências e sobram 10 centavos.
  expect(resultados.length - recusadas.length).toBe(33)
  for (const { reason } of recusadas) expect(reason).toBeInstanceOf(SaldoInsuficiente)
  expect(await saldoDe(pool, ana.contaId)).toBe(10n)
  expect(await saldoDe(pool, bia.contaId)).toBe(1990n)
})

test('A→B e B→A ao mesmo tempo não travam', async () => {
  const resultados = await cem((i) => (i % 2 ? mover(ana, bia, 7n) : mover(bia, ana, 7n)))

  expect(resultados.filter((r) => r.status === 'rejected')).toEqual([])
  expect(await saldoDe(pool, ana.contaId)).toBe(1000n)
  expect(await saldoDe(pool, bia.contaId)).toBe(1000n)
})

test('a mesma chave enviada 100 vezes ao mesmo tempo executa uma vez', async () => {
  const chave = randomUUID()
  const respostas = await Promise.all(Array.from({ length: 100 }, () => mover(ana, bia, 40n, chave)))

  expect(new Set(respostas.map((r) => r.transacaoId)).size).toBe(1)
  expect(respostas.filter((r) => !r.repetida)).toHaveLength(1)
  expect(await saldoDe(pool, ana.contaId)).toBe(960n)
})

describe('queda no meio', () => {
  /** Pool de uma conexão que troca o próximo COMMIT pelo que o teste mandar. */
  function poolQueCai(noCommit: (cliente: pg.PoolClient, commit: () => Promise<unknown>) => Promise<unknown>) {
    const fragil = criarPool(process.env.DATABASE_URL, 1)
    let armado = true
    fragil.on('connect', (cliente) => {
      const original = cliente.query.bind(cliente) as (...args: unknown[]) => Promise<unknown>
      const trocada = (...args: unknown[]) => {
        if (args[0] !== 'COMMIT' || !armado) return original(...args)
        armado = false
        return noCommit(cliente, () => original('COMMIT'))
      }
      cliente.query = trocada as typeof cliente.query
    })
    return fragil
  }

  const rastro = async (chave: string) => {
    const { rows } = await pool.query(
      `SELECT (SELECT count(*) FROM chaves_idempotencia WHERE usuario_id = $1 AND chave = $2) AS chaves,
              (SELECT count(*) FROM lancamentos WHERE conta_id = $3) AS lancamentos`,
      [ana.usuarioId, chave, bia.contaId],
    )
    return rows[0]
  }

  test('conexão morta com tudo escrito, antes do COMMIT: não deixa rastro e a chave serve de novo', async () => {
    const fragil = poolQueCai(async (cliente, commit) => {
      const { processID } = cliente as unknown as { processID: number }
      const { rows } = await pool.query('SELECT pg_terminate_backend($1, 5000) AS morreu', [processID])
      expect(rows[0].morreu).toBe(true)
      return commit()
    })
    const chave = randomUUID()

    await expect(mover(ana, bia, 100n, chave, fragil)).rejects.toThrow()
    // O único lançamento da Bia é o depósito inicial.
    expect(await rastro(chave)).toEqual({ chaves: 0n, lancamentos: 1n })
    expect(await saldoDe(pool, ana.contaId)).toBe(1000n)

    expect((await mover(ana, bia, 100n, chave, fragil)).repetida).toBe(false)
    expect(await saldoDe(pool, ana.contaId)).toBe(900n)
    await fragil.end()
  })

  test('COMMIT feito mas resposta perdida: repetir a chave não cobra de novo', async () => {
    const fragil = poolQueCai(async (_cliente, commit) => {
      await commit()
      throw new Error('resposta perdida')
    })
    const chave = randomUUID()

    await expect(mover(ana, bia, 100n, chave, fragil)).rejects.toThrow('resposta perdida')
    expect((await mover(ana, bia, 100n, chave, fragil)).repetida).toBe(true)
    expect(await rastro(chave)).toEqual({ chaves: 1n, lancamentos: 2n })
    expect(await saldoDe(pool, ana.contaId)).toBe(900n)
    await fragil.end()
  })
})
