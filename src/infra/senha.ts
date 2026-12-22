import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derivar = promisify(argon2)

// Argon2id com os parâmetros mínimos da OWASP: 19 MiB, 2 passadas, 1 faixa.
const CUSTO = { memory: 19_456, passes: 2, parallelism: 1 }

const calcular = (senha: string, sal: Buffer, custo: typeof CUSTO) =>
  derivar('argon2id', { message: senha, nonce: sal, tagLength: 32, ...custo })

/** O custo vai junto do hash, então dá para aumentá-lo sem invalidar as senhas antigas. */
export async function gerarHash(senha: string): Promise<string> {
  const sal = randomBytes(16)
  const hash = await calcular(senha, sal, CUSTO)
  const { memory, passes, parallelism } = CUSTO
  return ['argon2id', memory, passes, parallelism, sal.toString('base64'), hash.toString('base64')].join('$')
}

export async function conferirSenha(senha: string, guardado: string): Promise<boolean> {
  const [, memory, passes, parallelism, sal, hash] = guardado.split('$')
  const custo = { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) }
  return timingSafeEqual(await calcular(senha, Buffer.from(sal!, 'base64'), custo), Buffer.from(hash!, 'base64'))
}
