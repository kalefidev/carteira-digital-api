/** Recusa por regra de negócio. Qualquer outro erro é falha técnica e pode ser repetido com a mesma chave. */
export class ErroDeDominio extends Error {
  override name = this.constructor.name
}

export class ValorInvalido extends ErroDeDominio {}
export class ContaRepetida extends ErroDeDominio {}
export class ContaNaoEncontrada extends ErroDeDominio {}
export class SaldoInsuficiente extends ErroDeDominio {}
export class ChaveReutilizada extends ErroDeDominio {}
