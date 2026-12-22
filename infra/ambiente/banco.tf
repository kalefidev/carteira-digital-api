# Senhas efêmeras: vão para o RDS e o SSM por argumentos só de escrita e não ficam no estado.
# Para trocar as duas, some 1 a senha_versao, aplique e faça um deploy.
locals {
  senha_versao = 1
  banco_url    = "${aws_db_instance.banco.endpoint}/carteira?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem"
}

ephemeral "random_password" "dono" {
  length  = 32
  special = false
}

ephemeral "random_password" "app" {
  length  = 32
  special = false
}

resource "aws_db_subnet_group" "banco" {
  name       = local.nome
  subnet_ids = aws_subnet.privada[*].id
}

# Demonstração de poucas horas com dados fictícios: sem backup, sem proteção e sem segunda zona.
resource "aws_db_instance" "banco" {
  identifier     = local.nome
  engine         = "postgres"
  engine_version = "18.7" # o esquema usa uuidv7(), que nasceu no 18
  instance_class = "db.t4g.micro"

  storage_type      = "gp2" # mínimo de 5 GB; no gp3 seriam 20
  allocated_storage = 5
  storage_encrypted = true

  db_name             = "carteira"
  username            = "dono"
  password_wo         = ephemeral.random_password.dono.result
  password_wo_version = local.senha_versao

  db_subnet_group_name   = aws_db_subnet_group.banco.name
  vpc_security_group_ids = [aws_security_group.banco.id]
  publicly_accessible    = false
  multi_az               = false

  engine_lifecycle_support   = "open-source-rds-extended-support-disabled"
  auto_minor_version_upgrade = false
  backup_retention_period    = 0
  delete_automated_backups   = true
  skip_final_snapshot        = true
  deletion_protection        = false
  apply_immediately          = true
}

# Um parâmetro por papel do banco: a API não consegue ler a URL do dono.
resource "aws_ssm_parameter" "url_dono" {
  name             = "/${local.nome}/database-url-dono"
  type             = "SecureString"
  value_wo         = "postgres://dono:${ephemeral.random_password.dono.result}@${local.banco_url}"
  value_wo_version = local.senha_versao
}

resource "aws_ssm_parameter" "url_app" {
  name             = "/${local.nome}/database-url"
  type             = "SecureString"
  value_wo         = "postgres://carteira_app:${ephemeral.random_password.app.result}@${local.banco_url}"
  value_wo_version = local.senha_versao
}
