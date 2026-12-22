// A Vercel só reconhece como entrada um arquivo que importa o fastify.
import type { FastifyInstance } from 'fastify'
import { criarApp } from './http/app.ts'
import { criarPool } from './infra/banco.ts'

const pool = criarPool(process.env.DATABASE_URL)
const app: FastifyInstance = await criarApp(pool, {
  logger: true,
  limite: Number(process.env.LIMITE_POR_MINUTO ?? 100),
  proxyConfiavel: process.env.PROXY_CONFIAVEL,
})
app.addHook('onClose', () => pool.end())
// Em contêiner o node é o processo 1 e ignora SIGTERM sem ouvinte: o pedido em andamento seria cortado.
process.once('SIGTERM', () => app.close())
// Sem await: a Vercel captura o servidor, e esperar o listen travaria a carga do módulo.
app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' })
