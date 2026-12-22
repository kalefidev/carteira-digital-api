-- O que carteira_app pode fazer em cada tabela e coluna. Comparar antes e depois de restaurar.
SELECT table_name AS tabela, '*' AS coluna, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS pode
  FROM information_schema.role_table_grants
 WHERE grantee = 'carteira_app' AND table_schema = 'public' GROUP BY table_name
UNION ALL
SELECT c.table_name, c.column_name, string_agg(c.privilege_type, ', ' ORDER BY c.privilege_type)
  FROM information_schema.column_privileges c
 WHERE c.grantee = 'carteira_app' AND c.table_schema = 'public'
   AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants t
                    WHERE t.grantee = c.grantee AND t.table_schema = c.table_schema
                      AND t.table_name = c.table_name AND t.privilege_type = c.privilege_type)
 GROUP BY c.table_name, c.column_name
 ORDER BY 1, 2;
