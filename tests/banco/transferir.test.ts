import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, test } from 'vitest'
import { depositar, transferir } from '../../src/aplicacao/transferir.ts'
import { ChaveReutilizada, ContaNaoEncontrada, SaldoInsuficiente } from '../../src/dominio/erros.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { auditar, type ContaDeTeste, criarConta, RAZAO_INTEGRO, saldoDe } from '../apoio.ts'

const pool = criarPool(process.env.DATABASE_URL, 2)
let ana: ContaDeTeste
let bia: ContaDeTeste

beforeEach(async () => {
  ana = await criarConta(pool)
  bia = await criarConta(pool)
  await depositar(pool, { ...ana, chave: 'inicial', centavos: 1000n })
})

afterAll(async () => {
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await pool.end()
})

const deAnaParaBia = (centavos: bigint, chave: string = randomUUID()) =>
  transferir(pool, {
    usuarioId: ana.usuarioId,
    chave,
    origemId: ana.contaId,
    destinoId: bia.contaId,
    centavos,
  })

test('debita a origem e credita o destino', async () => {
  const { transacaoId } = await deAnaParaBia(300n)
  const { rows } = await pool.query(
    'SELECT conta_id, valor_centavos FROM lancamentos WHERE transacao_id = $1 ORDER BY valor_centavos',
    [transacaoId],
  )
  expect(rows).toEqual([
    { conta_id: ana.contaId, valor_centavos: -300n },
    { conta_id: bia.contaId, valor_centavos: 300n },
  ])
  expect(await saldoDe(pool, ana.contaId)).toBe(700n)
  expect(await saldoDe(pool, bia.contaId)).toBe(300n)
})

test('aceita zerar a conta e recusa um centavo além', async () => {
  await expect(deAnaParaBia(1001n)).rejects.toThrow(SaldoInsuficiente)
  await deAnaParaBia(1000n)
  expect(await saldoDe(pool, ana.contaId)).toBe(0n)
})

test('chave repetida devolve a transação original', async () => {
  const primeira = await deAnaParaBia(100n, 'k')
  expect(await deAnaParaBia(100n, 'k')).toEqual({ transacaoId: primeira.transacaoId, repetida: true })
  expect(await saldoDe(pool, ana.contaId)).toBe(900n)
})

test('a mesma chave com outro valor é recusada', async () => {
  await deAnaParaBia(100n, 'k')
  await expect(deAnaParaBia(200n, 'k')).rejects.toThrow(ChaveReutilizada)
  expect(await saldoDe(pool, ana.contaId)).toBe(900n)
})

test('pedido recusado não gasta a chave', async () => {
  await expect(deAnaParaBia(1500n, 'k')).rejects.toThrow(SaldoInsuficiente)
  await depositar(pool, { ...ana, chave: 'reforco', centavos: 500n })
  expect((await deAnaParaBia(1500n, 'k')).repetida).toBe(false)
})

test('usuários diferentes podem usar a mesma chave', async () => {
  await deAnaParaBia(100n, 'k')
  const volta = await transferir(pool, {
    usuarioId: bia.usuarioId,
    chave: 'k',
    origemId: bia.contaId,
    destinoId: ana.contaId,
    centavos: 100n,
  })
  expect(volta.repetida).toBe(false)
})

test('não movimenta conta de outra pessoa, inexistente ou externa', async () => {
  const pedido = { chave: 'x', origemId: ana.contaId, destinoId: bia.contaId, centavos: 1n }
  await expect(transferir(pool, { ...pedido, usuarioId: bia.usuarioId })).rejects.toThrow(ContaNaoEncontrada)

  const usuarioId = ana.usuarioId
  await expect(transferir(pool, { ...pedido, usuarioId, destinoId: randomUUID() })).rejects.toThrow(ContaNaoEncontrada)
  const externa = '00000000-0000-0000-0000-000000000001'
  await expect(transferir(pool, { ...pedido, usuarioId, destinoId: externa })).rejects.toThrow(ContaNaoEncontrada)
  await expect(
    depositar(pool, { usuarioId, chave: 'y', contaId: bia.contaId, centavos: 1n }),
  ).rejects.toThrow(ContaNaoEncontrada)
})
