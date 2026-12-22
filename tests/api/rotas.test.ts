import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { auditar, RAZAO_INTEGRO } from '../apoio.ts'
import { cadastrarEEntrar, subirApp } from './apoio.ts'

let ambiente: Awaited<ReturnType<typeof subirApp>>
let pool: pg.Pool
beforeAll(async () => {
  ambiente = await subirApp()
  pool = ambiente.pool
})
afterAll(async () => {
  expect(await auditar(pool)).toEqual(RAZAO_INTEGRO)
  await ambiente.app.close()
})

type Pessoa = Awaited<ReturnType<typeof cadastrarEEntrar>>

const get = (quem: Pessoa, url: string) => ambiente.app.inject({ method: 'GET', url, headers: quem.headers })
const post = (quem: Pessoa, url: string, payload?: object, chave: string = randomUUID()) =>
  ambiente.app.inject({ method: 'POST', url, payload, headers: { ...quem.headers, 'idempotency-key': chave } })

async function pessoaComConta() {
  const pessoa = await cadastrarEEntrar(ambiente.app)
  const contaId: string = (await post(pessoa, '/v1/contas')).json().id
  return { ...pessoa, contaId }
}
type Cliente = Awaited<ReturnType<typeof pessoaComConta>>

let ana: Cliente
let bia: Cliente
beforeEach(async () => {
  ana = await pessoaComConta()
  bia = await pessoaComConta()
})

const depositar = (quem: Cliente, centavos: number, chave?: string) =>
  post(quem, `/v1/contas/${quem.contaId}/depositos`, { centavos }, chave)
const transferir = (de: Cliente, para: Cliente, centavos: number, chave?: string) =>
  post(de, '/v1/transferencias', { origem_id: de.contaId, destino_id: para.contaId, centavos }, chave)
const saldo = async (quem: Cliente): Promise<number> =>
  (await get(quem, `/v1/contas/${quem.contaId}`)).json().saldo_centavos

describe('contas', () => {
  test('abre, lista e consulta', async () => {
    const segunda = await post(ana, '/v1/contas')
    expect(segunda.statusCode).toBe(201)
    expect(segunda.json()).toMatchObject({ saldo_centavos: 0 })

    const lista = (await get(ana, '/v1/contas')).json()
    expect(lista.contas.map((c: { id: string }) => c.id)).toEqual([ana.contaId, segunda.json().id])
  })

  test('a mesma chave abre uma conta só', async () => {
    const primeira = await post(ana, '/v1/contas', undefined, 'abrir')
    const repetida = await post(ana, '/v1/contas', undefined, 'abrir')
    expect(repetida.json()).toEqual(primeira.json())
    expect(repetida.headers['idempotent-replayed']).toBe('true')
    expect((await get(ana, '/v1/contas')).json().contas).toHaveLength(2)
  })
})

describe('movimentos', () => {
  test('depósito, transferência e estorno', async () => {
    expect((await depositar(ana, 1000)).statusCode).toBe(201)
    const envio = await transferir(ana, bia, 300)
    expect(envio.statusCode).toBe(201)
    expect(await saldo(ana)).toBe(700)
    expect(await saldo(bia)).toBe(300)

    const estorno = await post(bia, `/v1/transacoes/${envio.json().transacao_id}/estornos`)
    expect(estorno.statusCode).toBe(201)
    expect(await saldo(ana)).toBe(1000)
    expect(await saldo(bia)).toBe(0)
  })

  test('repetir a chave devolve a mesma transação e avisa no cabeçalho', async () => {
    const primeira = await depositar(ana, 500, 'k')
    const repetida = await depositar(ana, 500, 'k')
    expect(repetida.statusCode).toBe(201)
    expect(repetida.json()).toEqual(primeira.json())
    expect(primeira.headers['idempotent-replayed']).toBeUndefined()
    expect(repetida.headers['idempotent-replayed']).toBe('true')
    expect(await saldo(ana)).toBe(500)
  })

  test('escrita sem Idempotency-Key é recusada', async () => {
    const resposta = await ambiente.app.inject({
      method: 'POST',
      url: `/v1/contas/${ana.contaId}/depositos`,
      headers: ana.headers,
      payload: { centavos: 1 },
    })
    expect(resposta.statusCode).toBe(400)
  })

  test.each([0, -1, 1.5, '10', true, null, 1_000_000_000_001])('não aceita %j como valor', async (centavos) => {
    const resposta = await post(ana, `/v1/contas/${ana.contaId}/depositos`, { centavos })
    expect(resposta.statusCode).toBe(400)
  })

  test('campo desconhecido é recusado, não ignorado', async () => {
    const resposta = await post(ana, `/v1/contas/${ana.contaId}/depositos`, { centavos: 1, saldo: 9 })
    expect(resposta.statusCode).toBe(400)
  })

  test('UUID em maiúsculas é o mesmo UUID', async () => {
    const id = ana.contaId.toUpperCase()
    expect((await post(ana, `/v1/contas/${id}/depositos`, { centavos: 5 })).statusCode).toBe(201)
    const paraSi = await post(ana, '/v1/transferencias', { origem_id: id, destino_id: ana.contaId, centavos: 1 })
    expect(paraSi.json().codigo).toBe('conta-repetida')
  })

  test('saldo insuficiente e origem igual ao destino', async () => {
    expect((await transferir(ana, bia, 1)).json()).toMatchObject({ status: 422, codigo: 'saldo-insuficiente' })
    expect((await transferir(ana, ana, 1)).json()).toMatchObject({ status: 422, codigo: 'conta-repetida' })
  })

  test('trava presa por outra transação responde 503 com Retry-After', async () => {
    const dona = await pool.connect()
    await dona.query('BEGIN')
    await dona.query('SELECT 1 FROM contas WHERE id = $1 FOR UPDATE', [ana.contaId])
    const resposta = await depositar(ana, 1)
    await dona.query('ROLLBACK')
    dona.release()
    expect(resposta.statusCode).toBe(503)
    expect(resposta.json().codigo).toBe('recurso-ocupado')
    expect(resposta.headers['retry-after']).toBe('1')
  })
})

test('conta e transação alheias respondem 404, iguais às inexistentes', async () => {
  await depositar(ana, 1000)
  const envio = (await transferir(ana, bia, 100)).json().transacao_id
  const caio = await pessoaComConta()
  const inexistente = randomUUID()

  for (const contaId of [ana.contaId, inexistente]) {
    const tentativas = [
      await get(caio, `/v1/contas/${contaId}`),
      await get(caio, `/v1/contas/${contaId}/extrato`),
      await post(caio, `/v1/contas/${contaId}/depositos`, { centavos: 1 }),
      await post(caio, '/v1/transferencias', { origem_id: contaId, destino_id: caio.contaId, centavos: 1 }),
    ]
    for (const resposta of tentativas) {
      expect(resposta.statusCode).toBe(404)
      expect(resposta.json().codigo).toBe('nao-encontrado')
    }
  }
  for (const transacaoId of [envio, inexistente]) {
    expect((await post(caio, `/v1/transacoes/${transacaoId}/estornos`)).statusCode).toBe(404)
  }
  expect(await saldo(ana)).toBe(900)
})

describe('extrato', () => {
  const extrato = (query = '') => get(ana, `/v1/contas/${ana.contaId}/extrato${query}`)
  type Item = { valor_centavos: number; criado_em: string; tipo: string }

  test('vem do mais novo para o mais antigo, em páginas, sem repetir nem pular', async () => {
    for (const valor of [1, 2, 3, 4, 5]) await depositar(ana, valor)

    const primeira = (await extrato('?limite=2')).json()
    expect(primeira.itens.map((i: Item) => i.valor_centavos)).toEqual([5, 4])
    expect(primeira.itens[0]).toMatchObject({ tipo: 'deposito', estorna_id: null })

    // Um lançamento novo entre as páginas não desloca as seguintes (com OFFSET deslocaria).
    await depositar(ana, 6)
    const segunda = (await extrato(`?limite=2&cursor=${primeira.proximo_cursor}`)).json()
    expect(segunda.itens.map((i: Item) => i.valor_centavos)).toEqual([3, 2])
    const terceira = (await extrato(`?limite=2&cursor=${segunda.proximo_cursor}`)).json()
    expect(terceira.itens.map((i: Item) => i.valor_centavos)).toEqual([1])
    expect(terceira.proximo_cursor).toBeNull()
  })

  test('página do tamanho exato não anuncia uma próxima', async () => {
    await depositar(ana, 1)
    await depositar(ana, 2)
    expect((await extrato('?limite=2')).json().proximo_cursor).toBeNull()
  })

  test('filtra por data: de inclui, ate exclui', async () => {
    for (const valor of [1, 2, 3]) await depositar(ana, valor)
    // Datas controladas, gravadas pelo dono: a aplicação não altera lançamento.
    const { default: pg } = await import('pg')
    const dono = new pg.Client({ connectionString: process.env.DATABASE_URL_DONO })
    await dono.connect()
    await dono.query(
      `UPDATE lancamentos SET criado_em = make_timestamptz(2026, 1, valor_centavos::int, 12, 0, 0, 'UTC')
        WHERE conta_id = $1`,
      [ana.contaId],
    )
    await dono.end()

    const valores = async (query: string) => (await extrato(query)).json().itens.map((i: Item) => i.valor_centavos)
    expect(await valores('?de=2026-01-02T12:00:00Z')).toEqual([3, 2])
    expect(await valores('?ate=2026-01-02T12:00:00Z')).toEqual([1])
    expect(await valores('?de=2026-01-02T00:00:00Z&ate=2026-01-03T00:00:00Z')).toEqual([2])
    // Horário com fuso: 09:00 em -03:00 é 12:00 UTC.
    expect(await valores('?de=2026-01-03T09:00:00-03:00')).toEqual([3])
  })

  test.each(['limite=0', 'limite=101', 'limite=x', 'cursor=lixo', 'de=ontem', 'ate=2026-01-01'])(
    'recusa %s',
    async (query) => {
      expect((await extrato(`?${query}`)).statusCode).toBe(400)
    },
  )
})
