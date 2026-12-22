import type { FastifyReply } from 'fastify'

/** Todo erro que a API devolve está aqui: status HTTP e título. */
export const PROBLEMAS = {
  'requisicao-invalida': [400, 'Requisição inválida'],
  'credenciais-invalidas': [401, 'E-mail ou senha incorretos'],
  'nao-autenticado': [401, 'Token de acesso ausente ou inválido'],
  'renovacao-invalida': [401, 'Token de renovação inválido'],
  'nao-encontrado': [404, 'Não encontrado'],
  'email-ja-cadastrado': [409, 'E-mail já cadastrado'],
  'chave-reutilizada': [422, 'Chave de idempotência reutilizada'],
  'saldo-insuficiente': [422, 'Saldo insuficiente'],
  'conta-repetida': [422, 'Origem e destino iguais'],
  'corpo-grande-demais': [413, 'Corpo grande demais'],
  'tipo-nao-suportado': [415, 'Tipo de conteúdo não suportado'],
  'limite-excedido': [429, 'Muitas requisições'],
  'estorno-nao-permitido': [422, 'Estorno não permitido'],
  'ja-estornada': [409, 'Transação já estornada'],
  'erro-interno': [500, 'Erro interno'],
  'recurso-ocupado': [503, 'Conta ocupada'],
} as const

export type CodigoDeErro = keyof typeof PROBLEMAS

export function enviarProblema(reply: FastifyReply, codigo: CodigoDeErro, detail?: string) {
  const [status, title] = PROBLEMAS[codigo]
  return reply
    .code(status)
    .type('application/problem+json')
    .send({ type: `urn:carteira-digital:erro:${codigo}`, title, status, detail, codigo })
}

const esquemaDoProblema = {
  type: 'object',
  required: ['type', 'title', 'status', 'codigo'],
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    codigo: { type: 'string' },
  },
}

/** Só quem recebe corpo pode devolver estes. */
export const ERROS_DO_CORPO: CodigoDeErro[] = ['corpo-grande-demais', 'tipo-nao-suportado']

/** Esquemas de resposta de uma rota: o de sucesso e os erros que ela pode devolver. */
export function respostas(sucesso: Record<number, object>, ...codigos: CodigoDeErro[]) {
  const porStatus = new Map<number, CodigoDeErro[]>()
  for (const codigo of [...codigos, 'requisicao-invalida', 'limite-excedido', 'erro-interno'] as const) {
    const status = PROBLEMAS[codigo][0]
    porStatus.set(status, [...(porStatus.get(status) ?? []), codigo])
  }
  const erros = [...porStatus].map(([status, lista]) => [
    status,
    { description: lista.join(', '), content: { 'application/problem+json': { schema: esquemaDoProblema } } },
  ])
  return { ...sucesso, ...Object.fromEntries(erros) }
}
