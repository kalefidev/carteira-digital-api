terraform {
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }

  # O nome do bucket entra por -backend-config, para não ficar no repositório.
  backend "s3" {
    key          = "carteira-digital-api/ambiente.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"

  default_tags {
    tags = { projeto = "carteira-digital-api" }
  }
}
