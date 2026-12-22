# Modelo do razão

```mermaid
erDiagram
  usuarios ||--o{ contas : possui
  usuarios ||--o{ chaves_idempotencia : envia
  contas ||--o{ lancamentos : recebe
  transacoes ||--|{ lancamentos : "soma zero"
  transacoes ||--o| transacoes : estorna
  transacoes ||--o| chaves_idempotencia : "resultado de"

  usuarios {
    uuid id PK
    text nome
    text email UK
  }
  contas {
    uuid id PK
    uuid usuario_id FK "nulo só na conta externa"
    text tipo "cliente ou externa"
    bigint saldo_centavos "mantido por gatilho"
  }
  transacoes {
    uuid id PK
    text tipo "deposito, transferencia ou estorno"
    uuid estorna_id FK "único"
  }
  lancamentos {
    bigint id PK
    uuid transacao_id FK
    uuid conta_id FK
    bigint valor_centavos "positivo credita, negativo debita"
  }
  chaves_idempotencia {
    uuid usuario_id PK, FK
    text chave PK
    jsonb pedido
    uuid transacao_id FK "único"
  }
```

## O que o banco garante sozinho

| Regra | Como |
|---|---|
| Toda transação soma zero e tem pelo menos 2 lançamentos | gatilho adiado `exigir_soma_zero`, conferido no `COMMIT` |
| Conta de cliente não fica negativa | `CHECK contas_saldo_nao_negativo` |
| Saldo é igual à soma dos lançamentos | só o gatilho `atualizar_saldo` escreve o saldo |
| Lançamento não muda nem some | o papel `carteira_app` não tem `UPDATE`, `DELETE` nem `TRUNCATE` |
| Uma transação é estornada no máximo uma vez | `UNIQUE (estorna_id)` |
| Uma chave de idempotência vale por uma transação | `PRIMARY KEY (usuario_id, chave)` |

O depósito também tem dois lados: debita a conta `externa`, que representa o mundo fora da carteira e é a única que pode ficar negativa.

As migrations rodam com o dono do esquema; a aplicação conecta com `carteira_app`. As garantias de "não muda nem some" valem para esse papel, não para o dono.
