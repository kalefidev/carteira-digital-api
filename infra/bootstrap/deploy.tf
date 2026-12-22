# O que precisa existir antes do ambiente: onde a imagem fica e quem pode publicá-la.
data "aws_caller_identity" "atual" {}

# Provedor compartilhado da conta; pertence a outro projeto.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

locals {
  nome   = "carteira-digital-api"
  conta  = data.aws_caller_identity.atual.account_id
  regiao = "us-east-2"
  ecs    = "arn:aws:ecs:${local.regiao}:${local.conta}"
}

resource "aws_ecr_repository" "api" {
  name                 = local.nome
  image_tag_mutability = "IMMUTABLE" # a tag é o commit
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

data "aws_iam_policy_document" "confianca" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Com os IDs numéricos do dono e do repositório: recriar um repo com o mesmo nome não herda o acesso.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:kalefidev@99693392/${local.nome}@1507044738:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name               = "${local.nome}-deploy"
  description        = "Deploy pelo GitHub Actions, somente na main"
  assume_role_policy = data.aws_iam_policy_document.confianca.json
}

# Publica imagem e troca a versão do serviço. Não cria rede, banco, balanceador nem papel.
data "aws_iam_policy_document" "deploy" {
  # Ações que a AWS só aceita com recurso "*". Todas de leitura, fora o login no ECR.
  statement {
    sid = "SemRecurso"
    actions = [
      "freetier:GetAccountPlanState",
      "ecr:GetAuthorizationToken",
      "ecs:DescribeTaskDefinition",
      "elasticloadbalancing:DescribeLoadBalancers",
    ]
    resources = ["*"]
  }
  statement {
    sid = "Imagem"
    actions = [
      "ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:DescribeImages",
      "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage",
    ]
    resources = [aws_ecr_repository.api.arn]
  }
  statement {
    sid       = "Versoes"
    actions   = ["ecs:RegisterTaskDefinition", "ecs:TagResource"]
    resources = ["${local.ecs}:task-definition/${local.nome}*:*"]
  }
  statement {
    sid       = "Migration"
    actions   = ["ecs:RunTask"]
    resources = ["${local.ecs}:task-definition/${local.nome}-migracao:*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = ["${local.ecs}:cluster/${local.nome}"]
    }
  }
  statement {
    sid       = "AcompanharMigration"
    actions   = ["ecs:DescribeTasks"]
    resources = ["${local.ecs}:task/${local.nome}/*"]
  }
  statement {
    sid       = "Servico"
    actions   = ["ecs:DescribeServices", "ecs:UpdateService"]
    resources = ["${local.ecs}:service/${local.nome}/${local.nome}"]
  }
  statement {
    sid       = "LogDaMigration"
    actions   = ["logs:GetLogEvents"]
    resources = ["arn:aws:logs:${local.regiao}:${local.conta}:log-group:/ecs/${local.nome}:log-stream:migracao/*"]
  }
  statement {
    sid       = "EntregarPapeisSoAoEcs"
    actions   = ["iam:PassRole"]
    resources = [for papel in ["execucao", "migracao"] : "arn:aws:iam::${local.conta}:role/${local.nome}-${papel}"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

output "papel_deploy_arn" {
  value = aws_iam_role.deploy.arn
}
