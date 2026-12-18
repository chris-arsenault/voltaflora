terraform {
  required_version = ">= 1.12"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {
    region       = "us-east-1"
    key          = "projects/voltaflora.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = {
      Project   = "voltaflora"
      ManagedBy = "Terraform"
    }
  }
}

module "frontend" {
  source         = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/website"
  prefix         = "voltaflora"
  hostname       = "voltaflora.ahara.io"
  site_directory = "${path.module}/../../frontend/dist"
  # Public recordings need no dedicated KMS key. Fail missing worklets and samples with HTTP errors.
  encrypt      = false
  spa_fallback = false
}

output "url" {
  value = module.frontend.url
}
