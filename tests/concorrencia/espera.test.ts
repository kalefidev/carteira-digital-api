import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { depositar } from '../../src/aplicacao/transferir.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { criarConta, saldoDe } from '../apoio.ts'

const SEM_TRAVA = '55P03'

test('não espera para sempre por uma trava, e a chave continua livre', async () => {
  const pool = criarPool(process.env.DATABASE_URL, 2)
  const ana = await criarConta(pool)
  const chave = randomUUID()
  const dona = await pool.connect()
  await dona.query('BEGIN')
  await dona.query('SELECT 1 FROM contas WHERE id = $1 FOR UPDATE', [ana.contaId])

  const inicio = Date.now()
  await expect(depositar(pool, { ...ana, chave, centavos: 100n })).rejects.toMatchObject({ code: SEM_TRAVA })
  expect(Date.now() - inicio).toBeGreaterThanOrEqual(2_900)

  await dona.query('ROLLBACK')
  dona.release()
  expect((await depositar(pool, { ...ana, chave, centavos: 100n })).repetida).toBe(false)
  expect(await saldoDe(pool, ana.contaId)).toBe(100n)
  await pool.end()
})
