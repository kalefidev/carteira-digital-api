import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { novoEmail, SENHA, subirApp } from './apoio.ts'

let ambiente: Awaited<ReturnType<typeof subirApp>>
beforeAll(async () => {
  ambiente = await subirApp()
})
afterAll(() => ambiente.app.close())

// Mudou a API de propósito? `npx vitest run tests/api/contrato -u` regrava o arquivo.
test('docs/openapi.json é o contrato que a API gera', async () => {
  const resposta = await ambiente.app.inject({ method: 'GET', url: '/openapi.json' })
  expect(resposta.statusCode).toBe(200)
  await expect(`${JSON.stringify(resposta.json(), null, 2)}\n`).toMatchFileSnapshot('../../docs/openapi.json')
})

describe('limite de requisições', () => {
  test('cadastro e login têm um limite mais baixo que o resto', async () => {
    const { app } = await subirApp({ limiteDeAcesso: 2 })
    const entrar = () =>
      app.inject({ method: 'POST', url: '/v1/sessoes', payload: { email: novoEmail(), senha: SENHA } })

    expect([(await entrar()).statusCode, (await entrar()).statusCode]).toEqual([401, 401])
    const barrada = await entrar()
    expect(barrada.statusCode).toBe(429)
    expect(barrada.json().codigo).toBe('limite-excedido')
    expect(Number(barrada.headers['retry-after'])).toBeGreaterThan(0)
    // O limite é por rota: o resto da API continua respondendo.
    expect((await app.inject({ method: 'GET', url: '/v1/contas' })).statusCode).toBe(401)
    await app.close()
  })

  test('atrás do ALB, inventar x-forwarded-for não dá limite novo', async () => {
    const { app } = await subirApp({ limite: 1, proxyConfiavel: '127.0.0.0/8' })
    const pedir = (ips: string) => app.inject({ url: '/', headers: { 'x-forwarded-for': ips } })
    expect((await pedir('203.0.113.1')).statusCode).toBe(200)
    expect((await pedir('198.51.100.9, 203.0.113.1')).statusCode).toBe(429)
    expect((await pedir('203.0.113.2')).statusCode).toBe(200)
    await app.close()
  })

  test('rota inexistente também conta', async () => {
    const { app } = await subirApp({ limite: 1 })
    expect((await app.inject({ url: '/nada' })).statusCode).toBe(404)
    expect((await app.inject({ url: '/nada' })).statusCode).toBe(429)
    await app.close()
  })
})

test('a raiz diz o que é e onde está o contrato', async () => {
  const resposta = await ambiente.app.inject({ url: '/' })
  expect(resposta.json()).toMatchObject({ openapi: '/openapi.json', documentacao: '/docs' })
})

test('no navegador a raiz leva à documentação, servida com CSP e sem arquivo de fora', async () => {
  const raiz = await ambiente.app.inject({ url: '/', headers: { accept: 'text/html,*/*' } })
  expect([raiz.statusCode, raiz.headers.location]).toEqual([302, '/docs'])
  const pagina = await ambiente.app.inject({ url: '/docs' })
  expect(pagina.statusCode).toBe(200)
  expect(pagina.headers['content-security-policy']).toContain("script-src 'self';")
  expect(pagina.body).not.toMatch(/(src|href)="https?:/)
  for (const [, url] of pagina.body.matchAll(/(?:src|href)="(\/[^"]*)"/g)) {
    expect((await ambiente.app.inject({ url: url! })).statusCode, url).toBe(200)
  }
})
