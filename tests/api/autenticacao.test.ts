import { createHash } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { cadastrarEEntrar, novoEmail, SENHA, subirApp } from './apoio.ts'

let ambiente: Awaited<ReturnType<typeof subirApp>>
beforeAll(async () => {
  ambiente = await subirApp()
})
afterAll(() => ambiente.app.close())

const post = (url: string, payload: object) => ambiente.app.inject({ method: 'POST', url, payload })
const renovar = (refresh_token: string) => post('/v1/sessoes/renovar', { refresh_token })
const eu = (token: string) =>
  ambiente.app.inject({ method: 'GET', url: '/v1/usuarios/eu', headers: { authorization: `Bearer ${token}` } })
const sha256 = (token: string) => createHash('sha256').update(token).digest()

test('cadastra, entra e usa o token de acesso', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)

  const resposta = await eu(pessoa.access_token)
  expect(resposta.statusCode).toBe(200)
  expect(resposta.json()).toEqual({ id: pessoa.usuarioId, nome: 'Pessoa Fictícia', email: pessoa.email })
})

test('o banco guarda só o hash da senha e dos tokens', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const { rows } = await ambiente.pool.query('SELECT senha_hash FROM usuarios WHERE id = $1', [pessoa.usuarioId])
  expect(rows[0].senha_hash).toMatch(/^argon2id\$/)
  expect(rows[0].senha_hash).not.toContain(SENHA)

  const guardados = await ambiente.pool.query('SELECT tipo FROM tokens WHERE hash = ANY($1) ORDER BY tipo', [
    [sha256(pessoa.access_token), sha256(pessoa.refresh_token)],
  ])
  expect(guardados.rows).toEqual([{ tipo: 'acesso' }, { tipo: 'renovacao' }])
})

test('e-mail repetido é recusado, mesmo com outras maiúsculas', async () => {
  const email = novoEmail()
  await post('/v1/usuarios', { nome: 'A', email, senha: SENHA })
  const resposta = await post('/v1/usuarios', { nome: 'B', email: email.toUpperCase(), senha: SENHA })
  expect(resposta.statusCode).toBe(409)
  expect(resposta.json().codigo).toBe('email-ja-cadastrado')
})

test('senha curta é recusada', async () => {
  const resposta = await post('/v1/usuarios', { nome: 'A', email: novoEmail(), senha: 'curta' })
  expect(resposta.statusCode).toBe(400)
})

test('senha errada e e-mail desconhecido respondem igual', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const errada = await post('/v1/sessoes', { email: pessoa.email, senha: `${SENHA}x` })
  const desconhecido = await post('/v1/sessoes', { email: novoEmail(), senha: SENHA })
  expect(errada.statusCode).toBe(401)
  expect(errada.json().codigo).toBe('credenciais-invalidas')
  expect(desconhecido.json()).toEqual(errada.json())
})

test('sem token, com token inventado ou com o token de renovação no lugar do de acesso: 401', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  expect((await ambiente.app.inject({ method: 'GET', url: '/v1/usuarios/eu' })).statusCode).toBe(401)
  expect((await eu('inventado')).json().codigo).toBe('nao-autenticado')
  expect((await eu(pessoa.refresh_token)).statusCode).toBe(401)
  expect((await renovar(pessoa.access_token)).json().codigo).toBe('renovacao-invalida')
})

test('token de acesso vencido não vale', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  // O papel da aplicação não pode mexer na validade; o teste usa o dono.
  const { default: pg } = await import('pg')
  const dono = new pg.Client({ connectionString: process.env.DATABASE_URL_DONO })
  await dono.connect()
  await dono.query(`UPDATE tokens SET expira_em = now() WHERE hash = $1`, [sha256(pessoa.access_token)])
  await dono.end()
  expect((await eu(pessoa.access_token)).statusCode).toBe(401)
})

test('renovar troca os dois tokens', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const resposta = await renovar(pessoa.refresh_token)
  expect(resposta.statusCode).toBe(200)
  const novos = resposta.json()
  expect(novos.refresh_token).not.toBe(pessoa.refresh_token)
  expect((await eu(novos.access_token)).statusCode).toBe(200)
})

test('reusar um token de renovação derruba a sessão inteira', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const novos = (await renovar(pessoa.refresh_token)).json()

  const reuso = await renovar(pessoa.refresh_token)
  expect(reuso.statusCode).toBe(401)
  expect(reuso.json().codigo).toBe('renovacao-invalida')
  // Quem tinha os tokens novos (o dono ou quem copiou) também perde o acesso.
  expect((await eu(novos.access_token)).statusCode).toBe(401)
  expect((await renovar(novos.refresh_token)).statusCode).toBe(401)
})

test('a mesma renovação enviada ao mesmo tempo só é aceita uma vez', async () => {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const respostas = await Promise.all(Array.from({ length: 5 }, () => renovar(pessoa.refresh_token)))
  expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 401, 401, 401, 401])
})
