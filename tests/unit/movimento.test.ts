import { expect, test } from 'vitest'
import { ContaRepetida, ValorInvalido } from '../../src/dominio/erros.ts'
import { validarMovimento } from '../../src/dominio/movimento.ts'

test.each([0n, -1n])('recusa %s centavos', (centavos) => {
  expect(() => validarMovimento('a', 'b', centavos)).toThrow(ValorInvalido)
})

test('recusa mover para a própria conta', () => {
  expect(() => validarMovimento('a', 'a', 1n)).toThrow(ContaRepetida)
})

test('aceita um centavo e valores acima do limite seguro de number', () => {
  validarMovimento('a', 'b', 1n)
  validarMovimento('a', 'b', 9_007_199_254_740_993n)
})
