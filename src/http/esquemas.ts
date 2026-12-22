export const texto = { type: 'string' } as const
export const inteiro = { type: 'integer' } as const
export const uuid = { type: 'string', format: 'uuid' } as const
export const instante = { type: 'string', format: 'date-time' } as const

/** Objeto fechado: todos os campos são obrigatórios, salvo os listados em `opcionais`. */
export function objeto(properties: Record<string, object>, opcionais: string[] = []) {
  const required = Object.keys(properties).filter((campo) => !opcionais.includes(campo))
  return { type: 'object', additionalProperties: false, required, properties }
}
