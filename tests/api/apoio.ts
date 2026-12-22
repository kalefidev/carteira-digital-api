import { randomUUID } from 'node:crypto'
import { criarApp, type OpcoesDoApp } from '../../src/http/app.ts'
import { criarPool } from '../../src/infra/banco.ts'

export const SENHA = 'senha-de-teste-ficticia'

/** App sobre o banco de teste. */
export async function subirApp(opcoes: OpcoesDoApp = {}) {
  const pool = criarPool(process.env.DATABASE_URL, 4)
  const app = await criarApp(pool, opcoes)
  app.addHook('onClose', () => pool.end())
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
