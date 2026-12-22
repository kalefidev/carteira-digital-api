# carteira-digital-api

API de carteira digital com razão contábil em PostgreSQL. Projeto de demonstração, em construção: por enquanto há o razão e a transferência, ainda sem HTTP. O dinheiro é fictício.

- Partidas dobradas: toda transação soma zero, e o banco confere no `COMMIT`.
- Centavos em `bigint`, SQL escrito à mão, sem ORM.
- Lançamento não é alterado nem apagado pela aplicação.
- Toda escrita tem chave de idempotência.

[Modelo e regras do banco](docs/modelo.md) · [ADR: controle de concorrência](docs/adr/0001-concorrencia.md)

## Rodar os testes

Precisa de Node 24 ou mais novo e PostgreSQL 18. Copie `.env.example` para `.env`, preencha as duas URLs e crie o papel da aplicação:

```
psql "$DATABASE_URL_DONO" -v senha_app="..." -f db/papeis.sql
npm ci
npm test
```

Os testes aplicam as migrations que faltarem. Use um banco só para eles: cada teste cria as próprias contas e não apaga nada.
