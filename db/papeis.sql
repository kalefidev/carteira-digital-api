-- Rodar uma vez por servidor, como administrador, antes das migrations:
--   psql "$DATABASE_URL_DONO" -v senha_app="..." -f db/papeis.sql
-- Fica fora das migrations porque papel é do servidor inteiro, não do banco, e tem senha.
\set ON_ERROR_STOP on
CREATE ROLE carteira_app LOGIN PASSWORD :'senha_app';
