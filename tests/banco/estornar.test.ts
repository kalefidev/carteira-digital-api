import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, test } from 'vitest'
import { depositar, estornar, transferir } from '../../src/aplicacao/transferir.ts'
import {
  ContaNaoEncontrada,
  EstornoNaoPermitido,
  SaldoInsuficiente,
  TransacaoJaEstornada,
} from '../../src/dominio/erros.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { auditar, type ContaDeTeste, criarConta, RAZAO_INTEGRO, saldoDe } from '../apoio.ts'

const pool = criarPool(process.env.DATABASE_URL, 2)
let ana: ContaDeTeste
let bia: ContaDeTeste
let depositoId: string
let transferenciaId: string

beforeEach(async () => {
  ana = await criarConta(pool)
  bia = await criarConta(pool)
  depositoId = (await depositar(pool, { ...ana, chave: 'inicial', centavos: 1000n })).transacaoId
  transferenciaId = (
    await transferir(pool, {
      usuarioId: ana.usuarioId,
      chave: 'envio',
      origemId: ana.contaId,
      destinoId: bia.contaId,
      centavos: 400n,
    })
  ).transacaoId
})

afterAll(async () => {
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await pool.end()
})

const devolver = (quem: ContaDeTeste, transacaoId: string, chave: string = randomUUID()) =>
  estornar(pool, { usuarioId: quem.usuarioId, chave, transacaoId })

test('quem recebeu devolve: lançamentos invertidos e ligação com a original', async () => {
  const { transacaoId } = await devolver(bia, transferenciaId)

  const { rows } = await pool.query(
    `SELECT t.tipo, t.estorna_id, l.conta_id, l.valor_centavos
       FROM transacoes t JOIN lancamentos l ON l.transacao_id = t.id
      WHERE t.id = $1 ORDER BY l.valor_centavos`,
    [transacaoId],
  )
  const estorno = { tipo: 'estorno', estorna_id: transferenciaId }
  expect(rows).toEqual([
    { ...estorno, conta_id: bia.contaId, valor_centavos: -400n },
    { ...estorno, conta_id: ana.contaId, valor_centavos: 400n },
  ])
  expect(await saldoDe(pool, ana.contaId)).toBe(1000n)
  expect(await saldoDe(pool, bia.contaId)).toBe(0n)
})

test('estorno de depósito devolve o dinheiro para a conta externa', async () => {
  await devolver(bia, transferenciaId)
  await devolver(ana, depositoId)
  expect(await saldoDe(pool, ana.contaId)).toBe(0n)
})

test('repetir a chave devolve o mesmo estorno; chave nova é recusada', async () => {
  const primeiro = await devolver(bia, transferenciaId, 'k')
  expect(await devolver(bia, transferenciaId, 'k')).toEqual({ transacaoId: primeiro.transacaoId, repetida: true })
  await expect(devolver(bia, transferenciaId)).rejects.toThrow(TransacaoJaEstornada)
})

test('quem enviou não puxa o dinheiro de volta', async () => {
  await expect(devolver(ana, transferenciaId)).rejects.toThrow(EstornoNaoPermitido)
  expect(await saldoDe(pool, bia.contaId)).toBe(400n)
})

test('um estorno não é estornado', async () => {
  const { transacaoId } = await devolver(bia, transferenciaId)
  await expect(devolver(ana, transacaoId)).rejects.toThrow(EstornoNaoPermitido)
})

test('terceiro e transação inexistente dão a mesma resposta', async () => {
  const outra = await criarConta(pool)
  await expect(devolver(outra, transferenciaId)).rejects.toThrow(ContaNaoEncontrada)
  await expect(devolver(bia, randomUUID())).rejects.toThrow(ContaNaoEncontrada)
})

test('quem já gastou o valor não consegue estornar', async () => {
  await transferir(pool, {
    usuarioId: bia.usuarioId,
    chave: 'gasto',
    origemId: bia.contaId,
    destinoId: ana.contaId,
    centavos: 1n,
  })
  await expect(devolver(bia, transferenciaId)).rejects.toThrow(SaldoInsuficiente)
})
