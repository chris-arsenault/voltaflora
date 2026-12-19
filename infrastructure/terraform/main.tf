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

# ── Database credentials (populated by ahara-db-migrate) ────────────────────

data "aws_ssm_parameter" "db_username" {
  name = "/ahara/db/voltaflora/username"
}

data "aws_ssm_parameter" "db_password" {
  name = "/ahara/db/voltaflora/password"
}

data "aws_ssm_parameter" "db_database" {
  name = "/ahara/db/voltaflora/database"
}

data "aws_ssm_parameter" "db_reader_username" {
  name = "/ahara/db/voltaflora/reader/username"
}

data "aws_ssm_parameter" "db_reader_password" {
  name = "/ahara/db/voltaflora/reader/password"
}

locals {
  prefix          = "voltaflora"
  synth_hostname  = "voltaflora.ahara.io"
  market_hostname = "market.voltaflora.ahara.io"
  api_hostname    = "api.voltaflora.ahara.io"

  api_db_env = {
    DB_HOST     = module.ctx.rds.address
    DB_PORT     = module.ctx.rds.port
    DB_NAME     = nonsensitive(data.aws_ssm_parameter.db_database.value)
    DB_USERNAME = nonsensitive(data.aws_ssm_parameter.db_username.value)
    DB_PASSWORD = nonsensitive(data.aws_ssm_parameter.db_password.value)
  }

  og_db_env = {
    DB_HOST     = module.ctx.rds.address
    DB_PORT     = module.ctx.rds.port
    DB_NAME     = nonsensitive(data.aws_ssm_parameter.db_database.value)
    DB_USERNAME = nonsensitive(data.aws_ssm_parameter.db_reader_username.value)
    DB_PASSWORD = nonsensitive(data.aws_ssm_parameter.db_reader_password.value)
  }

  runtime_config = {
    apiBaseUrl      = "https://${local.api_hostname}"
    synthBaseUrl    = "https://${local.synth_hostname}"
    marketBaseUrl   = "https://${local.market_hostname}"
    authIssuer      = module.ctx.cognito.issuer
    authDomain      = module.ctx.cognito.domain
    cognitoClientId = module.cognito_app.client_id
  }
}

# ── Shared Cognito public PKCE client (synth + marketplace) ─────────────────

module "cognito_app" {
  source  = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/cognito-app"
  name    = "${local.prefix}-app"
  cognito = module.ctx.cognito

  public_oauth_client = true
  callback_urls = [
    "https://${local.synth_hostname}/",
    "https://${local.market_hostname}/",
  ]
  logout_urls = [
    "https://${local.synth_hostname}/",
    "https://${local.market_hostname}/",
  ]
}

resource "aws_ssm_parameter" "cognito_client" {
  name  = "/ahara/auth-trigger/clients/${local.prefix}"
  type  = "String"
  value = module.cognito_app.client_id
}

# ── Catalog API (ALB + Rust Lambda) ─────────────────────────────────────────

module "api" {
  source   = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/alb-api"
  prefix   = local.prefix
  hostname = local.api_hostname

  vpc     = module.ctx.vpc
  alb     = module.ctx.alb
  cognito = module.ctx.cognito

  environment = merge(local.api_db_env, {
    ALLOWED_ORIGINS = "https://${local.synth_hostname},https://${local.market_hostname}"
    RUST_LOG        = "voltaflora=info"
  })

  lambdas = {
    voltaflora-api = {
      binary = "${path.module}/../../backend/target/lambda/voltaflora-api/bootstrap"
      routes = [
        {
          priority      = 490
          paths         = ["/health"]
          methods       = ["GET", "HEAD"]
          authenticated = false
        },
        {
          priority      = 491
          paths         = ["/api/public/*"]
          methods       = ["GET", "HEAD"]
          authenticated = false
        },
        {
          priority      = 492
          paths         = ["/api/*"]
          authenticated = true
          jwt_claims = [
            { name = "client_id", values = [module.cognito_app.client_id] },
            { name = "ahara_apps", format = "string-array", values = ["voltaflora"] },
            { name = "token_use", values = ["access"] },
          ]
        },
      ]
    }
  }
}

# ── Main Synthesizer & Sequencer Workspace ──────────────────────────────────

module "frontend" {
  source         = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/website"
  prefix         = local.prefix
  hostname       = local.synth_hostname
  site_directory = "${path.module}/../../frontend/dist"
  encrypt        = false
  spa_fallback   = false
  vpc            = module.ctx.vpc
  og_artifact    = module.ctx.og_server

  runtime_config = local.runtime_config

  # Serve Markdown guides, samples, credits and Olos masks directly from the static origin.
  static_asset_path_patterns = ["*.md", "/audio/*", "/masks/*"]

  og_config = {
    site_name = "Voltaflora"
    defaults = {
      title       = "Modular Synthesizer & Sequencer"
      description = "Build a synth from scratch, patch effects and sequence melodies and drums in your browser with Voltaflora."
      image       = "/voltaflora-share.png"
    }
  }
}

# ── Standalone Marketplace Site ─────────────────────────────────────────────

module "marketplace" {
  source         = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/website"
  prefix         = "${local.prefix}-market"
  hostname       = local.market_hostname
  site_directory = "${path.module}/../../frontend/dist-market"
  vpc            = module.ctx.vpc
  og_artifact    = module.ctx.og_server

  runtime_config = local.runtime_config

  static_asset_path_patterns = ["/audio/*"]

  og_config = {
    site_name = "Voltaflora Marketplace"
    defaults = {
      title       = "Projects, Patches, Effects & Kits"
      description = "Browse, live-audition, and share modular synthesizer projects, patches, effect racks, drum kits, and sequences for Voltaflora."
      image       = "/voltaflora-share.png"
    }
    routes = [
      {
        pattern     = "/items/:slug"
        query       = "SELECT title, kind_label, og_description FROM public_catalog_og WHERE slug = $1"
        title       = "{{title}} — {{kind_label}}"
        description = "{{og_description}}"
        og_type     = "article"
      },
    ]
    environment = local.og_db_env
  }
}

output "url" {
  value = module.frontend.url
}

output "marketplace_url" {
  value = module.marketplace.url
}

output "api_url" {
  value = "https://${local.api_hostname}"
}
