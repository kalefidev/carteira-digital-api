import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import { abrirConta, buscarConta, extrato, listarContas } from '../../aplicacao/contas.ts'
import { depositar, estornar, type Resultado, transferir } from '../../aplicacao/transferir.ts'
import { ValorInvalido } from '../../dominio/erros.ts'
import { inteiro, instante, objeto, texto, uuid } from '../esquemas.ts'
import { type CodigoDeErro, ERROS_DO_CORPO, respostas } from '../problemas.ts'
import { exigirToken } from '../sessao.ts'

// R$ 10 bilhões por movimento: bem abaixo de 2^53, onde o JSON começa a perder centavos.
const centavos = { type: 'integer', minimum: 1, maximum: 1_000_000_000_000 }
const conta = objeto({ id: uuid, saldo_centavos: inteiro, criada_em: instante })
const movimento = objeto({ transacao_id: uuid })
const porId = objeto({ id: uuid })
const comChave = {
  type: 'object',
  required: ['idempotency-key'],
  properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 255 } },
}
const nulo = (esquema: { type: string }) => ({ ...esquema, type: [esquema.type, 'null'] })
const itemDoExtrato = objeto({
  transacao_id: uuid,
  tipo: { type: 'string', enum: ['deposito', 'transferencia', 'estorno'] },
  estorna_id: nulo(uuid),
  valor_centavos: inteiro,
  criado_em: instante,
})

const ERROS_DE_ESCRITA: CodigoDeErro[] = [
  'nao-autenticado',
  'chave-reutilizada',
  'recurso-ocupado',
  ...ERROS_DO_CORPO,
]

type Chave = { 'idempotency-key': string }
type PorId = { id: string }
type ConsultaDoExtrato = { limite?: string; cursor?: string; de?: string; ate?: string }

export function rotasDaCarteira(app: FastifyInstance, pool: pg.Pool) {
  app.addHook('preValidation', exigirToken(pool))

  const seguranca = [{ token: [] }]
  const marcarRepetida = (reply: FastifyReply, repetida: boolean) => {
    if (repetida) reply.header('idempotent-replayed', 'true')
  }
  const responderMovimento = (reply: FastifyReply, { transacaoId, repetida }: Resultado) => {
    marcarRepetida(reply, repetida)
    return reply.code(201).send({ transacao_id: transacaoId })
  }

  app.post<{ Headers: Chave }>(
    '/contas',
    {
      schema: {
        summary: 'Abre uma conta',
        security: seguranca,
        headers: comChave,
        response: respostas({ 201: conta }, 'nao-autenticado', ...ERROS_DO_CORPO),
      },
    },
    async (request, reply) => {
      const chave = request.headers['idempotency-key']
      const { conta, repetida } = await abrirConta(pool, request.usuarioId, chave)
      marcarRepetida(reply, repetida)
      return reply.code(201).send(conta)
    },
  )

  app.get(
    '/contas',
    {
      schema: {
        summary: 'Contas de quem está autenticado',
        security: seguranca,
        response: respostas({ 200: objeto({ contas: { type: 'array', items: conta } }) }, 'nao-autenticado'),
      },
    },
    async (request) => ({ contas: await listarContas(pool, request.usuarioId) }),
  )

  app.get<{ Params: PorId }>(
    '/contas/:id',
    {
      schema: {
        summary: 'Uma conta e o saldo',
        security: seguranca,
        params: porId,
        response: respostas({ 200: conta }, 'nao-autenticado', 'nao-encontrado'),
      },
    },
    async (request) => buscarConta(pool, request.usuarioId, request.params.id),
  )

  app.post<{ Params: PorId; Headers: Chave; Body: { centavos: number } }>(
    '/contas/:id/depositos',
    {
      schema: {
        summary: 'Depósito fictício',
        security: seguranca,
        params: porId,
        headers: comChave,
        body: objeto({ centavos }),
        response: respostas({ 201: movimento }, 'nao-encontrado', ...ERROS_DE_ESCRITA),
      },
    },
    async (request, reply) =>
      responderMovimento(
        reply,
        await depositar(pool, {
          usuarioId: request.usuarioId,
          chave: request.headers['idempotency-key'],
          contaId: request.params.id.toLowerCase(),
          centavos: BigInt(request.body.centavos),
        }),
      ),
  )

  app.post<{ Headers: Chave; Body: { origem_id: string; destino_id: string; centavos: number } }>(
    '/transferencias',
    {
      schema: {
        summary: 'Transferência entre contas',
        security: seguranca,
        headers: comChave,
        body: objeto({ origem_id: uuid, destino_id: uuid, centavos }),
        response: respostas(
          { 201: movimento },
          'nao-encontrado',
          'saldo-insuficiente',
          'conta-repetida',
          ...ERROS_DE_ESCRITA,
        ),
      },
    },
    async (request, reply) =>
      responderMovimento(
        reply,
        await transferir(pool, {
          usuarioId: request.usuarioId,
          chave: request.headers['idempotency-key'],
          // O esquema aceita UUID em maiúsculas; o banco devolve em minúsculas.
          origemId: request.body.origem_id.toLowerCase(),
          destinoId: request.body.destino_id.toLowerCase(),
          centavos: BigInt(request.body.centavos),
        }),
      ),
  )

  app.post<{ Params: PorId; Headers: Chave }>(
    '/transacoes/:id/estornos',
    {
      schema: {
        summary: 'Estorno: quem recebeu devolve a transação inteira',
        security: seguranca,
        params: porId,
        headers: comChave,
        response: respostas(
          { 201: movimento },
          'nao-encontrado',
          'saldo-insuficiente',
          'estorno-nao-permitido',
          'ja-estornada',
          ...ERROS_DE_ESCRITA,
        ),
      },
    },
    async (request, reply) =>
      responderMovimento(
        reply,
        await estornar(pool, {
          usuarioId: request.usuarioId,
          chave: request.headers['idempotency-key'],
          transacaoId: request.params.id.toLowerCase(),
        }),
      ),
  )

  app.get<{ Params: PorId; Querystring: ConsultaDoExtrato }>(
    '/contas/:id/extrato',
    {
      schema: {
        summary: 'Extrato, do mais novo para o mais antigo',
        security: seguranca,
        params: porId,
        querystring: objeto(
          {
            limite: { type: 'string', pattern: '^([1-9][0-9]?|100)$', description: '1 a 100; padrão 20' },
            cursor: { type: 'string', maxLength: 40, description: 'proximo_cursor da página anterior' },
            de: { ...instante, description: 'a partir de (inclui)' },
            ate: { ...instante, description: 'antes de (exclui)' },
          },
          ['limite', 'cursor', 'de', 'ate'],
        ),
        response: respostas(
          { 200: objeto({ itens: { type: 'array', items: itemDoExtrato }, proximo_cursor: nulo(texto) }) },
          'nao-autenticado',
          'nao-encontrado',
        ),
      },
    },
    async (request) => {
      const { limite, cursor, de, ate } = request.query
      const { itens, proximo } = await extrato(pool, request.usuarioId, request.params.id, {
        limite: Number(limite ?? 20),
        antesDe: cursor === undefined ? undefined : lerCursor(cursor),
        de,
        ate,
      })
      return { itens, proximo_cursor: proximo === null ? null : Buffer.from(String(proximo)).toString('base64url') }
    },
  )
}

// Opaco para o cliente: o formato pode mudar sem quebrar ninguém.
function lerCursor(cursor: string): bigint {
  const id = Buffer.from(cursor, 'base64url').toString()
  if (!/^[1-9][0-9]{0,17}$/.test(id)) throw new ValorInvalido('cursor inválido')
  return BigInt(id)
}
