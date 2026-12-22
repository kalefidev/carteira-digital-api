data "aws_availability_zones" "zonas" {
  state = "available"
}

locals {
  nome  = "carteira-digital-api"
  zonas = slice(data.aws_availability_zones.zonas.names, 0, 2)
  porta = 3000
  cidr  = "10.20.0.0/16"
  # O ALB fica nestas faixas; a API só acredita em x-forwarded-for vindo delas.
  publicas = [for i in range(2) : cidrsubnet(local.cidr, 8, i)]
  privadas = [for i in range(2) : cidrsubnet(local.cidr, 8, i + 10)]
}

resource "aws_vpc" "principal" {
  cidr_block           = local.cidr
  enable_dns_hostnames = true
  tags                 = { Name = local.nome }
}

# Sem regras: o que nascer sem grupo próprio não fala com ninguém.
resource "aws_default_security_group" "vazio" {
  vpc_id = aws_vpc.principal.id
}

resource "aws_internet_gateway" "saida" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = local.nome }
}

# ALB e tarefas. A tarefa tem IP público só para sair (ECR, SSM, logs) sem pagar NAT;
# quem impede a entrada é o grupo de segurança.
resource "aws_subnet" "publica" {
  count             = 2
  vpc_id            = aws_vpc.principal.id
  availability_zone = local.zonas[count.index]
  cidr_block        = local.publicas[count.index]
  tags              = { Name = "${local.nome}-publica-${count.index}" }
}

resource "aws_route_table" "publica" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = "${local.nome}-publica" }

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.saida.id
  }
}

resource "aws_route_table_association" "publica" {
  count          = 2
  subnet_id      = aws_subnet.publica[count.index].id
  route_table_id = aws_route_table.publica.id
}

# Banco: nenhuma rota além da própria VPC.
resource "aws_subnet" "privada" {
  count             = 2
  vpc_id            = aws_vpc.principal.id
  availability_zone = local.zonas[count.index]
  cidr_block        = local.privadas[count.index]
  tags              = { Name = "${local.nome}-privada-${count.index}" }
}

resource "aws_route_table" "privada" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = "${local.nome}-privada" }
}

resource "aws_route_table_association" "privada" {
  count          = 2
  subnet_id      = aws_subnet.privada[count.index].id
  route_table_id = aws_route_table.privada.id
}

# internet -> ALB -> tarefa -> banco. Cada grupo só aceita o anterior.
resource "aws_security_group" "alb" {
  name        = "${local.nome}-alb"
  description = "Balanceador"
  vpc_id      = aws_vpc.principal.id
}

resource "aws_security_group" "tarefa" {
  name        = "${local.nome}-tarefa"
  description = "Tarefas do ECS"
  vpc_id      = aws_vpc.principal.id
}

resource "aws_security_group" "banco" {
  name        = "${local.nome}-banco"
  description = "RDS"
  vpc_id      = aws_vpc.principal.id
}

resource "aws_vpc_security_group_ingress_rule" "internet_alb" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

resource "aws_vpc_security_group_egress_rule" "alb_tarefa" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.tarefa.id
  ip_protocol                  = "tcp"
  from_port                    = local.porta
  to_port                      = local.porta
}

resource "aws_vpc_security_group_ingress_rule" "alb_tarefa" {
  security_group_id            = aws_security_group.tarefa.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = local.porta
  to_port                      = local.porta
}

resource "aws_vpc_security_group_egress_rule" "tarefa_aws" {
  security_group_id = aws_security_group.tarefa.id
  description       = "ECR, SSM e CloudWatch Logs"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "tarefa_banco" {
  security_group_id            = aws_security_group.tarefa.id
  referenced_security_group_id = aws_security_group.banco.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "tarefa_banco" {
  security_group_id            = aws_security_group.banco.id
  referenced_security_group_id = aws_security_group.tarefa.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
