import { randomUUID } from 'node:crypto'
import type { InjectOptions } from 'fastify'
import { criarApp, type OpcoesDoApp } from '../../src/http/app.ts'
import { criarPool } from '../../src/infra/banco.ts'
import { conferirContrato } from './contrato.ts'

export const SENHA = 'senha-de-teste-ficticia'

/**
 * App sobre o banco de teste. Toda resposta de `inject` é conferida contra o OpenAPI. O limite de
 * requisições fica alto para não atrapalhar os outros testes.
 */
export async function subirApp(opcoes: OpcoesDoApp = {}) {
  const pool = criarPool(process.env.DATABASE_URL, 4)
  const app = await criarApp(pool, { limite: 100_000, limiteDeAcesso: 100_000, ...opcoes })
  app.addHook('onClose', () => pool.end())
  await app.ready()
  const injetar = app.inject.bind(app) as (pedido: InjectOptions) => ReturnType<typeof app.inject>
  const documento = app.swagger()
  app.inject = (async (pedido: InjectOptions) => {
    const resposta = await injetar(pedido)
    conferirContrato(documento, pedido, resposta)
    return resposta
  }) as typeof app.inject
  return { app, pool }
}

export type App = Awaited<ReturnType<typeof subirApp>>['app']

export const novoEmail = () => `${randomUUID()}@exemplo.test`

export async function cadastrarEEntrar(app: App) {
  const email = novoEmail()
  const cadastro = await app.inject({
    method: 'POST',
    url: '/v1/usuarios',
    payload: { nome: 'Pessoa Fictícia', email, senha: SENHA },
  })
  const sessao = await app.inject({ method: 'POST', url: '/v1/sessoes', payload: { email, senha: SENHA } })
  const { access_token, refresh_token } = sessao.json()
  return {
    email,
    usuarioId: cadastro.json().id as string,
    access_token: access_token as string,
    refresh_token: refresh_token as string,
    headers: { authorization: `Bearer ${access_token}` },
  }
}
