# carteira-digital-api

API de carteira digital (depósito, transferência, estorno e extrato) em que o saldo não fica errado, mesmo com requisições simultâneas. TypeScript, Fastify e PostgreSQL com SQL escrito à mão. **Projeto de demonstração; o dinheiro é fictício.**

**Demo:** <https://carteira-digital-api-nu.vercel.app> (documentação navegável, com "Try it out"). Roda em **Vercel + Neon**, planos gratuitos; a primeira chamada depois de um tempo parada é mais lenta.

[![Documentação da API na demo](docs/demo.png)](https://carteira-digital-api-nu.vercel.app/docs)

Para experimentar: em `POST /v1/sessoes`, entre com `ana@exemplo.test` (ou `bruno@exemplo.test`) e a senha pública `demonstracao-ficticia`; cole o `access_token` em **Authorize**.

## Problema

Duas transferências lendo o mesmo saldo ao mesmo tempo podem gastar o mesmo dinheiro duas vezes. Um cliente que repete o pedido por causa da rede pode cobrar duas vezes. A→B e B→A simultâneas podem travar uma à outra. E um extrato que é rápido com 100 linhas pode não ser com 1 milhão.

## Solução

- **Partidas dobradas:** toda transação tem 2 lançamentos que somam zero, conferidos por gatilho no `COMMIT`. Valores em centavos, `bigint`.
- **O banco é a última barreira:** `CHECK` impede saldo negativo de cliente, o papel da aplicação não tem `UPDATE`/`DELETE` em lançamentos e correção é estorno.
- **Concorrência:** as duas contas são travadas com `FOR UPDATE`, sempre na mesma ordem.
- **Idempotência:** toda escrita que movimenta dinheiro ou abre conta exige `Idempotency-Key`.
- **API:** Argon2id, token de 15 minutos com renovação rotativa, `application/problem+json`, limite de requisições e OpenAPI gerado dos esquemas.

```mermaid
erDiagram
  usuarios ||--o{ contas : possui
  usuarios ||--o{ sessoes : abre
  sessoes ||--o{ tokens : emite
  usuarios ||--o{ chaves_idempotencia : envia
  contas ||--o{ lancamentos : recebe
  transacoes ||--|{ lancamentos : "soma zero"
  transacoes ||--o| transacoes : estorna
  transacoes ||--o| chaves_idempotencia : "resultado de"
```

Colunas e garantias: [docs/modelo.md](docs/modelo.md). Rotas: [/docs](https://carteira-digital-api-nu.vercel.app/docs) · erros: [docs/erros.md](docs/erros.md).

## Concorrência

Testes contra um PostgreSQL de verdade, em [tests/concorrencia](tests/concorrencia):

| Cenário | Resultado exigido |
|---|---|
| 100 transferências simultâneas de 30 centavos, saldo de 1.000 | passam 33, sobram 10 |
| A→B e B→A ao mesmo tempo (100) | nenhuma falha, saldos iguais aos do início |
| A mesma chave 100 vezes ao mesmo tempo | executa uma vez |
| 50 estornos simultâneos da mesma transação | um só vale |
| Conexão morta antes do `COMMIT` | nenhum rastro; a chave serve de novo |
| Resposta perdida depois do `COMMIT` | repetir não cobra de novo |
| Conta travada por outra sessão | desiste em 3 s (`503`), sem gravar nada |

## Desempenho

1 milhão de lançamentos fictícios, conta com 47.701 deles. PostgreSQL 18.7 no WSL 2, configuração padrão, Ryzen 3 3200G; mediana de 15 execuções com **cache quente**, só o tempo de execução, sem rede.

| Consulta | Antes | Depois |
|---|---:|---:|
| Extrato até 1 ano atrás | 145,2 ms | 0,094 ms |
| Saldo em data passada | 112,6 ms | 11,6 ms |
| Relatório mensal | 179,6 ms | 80,1 ms |
| Página 2.000 do extrato (`OFFSET` → cursor) | 289,9 ms | 0,109 ms |

Um índice `(conta_id, criado_em, id) INCLUDE (valor_centavos)` e o extrato ordenado por data (só o índice não bastava). Saldo em data e relatório são consultas em `db/consultas`, não rotas. Planos antes e depois, o índice que não ajudou e o restore conferido: [docs/desempenho.md](docs/desempenho.md).

## Na AWS: criado, medido e destruído

Em 22/12/2026 a mesma API rodou em VPC, ECS Fargate e RDS, criados com Terraform. **O ambiente não está mais no ar:** ficou cerca de 27 minutos ligado (US$ 0,092 por hora calculados) e os 38 recursos foram destruídos. **Não houve HTTPS no ALB** (exigiria domínio próprio).

```mermaid
flowchart LR
  internet -->|HTTP 80| alb[ALB<br>2 sub-redes públicas]
  alb -->|3000| t1[tarefa Fargate<br>us-east-2a]
  alb -->|3000| t2[tarefa Fargate<br>us-east-2b]
  t1 -->|5432, TLS| rds[(RDS PostgreSQL 18<br>sub-rede privada)]
  t2 -->|5432, TLS| rds
```

- RDS inacessível da internet.
- Tarefa morta à mão foi reposta em 67 s; 33 de 33 pedidos responderam 200.
- k6 por 1 minuto a 100/s, com o limite por IP desligado: 6.002 de 6.002 atendidos, p95 de leitura de 247 ms (de Brasília até Ohio). A 300/s, a CPU da tarefa foi o gargalo.

Evidências, custo e como repetir: [docs/aws.md](docs/aws.md).

## Decisões e trade-offs

| Decisão | Em troca |
|---|---|
| `pg` e SQL à mão, sem ORM | mais código de consulta, com controle do que o banco faz |
| `FOR UPDATE` em ordem fixa, não `SERIALIZABLE` nem trava otimista ([ADR](docs/adr/0001-concorrencia.md)) | a mesma conta vira fila; depósitos do sistema inteiro também (conta `externa`) |
| Saldo guardado na conta, escrito só por gatilho | escrita um pouco mais cara, leitura sem somar o razão |
| Token opaco no banco, não JWT | uma consulta por requisição; revogação é imediata |
| Cursor no extrato | não dá para pular para uma página qualquer |
| Sem partição por mês | medida: o extrato ficou mais lento |
| Sem NAT: tarefas com IP público | menos custo; a proteção fica no grupo de segurança |

## Como rodar

Node 24.7 ou mais novo e PostgreSQL 18. Copie `.env.example` para `.env`, preencha as duas URLs e:

```bash
psql "$DATABASE_URL_DONO" -v senha_app="..." -f db/papeis.sql
npm ci
npm run migrar
npm run seed    # opcional: dados fictícios
npm start       # http://127.0.0.1:3000/docs
```

## Testes

`npm test`: 110 testes (regras, banco, concorrência e API), com PostgreSQL real e também no CI. Use um banco só para isso: os testes criam dados e não apagam. As respostas dos testes de API são conferidas contra o OpenAPI e cada código de erro tem um teste. Mudou a API de propósito? `npx vitest run tests/api/contrato -u` regrava `docs/openapi.json`.

## Limites conhecidos

- O limite de requisições é **por instância**: na Vercel e no ECS há várias, então o teto real é maior.
- Sem logout, troca de senha ou confirmação de e-mail; o cadastro revela se um e-mail já existe; sessões vencidas não são apagadas.
- **Sem backup agendado:** o restore foi provado uma vez, à mão.
- A volta automática de versão do ECS **não foi testada**.
- Desempenho **sem medida com cache frio**, nem no Neon.

## O que eu faria a seguir

1. HTTPS no ALB com domínio próprio.
2. Logout, troca de senha e limpeza de sessões vencidas.
3. Contador de limite compartilhado (Redis).
4. Backup agendado, com recuperação até um instante.
5. Testar a volta automática do ECS com uma versão quebrada.
6. Dividir a conta `externa`, se a fila de depósitos virar gargalo medido.

## Licença

[MIT](LICENSE).
