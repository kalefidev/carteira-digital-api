import { migrar } from '../src/infra/migrar.ts'

export default async function () {
  await migrar(process.env.DATABASE_URL_DONO)
}
