import { ContaRepetida, ValorInvalido } from './erros.ts'

export function validarMovimento(debitarId: string, creditarId: string, centavos: bigint): void {
  if (centavos <= 0n) throw new ValorInvalido('o valor precisa ser maior que zero')
  if (debitarId === creditarId) throw new ContaRepetida('origem e destino são a mesma conta')
}
