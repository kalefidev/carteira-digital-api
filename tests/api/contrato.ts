import { Ajv } from 'ajv'
import ajvFormats from 'ajv-formats'
import type { InjectOptions, LightMyRequestResponse } from 'fastify'

const ajv = new Ajv({ strict: false })
ajvFormats.default(ajv)

type Documento = {
  paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: object }> }> }>>
}

/** Confere uma resposta contra o OpenAPI: o status tem que estar documentado e o corpo, bater com o esquema. */
export function conferirContrato(documento: unknown, pedido: InjectOptions, resposta: LightMyRequestResponse) {
  const { paths } = documento as Documento
  const metodo = String(pedido.method ?? 'GET').toLowerCase()
  const caminho = String(pedido.url).split('?')[0]!
  const modelo = Object.keys(paths).find((rota) =>
    new RegExp(`^${rota.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(caminho),
  )
  if (!modelo) return

  const operacao = paths[modelo]![metodo]
  if (!operacao) return
  const rotulo = `${metodo.toUpperCase()} ${modelo} ${resposta.statusCode}`
  const documentada = operacao.responses[resposta.statusCode]
  if (!documentada) throw new Error(`fora do contrato: ${rotulo} não está no OpenAPI`)

  const tipo = String(resposta.headers['content-type']).split(';')[0]!
  const esquema = documentada.content?.[tipo]?.schema
  if (!esquema) throw new Error(`fora do contrato: ${rotulo} respondeu ${tipo}, não documentado`)
  if (!ajv.validate(esquema, resposta.json())) {
    throw new Error(`fora do contrato: ${rotulo}: ${ajv.errorsText()}`)
  }
}
