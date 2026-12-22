import type { FastifyRequest } from 'fastify'
import type pg from 'pg'
import { autenticar } from '../aplicacao/autenticacao.ts'
import { NaoAutenticado } from '../dominio/erros.ts'

declare module 'fastify' {
  interface FastifyRequest {
    usuarioId: string
  }
}

export const exigirToken = (pool: pg.Pool) => async (request: FastifyRequest) => {
  const [esquema, token] = request.headers.authorization?.split(' ') ?? []
  const usuarioId = esquema?.toLowerCase() === 'bearer' && token ? await autenticar(pool, token) : undefined
  if (!usuarioId) throw new NaoAutenticado('envie o cabeçalho Authorization: Bearer <access_token>')
  request.usuarioId = usuarioId
}
