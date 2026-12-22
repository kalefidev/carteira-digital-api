# Desempenho

Medido em 22/12/2026 com 1 milhão de lançamentos fictícios. Os números valem para esta máquina; o que se leva para outra é a forma do plano e a quantidade de blocos lidos.

## Ambiente

| | |
|---|---|
| Banco | PostgreSQL 18.7 no Ubuntu 26.04 dentro do WSL 2, configuração padrão (`shared_buffers` 128 MB, `work_mem` 4 MB, `random_page_cost` 4) |
| Máquina | AMD Ryzen 3 3200G, 4 núcleos; 7,8 GB de memória para o WSL; SSD |
| Massa | 500 mil transações em 24 meses, 2.000 contas de cliente |
| Conta movimentada | 47.701 lançamentos |
| Conta comum | 450 lançamentos (a mediana das contas) |

Como foi medido:

- `ANALYZE` antes, uma execução para aquecer o cache, depois 15 que contam. As tabelas mostram a mediana do `Execution Time`, sem rede nem planejamento.
- Cada índice foi criado dentro de uma transação e desfeito no fim, então todos viram os mesmos dados.
- Outros programas usavam o processador ao mesmo tempo. A rodada foi repetida e as conclusões se mantiveram, mas alguns tempos têm duas faixas: o saldo em data com o índice escolhido fica entre 3,5 e 13 ms. Nesses casos, confie nos blocos.
- Os planos abaixo são de uma execução a mais, em outra rodada; por isso o tempo deles não é igual ao da tabela.
- "Fora do cache" (`read`) é fora do cache do PostgreSQL. O bloco ainda pode vir da memória do sistema operacional.

Para repetir, com um banco local vazio em `DATABASE_URL_CARGA`: `npm run carga`, `npm run medir` e `npm run medir:particao`. Com `-- planos`, os dois últimos imprimem os planos. A carga recusa host que não seja local e banco que já tenha dados. No WSL, deixe um terminal aberto durante a medição: sem nenhum, ele desliga e derruba o banco.

## Três consultas lentas

| Consulta | Conta | Antes | Depois | Blocos |
|---|---|---:|---:|---:|
| Extrato até 1 ano atrás | movimentada | 145,2 ms | 0,094 ms | 6.616 → 92 |
| | comum | 157,3 ms | 0,141 ms | 7.040 → 107 |
| Saldo em data passada | movimentada | 112,6 ms | 11,6 ms | 20.619 → 174 |
| | comum | 107,5 ms | 0,084 ms | 20.619 → 6 |
| Relatório mensal | movimentada | 179,6 ms | 80,1 ms | 20.695 → 345 |
| | comum | 97,6 ms | 0,452 ms | 20.695 → 8 |

A primeira página do extrato, sem filtro, já era rápida na conta movimentada (0,146 → 0,093 ms). Na conta comum foi de 3,4 para 0,13 ms.

### O que mudou

```sql
CREATE INDEX lancamentos_conta ON lancamentos (conta_id, criado_em, id) INCLUDE (valor_centavos);
```

Um índice para as três consultas. Mas só ele não resolvia o extrato: a consulta também teve que mudar.

**Extrato.** A versão antiga ordenava por `id` e filtrava por data. O PostgreSQL percorria a chave primária do fim para o começo e jogava fora 500.393 linhas até chegar ao período pedido. Ele não sabe que `id` e data crescem juntos, então achava esse caminho barato. Com qualquer um dos índices testados, essa consulta continuou em cerca de 145 ms na conta movimentada. Ordenando por `criado_em, id`, o filtro e a ordem são os do índice, e a leitura já começa no lugar certo.

O cursor continua sendo o `id` do último item; a consulta busca a data dele. Itens com a mesma data, ou com `id` e data em ordens diferentes, não se repetem nem somem entre páginas (`tests/banco/extrato.test.ts`).

**Saldo em data passada.** Lê só o pedaço da conta no índice e soma sem visitar a tabela (`Heap Fetches: 0`), porque o valor está no `INCLUDE`. Isso depende do `VACUUM` em dia; lançamentos recentes ainda exigem a visita.

**Relatório mensal.** O ganho na conta movimentada é de só 2,2 vezes: quase todo o tempo que sobra é calcular o mês de 47 mil linhas no fuso de São Paulo. Se isso virar problema, o caminho é guardar o fechamento de cada mês, não outro índice.

### Índices comparados

Conta movimentada, em ms. "Extrato" é a consulta nova, até 1 ano atrás. WAL é o que o banco escreve no log para gravar 1.000 transferências.

| Índice | Tamanho | Extrato | Saldo em data | Relatório | WAL |
|---|---:|---:|---:|---:|---:|
| nenhum | | 140,3 | 112,6 | 179,6 | 535 kB |
| `(conta_id, id)` | 39 MB | 49,4 | 47,9 | 124,6 | 692 kB |
| `(conta_id, criado_em, id)` | 47 MB | 0,099 | 29,2 | 125,1 | 706 kB |
| **`(conta_id, criado_em, id)` com o valor** | 56 MB | 0,094 | 11,6 | 80,1 | 722 kB |
| `(criado_em)` | 19 MB | 0,156 | 76,9 | 166,7 | 661 kB |
| o escolhido e também `(criado_em)` | 56 + 19 MB | 0,157 | 10,4 | 81,9 | 849 kB |

O índice escolhido aumenta o WAL dos lançamentos em 35%. No tempo de gravação a diferença ficou menor que a variação entre execuções, então não há número confiável para citar.

### O índice que não ajudou

`(criado_em)` parece natural para filtrar por data. Junto com o escolhido, não melhorou nenhuma consulta e **piorou** o extrato da conta movimentada, de 0,094 para 0,157 ms: o PostgreSQL preferiu percorrer a data e descartar os lançamentos das outras contas. Custaria mais 19 MB e 18% de WAL. Ficou de fora.

Sozinho, ele ajuda o extrato da conta movimentada, que aparece em quase todo trecho da tabela, mas deixa a conta comum em 12,2 ms, contra 0,141 ms com o escolhido.

### Planos

<details><summary>Extrato até 1 ano atrás, antes: 500.393 linhas descartadas</summary>

```
Limit  (cost=0.85..114.92 rows=21 width=69) (actual time=145.136..145.223 rows=21.00 loops=1)
  Buffers: shared hit=6616
  ->  Nested Loop  (cost=0.85..133439.03 rows=24565 width=69) (actual time=145.135..145.219 rows=21.00 loops=1)
        Buffers: shared hit=6616
        ->  Index Scan Backward using lancamentos_pkey on lancamentos l  (cost=0.42..64670.43 rows=24565 width=40) (actual time=145.109..145.156 rows=21.00 loops=1)
              Filter: ((criado_em < '2025-12-01 00:00:00-03'::timestamp with time zone) AND (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid))
              Rows Removed by Filter: 500393
              Index Searches: 1
              Buffers: shared hit=6532
        ->  Index Scan using transacoes_pkey on transacoes t  (cost=0.42..2.80 rows=1 width=45) (actual time=0.002..0.002 rows=1.00 loops=21)
              Index Cond: (id = l.transacao_id)
              Index Searches: 21
              Buffers: shared hit=84
Planning:
  Buffers: shared hit=20
Planning Time: 0.240 ms
Execution Time: 145.249 ms
```

</details>

Nos planos seguintes o índice aparece como `medido`, o nome usado durante a comparação.

<details><summary>Extrato até 1 ano atrás, depois</summary>

```
Limit  (cost=0.85..113.30 rows=21 width=69) (actual time=0.024..0.072 rows=21.00 loops=1)
  Buffers: shared hit=92
  ->  Nested Loop  (cost=0.85..131541.38 rows=24565 width=69) (actual time=0.023..0.069 rows=21.00 loops=1)
        Buffers: shared hit=92
        ->  Index Scan Backward using medido on lancamentos l  (cost=0.42..62772.78 rows=24565 width=40) (actual time=0.014..0.022 rows=21.00 loops=1)
              Index Cond: ((conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid) AND (criado_em < '2025-12-01 00:00:00-03'::timestamp with time zone))
              Index Searches: 1
              Buffers: shared hit=8
        ->  Index Scan using transacoes_pkey on transacoes t  (cost=0.42..2.80 rows=1 width=45) (actual time=0.002..0.002 rows=1.00 loops=21)
              Index Cond: (id = l.transacao_id)
              Index Searches: 21
              Buffers: shared hit=84
Planning:
  Buffers: shared hit=20
Planning Time: 0.226 ms
Execution Time: 0.094 ms
```

</details>
<details><summary>Saldo em data passada, antes</summary>

```
Finalize Aggregate  (cost=27894.81..27894.82 rows=1 width=8) (actual time=107.354..121.363 rows=1.00 loops=1)
  Buffers: shared hit=16006 read=4613
  ->  Gather  (cost=27894.59..27894.80 rows=2 width=32) (actual time=107.182..121.348 rows=3.00 loops=1)
        Workers Planned: 2
        Workers Launched: 2
        Buffers: shared hit=16006 read=4613
        ->  Partial Aggregate  (cost=26894.59..26894.60 rows=1 width=32) (actual time=66.510..66.511 rows=1.00 loops=3)
              Buffers: shared hit=16006 read=4613
              ->  Parallel Seq Scan on lancamentos  (cost=0.00..26869.00 rows=10235 width=8) (actual time=16.298..66.101 rows=7917.00 loops=3)
                    Filter: ((criado_em < '2025-12-01 00:00:00-03'::timestamp with time zone) AND (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid))
                    Rows Removed by Filter: 325416
                    Buffers: shared hit=16006 read=4613
Planning Time: 0.093 ms
Execution Time: 121.396 ms
```

</details>
<details><summary>Saldo em data passada, depois</summary>

```
Aggregate  (cost=1261.14..1261.15 rows=1 width=8) (actual time=3.582..3.583 rows=1.00 loops=1)
  Buffers: shared hit=174
  ->  Index Only Scan using medido on lancamentos  (cost=0.42..1199.72 rows=24565 width=8) (actual time=0.023..2.483 rows=23751.00 loops=1)
        Index Cond: ((conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid) AND (criado_em < '2025-12-01 00:00:00-03'::timestamp with time zone))
        Heap Fetches: 0
        Index Searches: 1
        Buffers: shared hit=174
Planning Time: 0.100 ms
Execution Time: 3.608 ms
```

</details>
<details><summary>Relatório mensal, antes</summary>

```
WindowAgg  (cost=28333.34..36891.14 rows=47609 width=32) (actual time=145.112..169.344 rows=24.00 loops=1)
  Window: w1 AS (ORDER BY (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text)))
  Storage: Memory  Maximum Storage: 17kB
  Buffers: shared hit=16083 read=4612
  ->  GroupAggregate  (cost=28333.17..35700.92 rows=47609 width=104) (actual time=144.549..169.180 rows=24.00 loops=1)
        Group Key: (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text))
        Buffers: shared hit=16083 read=4612
        ->  Gather Merge  (cost=28333.17..34016.74 rows=48800 width=16) (actual time=144.062..154.189 rows=47701.00 loops=1)
              Workers Planned: 2
              Workers Launched: 2
              Buffers: shared hit=16083 read=4612
              ->  Sort  (cost=27333.15..27383.98 rows=20333 width=16) (actual time=113.344..114.093 rows=15900.33 loops=3)
                    Sort Key: (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text))
                    Sort Method: quicksort  Memory: 1404kB
                    Buffers: shared hit=16083 read=4612
                    Worker 0:  Sort Method: quicksort  Memory: 1289kB
                    Worker 1:  Sort Method: quicksort  Memory: 719kB
                    ->  Parallel Seq Scan on lancamentos  (cost=0.00..25878.17 rows=20333 width=16) (actual time=17.315..90.592 rows=15900.33 loops=3)
                          Filter: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
                          Rows Removed by Filter: 317433
                          Buffers: shared hit=16007 read=4612
Planning Time: 0.129 ms
Execution Time: 169.400 ms
```

</details>
<details><summary>Relatório mensal, depois</summary>

```
WindowAgg  (cost=6180.68..9177.03 rows=47609 width=32) (actual time=62.807..79.443 rows=24.00 loops=1)
  Window: w1 AS (ORDER BY (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text)))
  Storage: Memory  Maximum Storage: 17kB
  Buffers: shared hit=345
  ->  GroupAggregate  (cost=6180.63..7986.81 rows=47609 width=104) (actual time=62.484..79.372 rows=24.00 loops=1)
        Group Key: (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text))
        Buffers: shared hit=345
        ->  Sort  (cost=6180.63..6302.63 rows=48800 width=16) (actual time=62.199..64.308 rows=47701.00 loops=1)
              Sort Key: (date_trunc('month'::text, criado_em, 'America/Sao_Paulo'::text))
              Sort Method: quicksort  Memory: 3027kB
              Buffers: shared hit=345
              ->  Index Only Scan using medido on lancamentos  (cost=0.42..2380.43 rows=48800 width=16) (actual time=0.029..56.797 rows=47701.00 loops=1)
                    Index Cond: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
                    Heap Fetches: 0
                    Index Searches: 1
                    Buffers: shared hit=345
Planning Time: 0.131 ms
Execution Time: 79.489 ms
```

</details>
<details><summary>Extrato com o índice `(criado_em)` a mais (`por_data`): a escolha pior</summary>

```
Limit  (cost=4.74..86.20 rows=21 width=69) (actual time=0.125..0.128 rows=21.00 loops=1)
  Buffers: shared hit=101
  ->  Incremental Sort  (cost=4.74..95298.70 rows=24565 width=69) (actual time=0.123..0.125 rows=21.00 loops=1)
        Sort Key: l.criado_em DESC, l.id DESC
        Presorted Key: l.criado_em
        Full-sort Groups: 1  Sort Method: quicksort  Average Memory: 27kB  Peak Memory: 27kB
        Buffers: shared hit=101
        ->  Nested Loop  (cost=0.85..94203.85 rows=24565 width=69) (actual time=0.028..0.112 rows=22.00 loops=1)
              Buffers: shared hit=101
              ->  Index Scan Backward using por_data on lancamentos l  (cost=0.42..25435.24 rows=24565 width=40) (actual time=0.020..0.065 rows=22.00 loops=1)
                    Index Cond: (criado_em < '2025-12-01 00:00:00-03'::timestamp with time zone)
                    Filter: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
                    Rows Removed by Filter: 394
                    Index Searches: 1
                    Buffers: shared hit=13
              ->  Index Scan using transacoes_pkey on transacoes t  (cost=0.42..2.80 rows=1 width=45) (actual time=0.002..0.002 rows=1.00 loops=22)
                    Index Cond: (id = l.transacao_id)
                    Index Searches: 22
                    Buffers: shared hit=88
Planning:
  Buffers: shared hit=20
Planning Time: 0.233 ms
Execution Time: 0.149 ms
```

</details>

## Página distante: `OFFSET` contra cursor

Conta movimentada, 20 itens por página, já com o índice novo.

| Página | `OFFSET` | Blocos | Cursor | Blocos |
|---:|---:|---:|---:|---:|
| 1 | 0,089 ms | 93 | 0,094 ms | 93 |
| 100 | 23,7 ms | 10.723 | 0,114 ms | 96 |
| 1.000 | 263,9 ms | 18.891 | 0,116 ms | 97 |
| 2.000 | 289,9 ms | 18.891 | 0,109 ms | 96 |

Na primeira página são iguais. Depois, o `OFFSET` precisa montar e descartar tudo o que vem antes; a partir de certo ponto o PostgreSQL desiste do índice e lê a tabela de transações inteira. O cursor entra direto na posição, então o custo não depende da página. O preço é não poder pular para uma página qualquer, o que um extrato não precisa.

<details><summary>Página 2.000 com `OFFSET`</summary>

```
Limit  (cost=41151.09..41153.53 rows=21 width=69) (actual time=291.483..311.328 rows=21.00 loops=1)
  Buffers: shared hit=16008 read=2883
  ->  Gather Merge  (cost=36494.76..42419.06 rows=50867 width=69) (actual time=259.828..310.110 rows=40001.00 loops=1)
        Workers Planned: 2
        Workers Launched: 2
        Buffers: shared hit=16008 read=2883
        ->  Sort  (cost=35494.73..35547.72 rows=21195 width=69) (actual time=200.137..200.810 rows=13758.67 loops=3)
              Sort Key: l.criado_em DESC, l.id DESC
              Sort Method: quicksort  Memory: 2894kB
              Buffers: shared hit=16008 read=2883
              Worker 0:  Sort Method: quicksort  Memory: 2231kB
              Worker 1:  Sort Method: quicksort  Memory: 2824kB
              ->  Parallel Hash Join  (cost=23007.51..33971.72 rows=21195 width=69) (actual time=24.820..177.964 rows=15900.33 loops=3)
                    Hash Cond: (t.id = l.transacao_id)
                    Buffers: shared hit=15978 read=2883
                    ->  Parallel Seq Scan on transacoes t  (cost=0.00..10417.33 rows=208333 width=45) (actual time=0.106..36.320 rows=166666.67 loops=3)
                          Buffers: shared hit=5451 read=2883
                    ->  Parallel Hash  (cost=22742.58..22742.58 rows=21195 width=40) (actual time=24.460..24.461 rows=15900.33 loops=3)
                          Buckets: 65536  Batches: 1  Memory Usage: 3904kB
                          Buffers: shared hit=10527
                          ->  Parallel Bitmap Heap Scan on lancamentos l  (cost=1858.64..22742.58 rows=21195 width=40) (actual time=2.461..20.963 rows=23850.50 loops=2)
                                Recheck Cond: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
                                Heap Blocks: exact=9459
                                Buffers: shared hit=10527
                                Worker 1:  Heap Blocks: exact=724
                                ->  Bitmap Index Scan on lancamentos_conta  (cost=0.00..1845.93 rows=50867 width=0) (actual time=3.572..3.572 rows=47701.00 loops=1)
                                      Index Cond: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
                                      Index Searches: 1
                                      Buffers: shared hit=344
Planning:
  Buffers: shared hit=20
Planning Time: 0.222 ms
Execution Time: 311.555 ms
```

</details>
<details><summary>Página 2.000 com cursor</summary>

```
Limit  (cost=9.29..150.87 rows=21 width=69) (actual time=0.034..0.081 rows=21.00 loops=1)
  Buffers: shared hit=96
  InitPlan 1
    ->  Index Scan using lancamentos_pkey on lancamentos  (cost=0.42..8.45 rows=1 width=8) (actual time=0.012..0.012 rows=1.00 loops=1)
          Index Cond: (id = '1165312'::bigint)
          Filter: (conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid)
          Index Searches: 1
          Buffers: shared hit=4
  ->  Nested Loop  (cost=0.85..114311.85 rows=16956 width=69) (actual time=0.033..0.078 rows=21.00 loops=1)
        Buffers: shared hit=96
        ->  Index Scan Backward using lancamentos_conta on lancamentos l  (cost=0.42..48891.21 rows=16956 width=40) (actual time=0.026..0.033 rows=21.00 loops=1)
              Index Cond: ((conta_id = '01a29f50-3d81-7132-a502-1a9728cb4589'::uuid) AND (ROW(criado_em, id) < ROW((InitPlan 1).col1, '1165312'::bigint)))
              Index Searches: 1
              Buffers: shared hit=12
        ->  Index Scan using transacoes_pkey on transacoes t  (cost=0.42..3.86 rows=1 width=45) (actual time=0.002..0.002 rows=1.00 loops=21)
              Index Cond: (id = l.transacao_id)
              Index Searches: 21
              Buffers: shared hit=84
Planning:
  Buffers: shared hit=20
Planning Time: 0.242 ms
Execution Time: 0.106 ms
```

</details>

## Partição por mês: medida e não adotada

A mesma massa em uma tabela com 24 partições mensais, com o mesmo índice, `ANALYZE` e `VACUUM`. As chaves estrangeiras não foram recriadas na cópia; isso não muda as leituras.

| Consulta | Conta | Tabela inteira | Por mês |
|---|---|---:|---:|
| Extrato, 1ª página | movimentada | 0,090 ms | 0,199 ms |
| Extrato até 1 ano atrás | movimentada | 0,097 ms | 0,232 ms |
| Saldo em data passada | movimentada | 11,1 ms | 14,3 ms |
| | comum | 0,081 ms | 0,239 ms |
| Relatório mensal | movimentada | 82,5 ms | 96,1 ms |
| | comum | 0,471 ms | 0,839 ms |
| Soma de uma transação (gatilho) | | 0,048 ms | 0,235 ms |
| Volume do último mês, todas as contas | | 30,6 ms | 13,0 ms |

**Decisão: não particionar.** O extrato, o saldo em data e o relatório por conta ficaram mais lentos. Só ganhou o volume mensal do sistema inteiro, que hoje ninguém consulta. (Na API existe só o extrato; saldo em data e relatório são consultas em `db/consultas`.) Há ainda dois custos:

- **Unicidade mais fraca.** Toda restrição única precisa incluir a data. `UNIQUE (transacao_id, conta_id)` deixaria passar a mesma conta duas vezes na mesma transação com datas diferentes, e o `id` sozinho deixaria de ser chave.
- **Soma zero mais cara.** O gatilho procura pela transação, sem data, e passa pelas 24 partições a cada gravação: 71 blocos em vez de 4.

A maior vantagem da partição é descartar meses antigos de uma vez, e um razão não descarta nada. Vale medir de novo se a tabela deixar de caber na memória ou se surgir uma regra de arquivamento.

## Backup e restauração

Feito com a massa de 1 milhão, para um banco novo no mesmo servidor. O arquivo ficou com 46 MB; `pg_dump` levou 14 s e `pg_restore`, 16 s.

```bash
createdb -O carteira_dono carteira_restore          # como administrador
pg_dump --format=custom --file=carteira.dump "$DATABASE_URL_CARGA"
pg_restore --exit-on-error --dbname="$URL_RESTORE" carteira.dump
psql "$URL_RESTORE" -x -f db/carga/invariantes.sql
psql "$URL_RESTORE" -f db/carga/permissoes.sql
```

O backup leva as permissões, mas não os papéis, que são do servidor. Em um servidor novo, crie antes o dono e a aplicação (`db/papeis.sql`); sem isso, o `pg_restore` para no primeiro erro.

| Conferência no banco restaurado | Resultado |
|---|---|
| Usuários, contas, transações, lançamentos | 2.000, 2.001, 500.000 e 1.000.000, iguais à origem |
| Soma de todos os lançamentos | 0 |
| Transações sem 2 lançamentos ou sem soma zero | 0 |
| Contas com saldo diferente da soma | 0 |
| MD5 do conteúdo de contas, transações e lançamentos | igual à origem |
| Índices, migrations aplicadas e sequência do `id` | iguais à origem |
| Permissões de `carteira_app` | iguais à origem |
| `carteira_app` tenta `UPDATE` e `DELETE` em `lancamentos` | `permission denied` |
| `carteira_app` tenta mudar um saldo | `permission denied` |
| `carteira_app` grava transação sem lançamentos | recusada pelo gatilho de soma zero |

Isto prova que o backup restaura e que as regras voltam junto. Não é uma rotina: não há agendamento, cópia fora da máquina nem recuperação até um instante específico.
