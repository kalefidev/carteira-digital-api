import { afterAll, expect, test } from 'vitest'
import { extrato } from '../../src/aplicacao/contas.ts'
import { criarPool, emTransacao } from '../../src/infra/banco.ts'
import { criarConta } from '../apoio.ts'

const pool = criarPool(process.env.DATABASE_URL, 2)
afterAll(() => pool.end())

const EXTERNA = '00000000-0000-0000-0000-000000000001'

async function depositarEm(contaId: string, valor: bigint, quando: string) {
  await emTransacao(pool, async (cliente) => {
    const { rows } = await cliente.query(`INSERT INTO transacoes (tipo) VALUES ('deposito') RETURNING id`)
    await cliente.query(
      `INSERT INTO lancamentos (transacao_id, conta_id, valor_centavos, criado_em)
       VALUES ($1, $2, -$4::bigint, $5), ($1, $3, $4, $5)`,
      [rows[0].id, EXTERNA, contaId, valor, quando],
    )
  })
}

// Quem começou antes e esperou pela trava grava depois: id maior com data menor. Datas iguais também existem.
test('as páginas não repetem nem pulam itens com data fora da ordem do id ou empatada', async () => {
  const { usuarioId, contaId } = await criarConta(pool)
  await depositarEm(contaId, 1n, '2026-01-02T00:00:00Z')
  await depositarEm(contaId, 2n, '2026-01-01T00:00:00Z')
  await depositarEm(contaId, 3n, '2026-01-02T00:00:00Z')
  await depositarEm(contaId, 4n, '2026-01-02T00:00:00.000001Z')

  const vistos: bigint[] = []
  let antesDe: bigint | undefined
  do {
    const { itens, proximo } = await extrato(pool, usuarioId, contaId, { limite: 1, antesDe })
    vistos.push(...itens.map((item) => item.valor_centavos))
    antesDe = proximo ?? undefined
  } while (antesDe !== undefined && vistos.length < 10)
  expect(vistos).toEqual([4n, 3n, 1n, 2n])
})

test('cursor de outra conta não devolve nada', async () => {
  const minha = await criarConta(pool)
  const alheia = await criarConta(pool)
  await depositarEm(minha.contaId, 1n, '2026-01-01T00:00:00Z')
  await depositarEm(alheia.contaId, 1n, '2026-01-02T00:00:00Z')
  await depositarEm(alheia.contaId, 1n, '2026-01-02T00:00:00Z')
  const { proximo } = await extrato(pool, alheia.usuarioId, alheia.contaId, { limite: 1 })
  const { itens } = await extrato(pool, minha.usuarioId, minha.contaId, { limite: 10, antesDe: proximo! })
  expect(itens).toEqual([])
})
