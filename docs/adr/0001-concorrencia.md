# ADR 0001: trava pessimista com `FOR UPDATE` em ordem fixa

**Situação:** aceita · 22/12/2026

## Contexto

Uma transferência lê o saldo, decide e grava. Se duas leem o mesmo saldo antes de qualquer uma gravar, as duas acham que podem gastar o mesmo dinheiro. Além disso, A→B e B→A ao mesmo tempo podem travar uma à outra.

## Opções

| | `FOR UPDATE` em ordem fixa | `SERIALIZABLE` | Trava otimista (coluna `versao`) |
|---|---|---|---|
| Conflito | o segundo espera a vez | o banco aborta um dos dois (`40001`) | o `UPDATE` não acha a versão e afeta 0 linhas |
| Nova tentativa no código | não | obrigatória, na transação inteira | obrigatória, relendo o saldo |
| Muitos pedidos na mesma conta | fila, cada um executa uma vez | muito trabalho refeito | muito trabalho refeito |
| Pouca disputa | custo de uma trava por conta | custo de rastrear as leituras | a mais leve, sem trava na leitura |
| Risco típico | esquecer a ordem e causar deadlock | esquecer uma transação fora do nível | esquecer a versão em um `UPDATE` |
| Melhor quando | a disputa é na mesma linha, conhecida antes | a regra cruza linhas que não dá para travar | há tempo longo entre ler e gravar (tela de edição) |

## Decisão

`READ COMMITTED` com `SELECT ... WHERE id = ANY(...) ORDER BY id FOR UPDATE` nas duas contas, antes de ler o saldo.

- As linhas em disputa são conhecidas desde o início: são as duas contas do pedido.
- Conta movimentada é o caso difícil, e nele esperar sai mais barato que refazer.
- Todos pegam as travas na mesma ordem de `id`, então não se forma ciclo de espera entre contas.
- A chave de idempotência é reservada antes das contas. Quem espera por uma chave ainda não tem trava de conta, então essa espera também não fecha ciclo.

A trava está no código, mas a garantia final está no banco: o `CHECK` de saldo não negativo e o gatilho de soma zero continuam valendo se alguém esquecer a trava.

## Conferido por sabotagem

Com 12 transferências simultâneas em 6 conexões, em uma execução de cada:

| Código | A→B com B→A | Saldo para 3 das 12 |
|---|---|---|
| Como está | 12 aceitas | 3 aceitas, 9 `SaldoInsuficiente` |
| Travando na ordem do pedido | 7 aceitas, 5 deadlocks (`40P01`) | 3 aceitas, 9 `SaldoInsuficiente` |
| Sem `FOR UPDATE` | 10 aceitas, 2 deadlocks | 3 aceitas, 4 `SaldoInsuficiente`, 5 barradas pelo `CHECK` (`23514`) |

O saldo e a soma zero se mantiveram nos três casos. O que a trava evita são erros técnicos para pedidos válidos.

## Consequências

- Transferências da mesma conta andam em fila. A vazão por conta é limitada pela duração da transação, por isso nada de chamada externa dentro dela.
- Todo depósito trava a conta `externa`, então os depósitos do sistema inteiro andam em fila. Se virar gargalo medido, dividir a conta externa em várias.
- Pedidos repetidos com a mesma chave seguram uma conexão do pool enquanto esperam o primeiro.
- Uma transação espera no máximo 3 segundos por uma trava (`SET LOCAL lock_timeout`). Passando disso, o banco devolve `55P03`, nada é gravado e a API responde `503` com `Retry-After`; o cliente repete com a mesma chave.
- O estorno usa o mesmo caminho e, com as contas travadas, confere se a transação já foi estornada.
