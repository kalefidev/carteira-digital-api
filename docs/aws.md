# A mesma API em VPC, ECS e RDS

A API rodou na AWS por menos de meia hora em 22/12/2026, foi medida e destruída no mesmo dia. **Não está no ar**; a demonstração permanente é a da Vercel com Neon. As saídas abaixo são reais, com o número da conta e o endereço do banco removidos.

```mermaid
flowchart LR
  internet -->|HTTP 80| alb[ALB<br>2 sub-redes públicas]
  alb -->|3000| t1[tarefa Fargate<br>us-east-2a]
  alb -->|3000| t2[tarefa Fargate<br>us-east-2b]
  t1 -->|5432, TLS| rds[(RDS PostgreSQL 18<br>sub-rede privada)]
  t2 -->|5432, TLS| rds
```

- **Rede:** cada grupo de segurança só aceita o anterior. As tarefas têm IP público para sair (ECR, SSM, logs) sem pagar NAT, mas só o ALB consegue entrar nelas.
- **Segredos:** uma URL por papel do banco no SSM Parameter Store. A API não consegue ler a do dono. As senhas são geradas como valores efêmeros do Terraform e não ficam no estado.
- **Deploy:** workflow manual, com credencial temporária por OIDC. Ele publica a imagem, roda a migration em uma tarefa avulsa e só então troca a API. Não cria infraestrutura e para se o ambiente não existir.

## Custo

Preços oficiais de us-east-2 (Pricing API, 22/12/2026).

| Item | Conta | US$ por hora |
|---|---|---|
| ALB | 0,0225 + 1 LCU × 0,008 | 0,0305 |
| Fargate, 2 tarefas de 0,25 vCPU e 0,5 GB | 2 × (0,25 × 0,04048 + 0,5 × 0,004445) | 0,0247 |
| IPv4 público, 2 do ALB e 2 das tarefas | 4 × 0,005 | 0,0200 |
| RDS `db.t4g.micro` | 0,016 | 0,0160 |
| Disco do RDS, 5 GB gp2 | 5 × 0,115 ÷ 730 | 0,0008 |
| **Total** | | **0,0920** |

## Healthcheck do ALB

Duas tarefas saudáveis, uma por zona. O healthcheck não consulta o banco de propósito: se o RDS cair, trocar a tarefa não resolve. O deploy confere o caminho inteiro com um login.

```
|          DescribeTargetHealth          |
| Estado  |      IP       |    Zona      |
|  healthy|  10.20.0.136  |  us-east-2a  |
|  healthy|  10.20.1.93   |  us-east-2b  |
```

Log do deploy pelo GitHub Actions (trechos):

```
trava de custo: conta FREE e ACTIVE
papel carteira_app pronto; PostgreSQL 18.7, conexão TLSv1.3
aplicadas: 0001_razao.sql, 0002_sessoes.sql, 0003_contas_e_fechamento.sql, 0004_indice_do_extrato.sql
login: 201
```

## O banco não é alcançável da internet

```
Publico: False    Versao: 18.7    Cifrado: True
rotas das sub-redes privadas:   10.20.0.0/16 -> local     (nenhuma outra)
entrada:  alb     80    de 0.0.0.0/0
          tarefa  3000  só do grupo do alb
          banco   5432  só do grupo da tarefa
de fora, o nome resolve para:   10.20.10.110
de fora, TCP na 5432:           falhou: TimeoutError timed out
```

De dentro da VPC, com a senha certa, sem TLS também não entra:

```
sslmode=disable: recusado, no pg_hba.conf entry for host <ip>, user "carteira_app", database "carteira", no encryption
sslmode=verify-full: conectou {"version":"TLSv1.3","cipher":"TLS_AES_256_GCM_SHA384"}
```

## Tarefa morta e reposta

`aws ecs stop-task` em uma das duas, com pedidos em sequência durante a troca:

```
0s   aws ecs stop-task 2297a884...
8s   tarefas [d3d5be57]           alvos [healthy healthy]
37s  tarefas [837d8c87 d3d5be57]  alvos [draining healthy]
61s  tarefas [837d8c87 d3d5be57]  alvos [healthy initial]
67s  tarefas [837d8c87 d3d5be57]  alvos [healthy healthy]
durante a troca: 33 respostas 200, 0 falhas
```

São poucos pedidos (cerca de um a cada 2 segundos): mostra que o serviço seguiu de pé, não que nenhuma conexão se perderia sob carga.

## Carga de 1 minuto

k6 a partir de um computador em Brasília, contra o ALB: 80% extrato e 20% transferência, sempre entre as mesmas duas contas ([script](../tests/carga/alb.js)).

| Rodada | Limite por IP e tarefa | Pedidos | Atendidos | 429 | 5xx | Não enviados pelo k6 | Mediana da leitura | p95 da leitura |
|---|---|---|---|---|---|---|---|---|
| 20/s | 100/min (padrão) | 1.201 | 236 | 965 | 0 | 0 | 196 ms | 249 ms |
| 100/s | desligado | 6.002 | 6.002 | 0 | 0 | 0 | 171 ms | 247 ms |
| 300/s | desligado | 17.438 | 17.438 | 0 | 0 | 563 | 300 ms | 1,40 s |
| 300/s, repetição | desligado | 15.197 | 15.197 | 0 | 0 | 2.803 | 350 ms | 2,27 s |

A soma dos saldos das duas contas foi a mesma antes e depois de cada rodada: 620.000 centavos.

- **Limite de requisições (o throttle):** o contador fica na memória de cada tarefa. Com duas tarefas, o teto real é cerca de 200 por minuto por IP, e não 100. Um contador exato pediria um Redis.
- **Cliente não escolhe o próprio IP:** com `x-forwarded-for` inventado a cada pedido, a cota continuou caindo (59, 58, 57 em uma tarefa; 98, 97, 96 na outra). A API só acredita nesse cabeçalho quando ele vem da rede do ALB.
- **A 100/s sobra folga.** A maior parte da latência é a distância até Ohio: medido no ALB, o p95 da tarefa ficou entre 22 e 54 ms.
- **A 300/s o serviço chega perto do teto.** O k6 usou todos os 200 usuários virtuais e deixou de enviar parte dos pedidos. A CPU da tarefa mais ocupada foi a 91%, com o RDS em até 25%: o próximo passo seria mais tarefa, não mais banco.
- **Ressalva:** o computador do teste também estava ocupado com outros programas, então parte da latência alta pode ser dele.

![Respostas por minuto no ALB](aws/alb.png)

![CPU das tarefas e do RDS](aws/cpu.png)

## Destruição

O ambiente começou a subir às 20:39:48 UTC, a destruição começou às 21:00:39 e terminou às 21:06:35: cerca de 27 minutos. O Terraform criou 38 recursos e destruiu os mesmos 38. Depois saíram também o ECR e o papel de deploy.

Conferência em cada serviço, e não pela API de tags, que ainda pode listar o que já foi apagado ([script](../infra/conferir-vazio.sh)):

```
EC2 instancias                     nada
EC2 interfaces de rede             nada
EC2 IPs elasticos                  nada
EC2 NAT                            nada
EC2 volumes                        nada
ECR repositorios                   nada
ECS clusters                       nada
ECS definicoes ativas              nada
ELB balanceadores                  nada
ELB grupos de destino              nada
IAM papeis                         nada
Logs                               nada
RDS backups automaticos            nada
RDS grupos de sub-rede             nada
RDS instancias                     nada
RDS snapshots                      nada
SSM parametros                     nada
VPC fora a padrao                  nada
```

## Repetir

Precisa do Terraform 1.11 ou mais novo, do AWS CLI autenticado, de um bucket S3 para o estado e do provedor OIDC do GitHub já criado na conta. O papel de deploy aceita só este repositório na `main`; em um fork, troque o `sub` em `infra/bootstrap/deploy.tf`.

```bash
# 1. ECR e papel de deploy
terraform -chdir=infra/bootstrap init -backend-config="bucket=<bucket>"
bash infra/trava-custo.sh terraform -chdir=infra/bootstrap apply
terraform -chdir=infra/bootstrap output -raw papel_deploy_arn | gh secret set AWS_DEPLOY_ROLE_ARN
# 2. VPC, ALB, ECS e RDS: a partir daqui gasta por hora
terraform -chdir=infra/ambiente init -backend-config="bucket=<bucket>"
bash infra/trava-custo.sh terraform -chdir=infra/ambiente apply
gh workflow run deploy.yml
# 3. Desligar tudo e conferir
terraform -chdir=infra/ambiente destroy
terraform -chdir=infra/bootstrap destroy
bash infra/conferir-vazio.sh
```

`trava-custo.sh` só deixa aplicar se a conta estiver no plano gratuito da AWS. As versões da tarefa registradas pelo deploy ficam fora do Terraform: não custam nada, mas `conferir-vazio.sh` as acusa até serem removidas com `aws ecs deregister-task-definition`.

## O que ficou de fora

- **HTTPS no ALB:** exige um domínio próprio. Senhas e tokens passaram em texto puro da internet até o ALB, aceitável só porque os dados são fictícios.
- **Alta disponibilidade do banco:** uma instância em uma zona, sem backup. As tarefas estão em duas zonas, o banco não.
- **Escala automática, WAF e alarmes.**
