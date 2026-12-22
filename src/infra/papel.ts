import pg from 'pg'

// O mesmo que db/papeis.sql, para quando não há psql à mão: a tarefa de migration no ECS.
// Pode rodar de novo; a senha passa a ser a de DATABASE_URL.
const { username, password } = new URL(process.env.DATABASE_URL!)
const dono = new pg.Client({ connectionString: process.env.DATABASE_URL_DONO })
await dono.connect()
try {
  const existe = await dono.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [username])
  // CREATE ROLE não aceita parâmetro, daí o escape.
  await dono.query(
    `${existe.rowCount ? 'ALTER' : 'CREATE'} ROLE ${pg.escapeIdentifier(username)}
       LOGIN PASSWORD ${pg.escapeLiteral(decodeURIComponent(password))}`,
  )
  const { rows } = await dono.query(
    `SELECT current_setting('server_version') AS versao, coalesce(version, 'sem TLS') AS tls
       FROM pg_stat_ssl WHERE pid = pg_backend_pid()`,
  )
  console.log(`papel ${username} pronto; PostgreSQL ${rows[0].versao}, conexão ${rows[0].tls}`)
} finally {
  await dono.end()
}
