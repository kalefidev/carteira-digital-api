import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { depositar, estornar, transferir } from '../../src/aplicacao/transferir.ts'
import { TransacaoJaEstornada } from '../../src/dominio/erros.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { auditar, criarConta, RAZAO_INTEGRO, saldoDe } from '../apoio.ts'

test('50 estornos simultâneos da mesma transação: um só vale', async () => {
  const pool = criarPool(process.env.DATABASE_URL, 20)
  const [ana, bia] = [await criarConta(pool), await criarConta(pool)]
  await depositar(pool, { ...ana, chave: 'inicial', centavos: 1000n })
  // Sobra saldo para vários estornos: quem barra o segundo não pode ser a falta de dinheiro.
  await depositar(pool, { ...bia, chave: 'inicial', centavos: 1000n })
  const { transacaoId } = await transferir(pool, {
    usuarioId: ana.usuarioId,
    chave: 'envio',
    origemId: ana.contaId,
    destinoId: bia.contaId,
    centavos: 100n,
  })

  const resultados = await Promise.allSettled(
    Array.from({ length: 50 }, () => estornar(pool, { usuarioId: bia.usuarioId, chave: randomUUID(), transacaoId })),
  )

  const recusados = resultados.filter((r) => r.status === 'rejected')
  expect(resultados.length - recusados.length).toBe(1)
  for (const { reason } of recusados) expect(reason).toBeInstanceOf(TransacaoJaEstornada)
  expect(await saldoDe(pool, ana.contaId)).toBe(1000n)
  expect(await saldoDe(pool, bia.contaId)).toBe(1000n)
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await pool.end()
})
