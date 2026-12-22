import { criarApp } from './http/app.ts'
import { criarPool } from './infra/banco.ts'

const app = await criarApp(criarPool(process.env.DATABASE_URL), { logger: true })
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' })
