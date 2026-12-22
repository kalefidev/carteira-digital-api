// A Vercel só reconhece como entrada um arquivo que importa o fastify.
import type { FastifyInstance } from 'fastify'
import { criarApp } from './http/app.ts'
import { criarPool } from './infra/banco.ts'

const app: FastifyInstance = await criarApp(criarPool(process.env.DATABASE_URL), { logger: true })
// Sem await: a Vercel captura o servidor, e esperar o listen travaria a carga do módulo.
app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' })
