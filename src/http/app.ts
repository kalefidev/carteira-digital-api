import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import Fastify, { type FastifyError } from 'fastify'
import type pg from 'pg'
import { ErroDeDominio } from '../dominio/erros.ts'
import { enviarProblema } from './problemas.ts'
import { rotasDeAutenticacao } from './rotas/autenticacao.ts'
import { rotasDaCarteira } from './rotas/carteira.ts'

export type OpcoesDoApp = {
  logger?: boolean
  /** Requisições por minuto e por IP, somando todas as rotas que não têm limite próprio. */
  limite?: number
  /** O mesmo para cadastro, login e renovação, onde se tenta adivinhar senha. */
  limiteDeAcesso?: number
  /** Rede do balanceador (CIDR, separados por vírgula). Sem ela, x-forwarded-for é ignorado. */
  proxyConfiavel?: string
}

export async function criarApp(
  pool: pg.Pool,
  { logger = false, limite = 100, limiteDeAcesso = 10, proxyConfiavel = '' }: OpcoesDoApp = {},
) {
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
    // Na Vercel o IP do cliente vem em x-forwarded-for, que a plataforma sobrescreve. O ALB só acrescenta
    // o IP no fim da lista: confiando só na rede dele, o que o cliente inventar antes é ignorado.
    trustProxy: process.env.VERCEL ? true : proxyConfiavel || false,
    // Sem conversão de tipo: "10", true e null não viram dinheiro. Campo a mais é erro, não é descartado.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })
  app.decorateRequest('usuarioId', '')

  app.setErrorHandler((erro: FastifyError | ErroDeDominio, request, reply) => {
    if (erro instanceof ErroDeDominio) {
      if (erro.codigo === 'nao-autenticado') reply.header('www-authenticate', 'Bearer')
      return enviarProblema(reply, erro.codigo, erro.message)
    }
    // 55P03: a espera por uma trava passou do limite. Nada foi gravado.
    if (erro.code === '55P03') {
      reply.header('retry-after', 1)
      return enviarProblema(reply, 'recurso-ocupado', 'tente de novo com a mesma Idempotency-Key')
    }
    // O resto dos 4xx vem do próprio Fastify: esquema, JSON quebrado, tamanho, tipo e limite.
    const status = erro.statusCode ?? 500
    if (status === 429) return enviarProblema(reply, 'limite-excedido', 'espere o tempo indicado em Retry-After')
    if (status === 413) return enviarProblema(reply, 'corpo-grande-demais', erro.message)
    if (status === 415) return enviarProblema(reply, 'tipo-nao-suportado', erro.message)
    if (status >= 400 && status < 500) return enviarProblema(reply, 'requisicao-invalida', erro.message)

    request.log.error(erro)
    return enviarProblema(reply, 'erro-interno')
  })
  // Os plugins vêm antes das rotas: os dois se ligam a cada rota no momento em que ela é criada.
  await app.register(rateLimit, { max: limite, timeWindow: '1 minute' })
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'carteira-digital-api',
        version: '0.1.0',
        description:
          'Projeto de demonstração; o dinheiro é fictício. Valores em centavos. Erros em ' +
          'application/problem+json, com o campo `codigo`. Para experimentar: entre em POST /v1/sessoes com ' +
          'ana@exemplo.test e a senha pública demonstracao-ficticia, e cole o access_token em Authorize.',
      },
      components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    },
  })
  // Documentação navegável, com os arquivos servidos pela própria API e CSP do plugin.
  await app.register(swaggerUi, { routePrefix: '/docs', staticCSP: true })
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_request, reply) =>
    enviarProblema(reply, 'nao-encontrado', 'rota não encontrada'),
  )

  // Navegador vai para a documentação; o resto (healthcheck, curl) continua recebendo o JSON.
  app.get('/', { schema: { hide: true } }, async (request, reply) => {
    reply.header('vary', 'accept')
    if (request.headers.accept?.includes('text/html')) return reply.redirect('/docs')
    return {
      nome: 'carteira-digital-api',
      aviso: 'projeto de demonstração, dinheiro fictício',
      documentacao: '/docs',
      openapi: '/openapi.json',
    }
  })
  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger())

  // Registros separados: o hook de autenticação da carteira não vale para cadastro e login.
  await app.register(async (publico) => rotasDeAutenticacao(publico, pool, limiteDeAcesso), { prefix: '/v1' })
  await app.register(async (protegido) => rotasDaCarteira(protegido, pool), { prefix: '/v1' })
  return app
}
