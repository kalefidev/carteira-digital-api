import { abrirConta } from '../../src/aplicacao/contas.ts'
import { cadastrar } from '../../src/aplicacao/autenticacao.ts'
import { depositar, estornar, transferir } from '../../src/aplicacao/transferir.ts'
import { EmailJaCadastrado } from '../../src/dominio/erros.ts'
import { criarPool } from '../../src/infra/banco.ts'

// Dados fictícios da demonstração. A senha é pública de propósito: não há nada a proteger.
// Pode rodar de novo: as chaves de idempotência são fixas, então nada é duplicado.
const SENHA = 'demonstracao-ficticia'

const pool = criarPool(process.env.DATABASE_URL, 2)

async function pessoa(nome: string, email: string) {
  try {
    await cadastrar(pool, { nome, email, senha: SENHA })
  } catch (erro) {
    if (!(erro instanceof EmailJaCadastrado)) throw erro
  }
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM usuarios WHERE email = $1', [email])
  const usuarioId = rows[0]!.id
  const { conta } = await abrirConta(pool, usuarioId, 'seed')
  return { usuarioId, contaId: conta.id }
}

const ana = await pessoa('Ana Exemplo', 'ana@exemplo.test')
const bruno = await pessoa('Bruno Exemplo', 'bruno@exemplo.test')

await depositar(pool, { ...ana, chave: 'seed-1', centavos: 500_000n })
await depositar(pool, { ...bruno, chave: 'seed-1', centavos: 120_000n })

const enviar = (de: typeof ana, para: typeof ana, chave: string, centavos: bigint) =>
  transferir(pool, { usuarioId: de.usuarioId, chave, origemId: de.contaId, destinoId: para.contaId, centavos })

await enviar(ana, bruno, 'seed-aluguel', 150_000n)
await enviar(bruno, ana, 'seed-jantar', 8_450n)
const engano = await enviar(ana, bruno, 'seed-engano', 4_200n)
await estornar(pool, { usuarioId: bruno.usuarioId, chave: 'seed-devolucao', transacaoId: engano.transacaoId })

const { rows } = await pool.query('SELECT saldo_centavos FROM contas WHERE id = ANY($1) ORDER BY id', [
  [ana.contaId, bruno.contaId],
])
console.log('contas da demonstração:', ana.contaId, bruno.contaId, rows.map((r) => String(r.saldo_centavos)).join(' '))
await pool.end()
