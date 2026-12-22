import { expect, test } from 'vitest'
import { migrar } from '../../src/infra/migrar.ts'

test('migrar de novo, mesmo em paralelo, não reaplica nada', async () => {
  const url = process.env.DATABASE_URL_DONO
  expect(await Promise.all([migrar(url), migrar(url)])).toEqual([[], []])
})
