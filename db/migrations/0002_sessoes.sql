-- Senha nula: usuário sem login (os criados direto no banco pelos testes).
ALTER TABLE usuarios ADD COLUMN senha_hash text;

CREATE TABLE sessoes (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  usuario_id  uuid NOT NULL REFERENCES usuarios,
  revogada_em timestamptz,
  criada_em   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tokens (
  -- SHA-256 do token. O token em si só existe com o cliente.
  hash      bytea PRIMARY KEY,
  sessao_id uuid NOT NULL REFERENCES sessoes,
  tipo      text NOT NULL CHECK (tipo IN ('acesso', 'renovacao')),
  expira_em timestamptz NOT NULL,
  -- Só o de renovação é marcado: apresentado de novo, derruba a sessão.
  usado_em  timestamptz
);

GRANT SELECT, INSERT ON sessoes, tokens TO carteira_app;
GRANT UPDATE (revogada_em) ON sessoes TO carteira_app;
GRANT UPDATE (usado_em) ON tokens TO carteira_app;
