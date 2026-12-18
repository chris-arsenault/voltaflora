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

module "ctx" {
  source = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/platform-context"
}

module "frontend" {
  source         = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/website"
  prefix         = "voltaflora"
  hostname       = "voltaflora.ahara.io"
  site_directory = "${path.module}/../../frontend/dist"
  encrypt        = false
  spa_fallback   = false
  vpc            = module.ctx.vpc
  og_artifact    = module.ctx.og_server

  # Serve plain-text guides, samples, credits and Olos masks directly from the static origin.
  static_asset_path_patterns = ["*.txt", "/audio/*", "/masks/*"]

  og_config = {
    site_name = "Voltaflora"
    defaults = {
      title       = "Modular Synthesizer & Sequencer"
      description = "Build a synth from scratch, patch effects and sequence melodies and drums in your browser with Voltaflora."
      image       = "/voltaflora-share.png"
    }
  }
}

output "url" {
  value = module.frontend.url
}
