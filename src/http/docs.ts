// Swagger UI servido pela própria API. O @fastify/swagger-ui não serve: o @fastify/static dele não carrega na Vercel.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { FastifyInstance } from 'fastify'

const require = createRequire(import.meta.url)

const PAGINA = `<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>carteira-digital-api</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/docs/swagger-ui.css">
<div id="docs"></div>
<script src="/docs/swagger-ui-bundle.js"></script>
<script src="/docs/iniciar.js"></script>
</html>
`

const ARQUIVOS = {
  '/docs': ['text/html', PAGINA],
  '/docs/iniciar.js': [
    'text/javascript',
    "SwaggerUIBundle({ url: '/openapi.json', dom_id: '#docs', validatorUrl: null })\n",
  ],
  '/docs/swagger-ui.css': ['text/css', readFileSync(require.resolve('swagger-ui-dist/swagger-ui.css'), 'utf8')],
  '/docs/swagger-ui-bundle.js': [
    'text/javascript',
    readFileSync(require.resolve('swagger-ui-dist/swagger-ui-bundle.js'), 'utf8'),
  ],
} as const

// Nada de fora. O 'unsafe-inline' em estilo é exigência do Swagger UI; script, só arquivo da própria API.
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"

export function rotasDeDocumentacao(app: FastifyInstance) {
  for (const [url, [tipo, corpo]] of Object.entries(ARQUIVOS)) {
    app.get(url, { schema: { hide: true } }, async (_request, reply) =>
      reply
        .headers({ 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' })
        .type(`${tipo}; charset=utf-8`)
        .send(corpo),
    )
  }
}
