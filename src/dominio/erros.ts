export type CodigoDeDominio =
  | 'requisicao-invalida'
  | 'credenciais-invalidas'
  | 'nao-autenticado'
  | 'renovacao-invalida'
  | 'nao-encontrado'
  | 'email-ja-cadastrado'
  | 'chave-reutilizada'
  | 'saldo-insuficiente'
  | 'conta-repetida'
  | 'estorno-nao-permitido'
  | 'ja-estornada'

/** Recusa por regra de negócio. Qualquer outro erro é falha técnica e pode ser repetido com a mesma chave. */
export abstract class ErroDeDominio extends Error {
  override name = this.constructor.name
  abstract readonly codigo: CodigoDeDominio
}

export class ValorInvalido extends ErroDeDominio {
  readonly codigo = 'requisicao-invalida'
}
export class ContaRepetida extends ErroDeDominio {
  readonly codigo = 'conta-repetida'
}
export class ContaNaoEncontrada extends ErroDeDominio {
  readonly codigo = 'nao-encontrado'
}
export class SaldoInsuficiente extends ErroDeDominio {
  readonly codigo = 'saldo-insuficiente'
}
export class ChaveReutilizada extends ErroDeDominio {
  readonly codigo = 'chave-reutilizada'
}
export class EmailJaCadastrado extends ErroDeDominio {
  readonly codigo = 'email-ja-cadastrado'
}
export class CredenciaisInvalidas extends ErroDeDominio {
  readonly codigo = 'credenciais-invalidas'
}
export class NaoAutenticado extends ErroDeDominio {
  readonly codigo = 'nao-autenticado'
}
export class RenovacaoInvalida extends ErroDeDominio {
  readonly codigo = 'renovacao-invalida'
}
export class EstornoNaoPermitido extends ErroDeDominio {
  readonly codigo = 'estorno-nao-permitido'
}
export class TransacaoJaEstornada extends ErroDeDominio {
  readonly codigo = 'ja-estornada'
}
