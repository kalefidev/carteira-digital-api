import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import { CredenciaisInvalidas, EmailJaCadastrado, RenovacaoInvalida } from '../dominio/erros.ts'
import { emTransacao } from '../infra/banco.ts'
import { conferirSenha, gerarHash } from '../infra/senha.ts'

export const ACESSO_SEGUNDOS = 15 * 60
const RENOVACAO_DIAS = 7

export type Tokens = { access_token: string; refresh_token: string; expira_em_segundos: number }
export type Usuario = { id: string; nome: string; email: string }

// Tokens são opacos (256 bits aleatórios), então um SHA-256 sem sal basta para guardá-los.
const resumo = (token: string) => createHash('sha256').update(token).digest()

// E-mail desconhecido também paga o custo do Argon2, para o tempo de resposta não revelar quem existe.
const HASH_DE_NINGUEM = gerarHash(randomBytes(32).toString('hex'))

export async function cadastrar(pool: pg.Pool, { nome, email, senha }: { nome: string; email: string; senha: string }) {
  const { rows } = await pool.query<Usuario>(
    `INSERT INTO usuarios (nome, email, senha_hash) VALUES ($1, lower($2), $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, nome, email`,
    [nome, email, await gerarHash(senha)],
  )
  if (!rows[0]) throw new EmailJaCadastrado('já existe um cadastro com este e-mail')
  return rows[0]
}

export async function entrar(pool: pg.Pool, { email, senha }: { email: string; senha: string }): Promise<Tokens> {
  const { rows } = await pool.query<{ id: string; senha_hash: string | null }>(
    'SELECT id, senha_hash FROM usuarios WHERE email = lower($1)',
    [email],
  )
  const usuario = rows[0]
  const confere = await conferirSenha(senha, usuario?.senha_hash ?? (await HASH_DE_NINGUEM))
  if (!usuario || !confere) throw new CredenciaisInvalidas('e-mail ou senha incorretos')

  return emTransacao(pool, async (cliente) => {
    const sessao = await cliente.query<{ id: string }>('INSERT INTO sessoes (usuario_id) VALUES ($1) RETURNING id', [
      usuario.id,
    ])
    return emitir(cliente, sessao.rows[0]!.id)
  })
}

/** Cada token de renovação vale uma vez. Reapresentado, a sessão inteira cai. */
export async function renovar(pool: pg.Pool, token: string): Promise<Tokens> {
  const hash = resumo(token)
  const tokens = await emTransacao(pool, async (cliente) => {
    // Dois pedidos com o mesmo token: o segundo espera a linha e já a encontra usada.
    const { rows } = await cliente.query<{ sessao_id: string }>(
      `UPDATE tokens t SET usado_em = now() FROM sessoes s
        WHERE t.hash = $1 AND t.tipo = 'renovacao' AND t.usado_em IS NULL AND t.expira_em > now()
          AND s.id = t.sessao_id AND s.revogada_em IS NULL
        RETURNING t.sessao_id`,
      [hash],
    )
    if (rows[0]) return emitir(cliente, rows[0].sessao_id)

    // Já usado: alguém tem uma cópia. Não dá para saber qual dos dois é o dono.
    await cliente.query(
      `UPDATE sessoes SET revogada_em = now()
        WHERE revogada_em IS NULL
          AND id = (SELECT sessao_id FROM tokens WHERE hash = $1 AND usado_em IS NOT NULL)`,
      [hash],
    )
    return undefined
  })
  // Fora da transação: lançar lá dentro desfaria a revogação.
  if (!tokens) throw new RenovacaoInvalida('token de renovação inválido, vencido ou já usado')
  return tokens
}

/** Devolve o usuário do token de acesso, ou nada se ele não vale. */
export async function autenticar(pool: pg.Pool, token: string): Promise<string | undefined> {
  const { rows } = await pool.query<{ usuario_id: string }>(
    `SELECT s.usuario_id FROM tokens t JOIN sessoes s ON s.id = t.sessao_id
      WHERE t.hash = $1 AND t.tipo = 'acesso' AND t.expira_em > now() AND s.revogada_em IS NULL`,
    [resumo(token)],
  )
  return rows[0]?.usuario_id
}

async function emitir(cliente: pg.PoolClient, sessaoId: string): Promise<Tokens> {
  const access_token = randomBytes(32).toString('base64url')
  const refresh_token = randomBytes(32).toString('base64url')
  await cliente.query(
    `INSERT INTO tokens (hash, sessao_id, tipo, expira_em) VALUES
       ($1, $3, 'acesso', now() + make_interval(secs => $4)),
       ($2, $3, 'renovacao', now() + make_interval(days => $5))`,
    [resumo(access_token), resumo(refresh_token), sessaoId, ACESSO_SEGUNDOS, RENOVACAO_DIAS],
  )
  return { access_token, refresh_token, expira_em_segundos: ACESSO_SEGUNDOS }
}
