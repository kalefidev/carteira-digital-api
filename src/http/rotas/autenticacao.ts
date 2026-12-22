import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { cadastrar, entrar, renovar } from '../../aplicacao/autenticacao.ts'
import { inteiro, objeto, texto, uuid } from '../esquemas.ts'
import { ERROS_DO_CORPO, respostas } from '../problemas.ts'
import { exigirToken } from '../sessao.ts'

const email = { type: 'string', format: 'email', maxLength: 254 }
const usuario = objeto({ id: uuid, nome: texto, email: texto })
const tokens = objeto({ access_token: texto, refresh_token: texto, expira_em_segundos: inteiro })

export function rotasDeAutenticacao(app: FastifyInstance, pool: pg.Pool, limiteDeAcesso: number) {
  const config = { rateLimit: { max: limiteDeAcesso, timeWindow: '1 minute' } }

  app.post<{ Body: { nome: string; email: string; senha: string } }>(
    '/usuarios',
    {
      config,
      schema: {
        summary: 'Cadastro',
        body: objeto({
          nome: { type: 'string', minLength: 1, maxLength: 100 },
          email,
          senha: { type: 'string', minLength: 10, maxLength: 128 },
        }),
        response: respostas({ 201: usuario }, 'email-ja-cadastrado', ...ERROS_DO_CORPO),
      },
    },
    async (request, reply) => reply.code(201).send(await cadastrar(pool, request.body)),
  )

  app.post<{ Body: { email: string; senha: string } }>(
    '/sessoes',
    {
      config,
      schema: {
        summary: 'Login',
        body: objeto({ email, senha: { type: 'string', maxLength: 128 } }),
        response: respostas({ 201: tokens }, 'credenciais-invalidas', ...ERROS_DO_CORPO),
      },
    },
    async (request, reply) => reply.code(201).send(await entrar(pool, request.body)),
  )

  app.post<{ Body: { refresh_token: string } }>(
    '/sessoes/renovar',
    {
      config,
      schema: {
        summary: 'Troca o token de renovação por um par novo',
        body: objeto({ refresh_token: { type: 'string', maxLength: 100 } }),
        response: respostas({ 200: tokens }, 'renovacao-invalida', 'recurso-ocupado', ...ERROS_DO_CORPO),
      },
    },
    async (request) => renovar(pool, request.body.refresh_token),
  )

  app.get(
    '/usuarios/eu',
    {
      preValidation: exigirToken(pool),
      schema: {
        summary: 'Quem é o dono do token',
        security: [{ token: [] }],
        response: respostas({ 200: usuario }, 'nao-autenticado'),
      },
    },
    async (request) => {
      const { rows } = await pool.query('SELECT id, nome, email FROM usuarios WHERE id = $1', [request.usuarioId])
      return rows[0]
    },
  )
}
