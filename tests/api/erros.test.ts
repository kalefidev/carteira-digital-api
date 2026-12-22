import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { LightMyRequestResponse } from 'fastify'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { criarApp } from '../../src/http/app.ts'
import { type CodigoDeErro, PROBLEMAS } from '../../src/http/problemas.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { cadastrarEEntrar, novoEmail, SENHA, subirApp } from './apoio.ts'

type Pessoa = Awaited<ReturnType<typeof cadastrarEEntrar>> & { contaId: string }

let ambiente: Awaited<ReturnType<typeof subirApp>>
let ana: Pessoa
let bia: Pessoa

beforeAll(async () => {
  ambiente = await subirApp()
  ana = await pessoaComConta()
  bia = await pessoaComConta()
  await depositar(1000)
})
afterAll(() => ambiente.app.close())

async function pessoaComConta() {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const conta = await post(pessoa, '/v1/contas')
  return { ...pessoa, contaId: conta.json().id as string }
}

function post(quem: { headers: object }, url: string, payload?: object, chave: string = randomUUID()) {
  return ambiente.app.inject({
    method: 'POST',
    url,
    payload,
    headers: { ...quem.headers, 'idempotency-key': chave },
  })
}

const depositar = (centavos: number, chave?: string) =>
  post(ana, `/v1/contas/${ana.contaId}/depositos`, { centavos }, chave)
const transferir = (destino: string, centavos: number) =>
  post(ana, '/v1/transferencias', { origem_id: ana.contaId, destino_id: destino, centavos })
const anonimo = (url: string, payload: object) => ambiente.app.inject({ method: 'POST', url, payload })

/** Como provocar cada erro do catálogo. Um código novo sem caso aqui não compila e não passa. */
const CASOS: Record<CodigoDeErro, () => Promise<LightMyRequestResponse>> = {
  'requisicao-invalida': () => depositar(-1),
  'credenciais-invalidas': () => anonimo('/v1/sessoes', { email: novoEmail(), senha: SENHA }),
  'nao-autenticado': () => ambiente.app.inject({ method: 'GET', url: '/v1/contas' }),
  'renovacao-invalida': () => anonimo('/v1/sessoes/renovar', { refresh_token: 'nunca-emitido' }),
  'nao-encontrado': () =>
    ambiente.app.inject({ method: 'GET', url: `/v1/contas/${bia.contaId}`, headers: ana.headers }),
  'email-ja-cadastrado': () => anonimo('/v1/usuarios', { nome: 'A', email: ana.email, senha: SENHA }),
  'ja-estornada': async () => {
    const id = (await transferir(bia.contaId, 1)).json().transacao_id
    await post(bia, `/v1/transacoes/${id}/estornos`)
    return post(bia, `/v1/transacoes/${id}/estornos`)
  },
  'corpo-grande-demais': () => anonimo('/v1/sessoes', { email: 'a'.repeat(20_000), senha: SENHA }),
  'tipo-nao-suportado': () =>
    ambiente.app.inject({
      method: 'POST',
      url: '/v1/sessoes',
      headers: { 'content-type': 'application/xml' },
      payload: '<login/>',
    }),
  'chave-reutilizada': async () => {
    const chave = randomUUID()
    await depositar(1, chave)
    return depositar(2, chave)
  },
  'saldo-insuficiente': () => transferir(bia.contaId, 1_000_000),
  'conta-repetida': () => transferir(ana.contaId, 1),
  'estorno-nao-permitido': async () => {
    const id = (await transferir(bia.contaId, 1)).json().transacao_id
    return post(ana, `/v1/transacoes/${id}/estornos`)
  },
  'limite-excedido': async () => {
    const { app } = await subirApp({ limite: 1 })
    await app.inject({ method: 'GET', url: '/v1/contas' })
    const segunda = await app.inject({ method: 'GET', url: '/v1/contas' })
    await app.close()
    return segunda
  },
  'erro-interno': async () => {
    // Banco fora do ar: nada escuta na porta 1.
    const pool = criarPool('postgres://ninguem:nada@127.0.0.1:1/nada', 1)
    const app = await criarApp(pool)
    const resposta = await app.inject({ method: 'GET', url: '/v1/contas', headers: { authorization: 'Bearer x' } })
    await app.close()
    await pool.end()
    return resposta
  },
  'recurso-ocupado': async () => {
    const dona = await ambiente.pool.connect()
    await dona.query('BEGIN')
    await dona.query('SELECT 1 FROM contas WHERE id = $1 FOR UPDATE', [ana.contaId])
    const resposta = await depositar(1)
    await dona.query('ROLLBACK')
    dona.release()
    return resposta
  },
}

describe('cada erro documentado', () => {
  test.each(Object.keys(PROBLEMAS) as CodigoDeErro[])('%s', async (codigo) => {
    const resposta = await CASOS[codigo]()
    const [status, title] = PROBLEMAS[codigo]

    expect(resposta.statusCode).toBe(status)
    expect(resposta.headers['content-type']).toMatch(/^application\/problem\+json/)
    expect(resposta.json()).toMatchObject({ type: `urn:carteira-digital:erro:${codigo}`, title, status, codigo })
  })
})

test('docs/erros.md lista exatamente o catálogo, com os mesmos status', () => {
  const texto = readFileSync(new URL('../../docs/erros.md', import.meta.url), 'utf8')
  const linhas = [...texto.matchAll(/^\| `([a-z-]+)` \| (\d{3}) \|/gm)].map((linha) => `${linha[1]} ${linha[2]}`)
  const catalogo = Object.entries(PROBLEMAS).map(([codigo, [status]]) => `${codigo} ${status}`)
  expect(linhas.sort()).toEqual(catalogo.sort())
})

test('erro interno não vaza detalhe do banco', async () => {
  const resposta = await CASOS['erro-interno']()
  expect(resposta.json().detail).toBeUndefined()
  expect(resposta.body).not.toContain('ECONNREFUSED')
})
