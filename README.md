# carteira-digital-api

API de carteira digital com razão contábil em PostgreSQL: depósito, transferência, estorno e extrato, com o saldo correto mesmo sob requisições simultâneas. Projeto de demonstração; **o dinheiro é fictício**.

**Demo:** <https://carteira-digital-api-nu.vercel.app> · [OpenAPI](https://carteira-digital-api-nu.vercel.app/openapi.json) (Vercel + Neon, planos gratuitos; a primeira chamada depois de um tempo parada é mais lenta)

- Partidas dobradas: toda transação soma zero, e o banco confere no `COMMIT`.
- Centavos em `bigint`, SQL escrito à mão, sem ORM.
- Lançamento não é alterado nem apagado pela aplicação; correção é estorno.
- Toda escrita que movimenta dinheiro ou abre conta tem chave de idempotência.
- Senha com Argon2id; token de acesso de 15 minutos e renovação com rotação.
- Erros em `application/problem+json`, limite de requisições e OpenAPI gerado dos esquemas.
- A mesma imagem já rodou em VPC, ECS Fargate e RDS com Terraform; foi medida e desligada.

[Modelo e regras do banco](docs/modelo.md) · [Desempenho medido](docs/desempenho.md) · [Na AWS](docs/aws.md) · [ADR: controle de concorrência](docs/adr/0001-concorrencia.md) · [Erros](docs/erros.md)

## Experimentar

A demonstração tem duas pessoas fictícias, `ana@exemplo.test` e `bruno@exemplo.test`, com a senha pública `demonstracao-ficticia`. Também dá para criar o próprio cadastro.

```bash
API=https://carteira-digital-api-nu.vercel.app
curl -s $API/v1/sessoes -H 'content-type: application/json' \
  -d '{"email":"ana@exemplo.test","senha":"demonstracao-ficticia"}'
# guarde o access_token em TOKEN
curl -s $API/v1/contas -H "authorization: Bearer $TOKEN"
```

| Método e rota | O que faz |
|---|---|
| `POST /v1/usuarios` | cadastro |
| `POST /v1/sessoes` · `POST /v1/sessoes/renovar` | login e renovação |
| `GET /v1/usuarios/eu` | quem é o dono do token |
| `POST /v1/contas` · `GET /v1/contas` · `GET /v1/contas/{id}` | abrir, listar e consultar contas |
| `POST /v1/contas/{id}/depositos` | depósito fictício |
| `POST /v1/transferencias` | transferência |
| `POST /v1/transacoes/{id}/estornos` | quem recebeu devolve a transação |
| `GET /v1/contas/{id}/extrato` | extrato com `limite`, `cursor`, `de` e `ate` |

As escritas que movimentam dinheiro e a abertura de conta exigem o cabeçalho `Idempotency-Key`.

## Limitações

- O limite de requisições fica na memória de cada instância. Na Vercel e no ECS há várias, então ele é aproximado.
- Não há confirmação de e-mail, troca de senha nem logout; o cadastro revela se um e-mail já existe.
- Sessões e tokens vencidos não são apagados.

## Rodar

Precisa de Node 24.7 ou mais novo e PostgreSQL 18. Copie `.env.example` para `.env`, preencha as duas URLs e crie o papel da aplicação:

```bash
psql "$DATABASE_URL_DONO" -v senha_app="..." -f db/papeis.sql
npm ci
npm run migrar
npm run seed    # opcional: dados fictícios
npm start       # http://127.0.0.1:3000
```

## Testes

`npm test` roda contra um PostgreSQL de verdade e aplica as migrations que faltarem. Use um banco só para isso: cada teste cria as próprias contas e não apaga nada. Todas as respostas dos testes de API são conferidas contra o OpenAPI, e cada código de erro tem um teste. Se a API mudar de propósito, `npx vitest run tests/api/contrato -u` regrava `docs/openapi.json`.
