// Carga contra o ALB: k6 run -e API=http://... -e TAXA=100 tests/carga/alb.js
// 80% leitura e 20% transferência entre as duas contas fictícias, a pior disputa possível: sempre as mesmas linhas.
import http from 'k6/http'
import exec from 'k6/execution'
import { Counter, Trend } from 'k6/metrics'

const API = __ENV.API
const TAXA = Number(__ENV.TAXA || 100)
const respostas = new Counter('respostas')
const latencia = new Trend('latencia_atendidas', true)

export const options = {
  scenarios: {
    carga: {
      executor: 'constant-arrival-rate',
      rate: TAXA,
      timeUnit: '1s',
      duration: __ENV.DURACAO || '1m',
      preAllocatedVUs: Math.min(TAXA, 100),
      maxVUs: 200,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    // Um limiar por código faz o k6 mostrar a contagem de cada um. Só o de 5xx reprova.
    'respostas{status:200}': ['count>=0'],
    'respostas{status:201}': ['count>=0'],
    'respostas{status:409}': ['count>=0'],
    'respostas{status:429}': ['count>=0'],
    'respostas{status:0}': ['count>=0'],
    'respostas{status:500}': ['count==0'],
    'respostas{status:502}': ['count==0'],
    'respostas{status:503}': ['count==0'],
    'respostas{status:504}': ['count==0'],
    'latencia_atendidas{tipo:leitura}': ['p(95)>=0'],
    'latencia_atendidas{tipo:transferencia}': ['p(95)>=0'],
  },
}

function entrar(email) {
  const json = { 'content-type': 'application/json' }
  const senha = 'demonstracao-ficticia'
  const sessao = http.post(`${API}/v1/sessoes`, JSON.stringify({ email, senha }), { headers: json })
  const headers = { ...json, authorization: `Bearer ${sessao.json('access_token')}` }
  return { headers, conta: http.get(`${API}/v1/contas`, { headers }).json('contas.0') }
}

export function setup() {
  return { ana: entrar('ana@exemplo.test'), bruno: entrar('bruno@exemplo.test') }
}

export default function ({ ana, bruno }) {
  const i = exec.scenario.iterationInTest
  const [de, para] = i % 2 ? [ana, bruno] : [bruno, ana]
  let resposta
  let tipo = 'leitura'
  if (i % 10 < 2) {
    tipo = 'transferencia'
    resposta = http.post(
      `${API}/v1/transferencias`,
      JSON.stringify({ origem_id: de.conta.id, destino_id: para.conta.id, centavos: 1 }),
      { headers: { ...de.headers, 'idempotency-key': `k6-${exec.vu.idInTest}-${Date.now()}-${i}` } },
    )
  } else {
    resposta = http.get(`${API}/v1/contas/${de.conta.id}/extrato?limite=20`, { headers: de.headers })
  }
  respostas.add(1, { status: String(resposta.status) })
  if (resposta.status < 300) latencia.add(resposta.timings.duration, { tipo })
}

// Transferência não cria nem destrói dinheiro: a soma das duas contas tem de ser a mesma.
export function teardown({ ana, bruno }) {
  const soma = (a, b) => a.saldo_centavos + b.saldo_centavos
  const depois = [ana, bruno].map((p) => http.get(`${API}/v1/contas/${p.conta.id}`, { headers: p.headers }))
  if (depois.some((r) => r.status !== 200)) {
    console.log(`saldo não conferido: ${depois.map((r) => r.status)}`)
    return
  }
  const [a, b] = depois.map((r) => r.json())
  console.log(`soma dos saldos: antes ${soma(ana.conta, bruno.conta)}, depois ${soma(a, b)}`)
}
