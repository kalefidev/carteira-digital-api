import type {} from '@fastify/swagger'
import Fastify, { type FastifyError } from 'fastify'
import type pg from 'pg'
import { ErroDeDominio } from '../dominio/erros.ts'
import { enviarProblema } from './problemas.ts'
import { rotasDeAutenticacao } from './rotas/autenticacao.ts'
import { rotasDaCarteira } from './rotas/carteira.ts'

export type OpcoesDoApp = { logger?: boolean }

export async function criarApp(pool: pg.Pool, { logger = false }: OpcoesDoApp = {}) {
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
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
    // Validação do esquema, JSON quebrado, corpo grande demais: erros do próprio Fastify.
    const status = erro.statusCode ?? 500
    if (status >= 400 && status < 500) return enviarProblema(reply, 'requisicao-invalida', erro.message, status)

    request.log.error(erro)
    return enviarProblema(reply, 'erro-interno')
  })
  app.setNotFoundHandler((_request, reply) => enviarProblema(reply, 'nao-encontrado', 'rota não encontrada'))

  // Registros separados: o hook de autenticação da carteira não vale para cadastro e login.
  await app.register(async (publico) => rotasDeAutenticacao(publico, pool), { prefix: '/v1' })
  await app.register(async (protegido) => rotasDaCarteira(protegido, pool), { prefix: '/v1' })
  return app
}
