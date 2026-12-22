import { expect, test } from 'vitest'
import { clienteLocal } from '../../db/carga/local.ts'

test.each([
  'postgres://u:s@ep-exemplo.us-east-2.aws.neon.tech/neondb',
  'postgres://u:s@localhost/banco?host=ep-exemplo.us-east-2.aws.neon.tech',
  'postgres://u:s@localhost.exemplo.test/banco',
])('a carga recusa banco de fora: %s', (url) => {
  expect(() => clienteLocal(url)).toThrow('não é local')
})

test('a carga aceita banco desta máquina', () => {
  expect(clienteLocal('postgres://u:s@127.0.0.1:5432/carteira_carga').host).toBe('127.0.0.1')
})
