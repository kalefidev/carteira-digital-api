# Erros da API

Todo erro vem em `application/problem+json` ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)). O campo `codigo` é o que o cliente deve usar para decidir; `detail` é texto para gente e pode mudar.

```json
{
  "type": "urn:carteira-digital:erro:saldo-insuficiente",
  "title": "Saldo insuficiente",
  "status": 422,
  "detail": "saldo insuficiente",
  "codigo": "saldo-insuficiente"
}
```

| Código | Status | Quando |
|---|---|---|
| `requisicao-invalida` | 400 | corpo, parâmetro ou cabeçalho fora do esquema; JSON quebrado; cursor inválido |
| `credenciais-invalidas` | 401 | login com e-mail ou senha errados |
| `nao-autenticado` | 401 | token de acesso ausente, inválido, vencido ou de sessão derrubada |
| `renovacao-invalida` | 401 | token de renovação inválido, vencido ou já usado |
| `nao-encontrado` | 404 | rota, conta ou transação que não existe **ou é de outra pessoa** |
| `email-ja-cadastrado` | 409 | cadastro com e-mail que já existe |
| `ja-estornada` | 409 | a transação já foi estornada |
| `corpo-grande-demais` | 413 | corpo acima de 16 KB |
| `tipo-nao-suportado` | 415 | `Content-Type` que a API não lê |
| `chave-reutilizada` | 422 | mesma `Idempotency-Key` com outro pedido |
| `saldo-insuficiente` | 422 | o saldo não cobre o valor |
| `conta-repetida` | 422 | origem e destino são a mesma conta |
| `estorno-nao-permitido` | 422 | quem pede não recebeu o valor, ou a transação já é um estorno |
| `limite-excedido` | 429 | muitas requisições; veja `Retry-After` |
| `erro-interno` | 500 | falha nossa; pode repetir com a mesma chave |
| `recurso-ocupado` | 503 | a conta ficou travada além do limite; repita com a mesma chave após `Retry-After` |
