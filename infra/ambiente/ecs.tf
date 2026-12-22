data "aws_ecr_repository" "api" {
  name = local.nome
}

data "aws_region" "atual" {}

resource "aws_cloudwatch_log_group" "ecs" {
  name              = "/ecs/${local.nome}"
  retention_in_days = 1
}

resource "aws_ecs_cluster" "principal" {
  name = local.nome

  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

# Papéis de execução: o ECS os usa para baixar a imagem, gravar log e ler segredo.
# A aplicação não chama a AWS, então as tarefas não têm papel próprio.
data "aws_iam_policy_document" "confianca_ecs" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

locals {
  segredos = {
    execucao = [aws_ssm_parameter.url_app.arn]
    migracao = [aws_ssm_parameter.url_app.arn, aws_ssm_parameter.url_dono.arn]
  }
}

resource "aws_iam_role" "execucao" {
  for_each           = local.segredos
  name               = "${local.nome}-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.confianca_ecs.json
}

data "aws_iam_policy_document" "execucao" {
  for_each = local.segredos

  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
    resources = [data.aws_ecr_repository.api.arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.ecs.arn}:*"]
  }
  statement {
    actions   = ["ssm:GetParameters"]
    resources = each.value
  }
}

resource "aws_iam_role_policy" "execucao" {
  for_each = local.segredos
  name     = "execucao"
  role     = aws_iam_role.execucao[each.key].id
  policy   = data.aws_iam_policy_document.execucao[each.key].json
}

# A imagem ":nenhuma" não existe: quem põe a versão real é o workflow de deploy.
locals {
  imagem = "${data.aws_ecr_repository.api.repository_url}:nenhuma"
  log = {
    logDriver = "awslogs"
    options = {
      awslogs-group  = aws_cloudwatch_log_group.ecs.name
      awslogs-region = data.aws_region.atual.region
    }
  }
}

resource "aws_ecs_task_definition" "api" {
  family                   = local.nome
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execucao["execucao"].arn

  container_definitions = jsonencode([{
    name                   = "api"
    image                  = local.imagem
    essential              = true
    readonlyRootFilesystem = true
    portMappings           = [{ containerPort = local.porta }]
    environment = [
      { name = "LIMITE_POR_MINUTO", value = "100" },
      { name = "PROXY_CONFIAVEL", value = join(",", local.publicas) },
    ]
    secrets = [{ name = "DATABASE_URL", valueFrom = aws_ssm_parameter.url_app.arn }]
    # O ECS não lê o HEALTHCHECK do Dockerfile.
    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO /dev/null http://127.0.0.1:${local.porta}/ || exit 1"]
      interval    = 10
      timeout     = 3
      retries     = 3
      startPeriod = 10
    }
    logConfiguration = merge(local.log, { options = merge(local.log.options, { awslogs-stream-prefix = "api" }) })
  }])
}

resource "aws_ecs_task_definition" "migracao" {
  family                   = "${local.nome}-migracao"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execucao["migracao"].arn

  container_definitions = jsonencode([{
    name                   = "migracao"
    image                  = local.imagem
    essential              = true
    readonlyRootFilesystem = true
    command                = ["sh", "-c", "node src/infra/papel.ts && node src/infra/migrar.ts && node db/seed/demo.ts"]
    secrets = [
      { name = "DATABASE_URL", valueFrom = aws_ssm_parameter.url_app.arn },
      { name = "DATABASE_URL_DONO", valueFrom = aws_ssm_parameter.url_dono.arn },
    ]
    logConfiguration = merge(local.log, { options = merge(local.log.options, { awslogs-stream-prefix = "migracao" }) })
  }])
}

resource "aws_lb" "publico" {
  name                       = local.nome
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.alb.id]
  subnets                    = aws_subnet.publica[*].id
  drop_invalid_header_fields = true
  depends_on                 = [aws_internet_gateway.saida]
}

resource "aws_lb_target_group" "api" {
  name                 = local.nome
  vpc_id               = aws_vpc.principal.id
  target_type          = "ip"
  protocol             = "HTTP"
  port                 = local.porta
  deregistration_delay = 15

  health_check {
    path                = "/"
    matcher             = "200"
    interval            = 10
    timeout             = 3
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

# Só HTTP: TLS exigiria um domínio próprio. Aceitável aqui porque os dados são fictícios e o ambiente dura horas.
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.publico.arn
  protocol          = "HTTP"
  port              = 80

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# Nasce com zero tarefas; o primeiro deploy sobe duas.
resource "aws_ecs_service" "api" {
  name                              = local.nome
  cluster                           = aws_ecs_cluster.principal.id
  task_definition                   = aws_ecs_task_definition.api.arn
  desired_count                     = 0
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 30
  propagate_tags                    = "SERVICE"
  depends_on                        = [aws_lb_listener.http, aws_iam_role_policy.execucao]

  network_configuration {
    subnets          = aws_subnet.publica[*].id
    security_groups  = [aws_security_group.tarefa.id]
    assign_public_ip = true
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = local.porta
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }
}

output "url" {
  value = "http://${aws_lb.publico.dns_name}"
}
