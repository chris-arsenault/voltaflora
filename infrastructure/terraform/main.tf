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

# ── Shared Ahara MCP auth endpoints (published by ahara-auth) ───────────────

data "aws_ssm_parameter" "agent_issuer" {
  name = "/ahara-auth/agent-issuer"
}

data "aws_ssm_parameter" "key_issuer" {
  name = "/ahara-auth/key-issuer"
}

data "aws_ssm_parameter" "key_jwks" {
  name = "/ahara-auth/key-jwks"
}

data "aws_ssm_parameter" "web_client_id" {
  name = "/ahara-auth/web-client-id"
}

locals {
  prefix         = "voltaflora"
  synth_hostname = "voltaflora.ahara.io"
  api_hostname   = "api.voltaflora.ahara.io"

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

  web_client_id = nonsensitive(data.aws_ssm_parameter.web_client_id.value)

  runtime_config = {
    apiBaseUrl      = "https://${local.api_hostname}"
    mcpUrl          = "https://${local.api_hostname}/mcp"
    synthBaseUrl    = "https://${local.synth_hostname}"
    marketBaseUrl   = "https://${local.synth_hostname}/seedbank"
    authIssuer      = module.ctx.cognito.issuer
    authDomain      = module.ctx.cognito.domain
    cognitoClientId = local.web_client_id
  }
}

# ── Catalog API & MCP (ALB + Rust Lambda + CloudFront Edge) ────────────────

module "api" {
  source   = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/alb-api"
  prefix   = local.prefix
  hostname = local.api_hostname

  vpc     = module.ctx.vpc
  alb     = module.ctx.alb
  cognito = module.ctx.cognito

  # The edge module below owns the api.voltaflora.ahara.io Route53 record.
  dns_record = false

  # RFC 9728 protected resource metadata read by chat agents after a 401 from /mcp.
  protected_resource = {
    priority             = 494
    resource             = "https://${local.api_hostname}/mcp"
    authorization_server = nonsensitive(data.aws_ssm_parameter.agent_issuer.value)
  }

  # Ahara API keys, swapped for JWTs by the edge module.
  key_auth = {
    issuer   = nonsensitive(data.aws_ssm_parameter.key_issuer.value)
    jwks     = nonsensitive(data.aws_ssm_parameter.key_jwks.value)
    audience = "https://${local.api_hostname}"
  }

  iam_policy = [jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject"]
        Resource = ["${aws_s3_bucket.renders.arn}/mp3/*", "${aws_s3_bucket.renders.arn}/jobs/*"]
      },
      {
        # Without this, S3 answers 403 instead of 404 while a render is unfinished.
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.renders.arn
      },
    ]
  })]

  environment = merge(local.api_db_env, {
    RENDER_BUCKET   = aws_s3_bucket.renders.id
    ALLOWED_ORIGINS = "https://${local.synth_hostname},https://pathiel.ahara.io"
    API_BASE_URL    = "https://${local.api_hostname}"
    APP_BASE_URL    = "https://${local.synth_hostname}"
    RUST_LOG        = "voltaflora=info"
  })

  lambdas = {
    voltaflora-api = {
      binary      = "${path.module}/../../backend/target/lambda/voltaflora-api/bootstrap"
      layers      = [aws_lambda_layer_version.renderer.arn]
      memory_size = 2048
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
          methods       = ["GET", "HEAD", "OPTIONS"]
          authenticated = false
        },
        {
          priority      = 492
          key_priority  = 488
          paths         = ["/api/*"]
          authenticated = true
          jwt_claims = [
            { name = "client_id", values = [local.web_client_id] },
            { name = "ahara_apps", format = "string-array", values = ["voltaflora"] },
            { name = "token_use", values = ["access"] },
          ]
        },
        {
          priority      = 493
          key_priority  = 489
          paths         = ["/mcp"]
          authenticated = true
          jwt_claims = [
            { name = "aud", values = ["https://${local.api_hostname}/mcp"] },
            { name = "ahara_apps", format = "string-array", values = ["voltaflora"] },
            { name = "token_use", values = ["access"] },
          ]
        },
      ]
    }
  }
}

# CloudFront in front of the API: swaps Ahara API keys, adds WWW-Authenticate on
# ALB 401s for MCP OAuth discovery, and owns the api.voltaflora.ahara.io DNS record.
module "edge" {
  source = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/edge"

  hostname        = local.api_hostname
  certificate_arn = module.api.certificate_arn
  alb             = module.ctx.alb
}

# ── Unified Synthesizer, Sequencer & Seedbank Workspace ─────────────────────

resource "aws_cloudfront_response_headers_policy" "static_cors" {
  name    = "${local.prefix}-static-cors"
  comment = "Allow external sites to import the hosted Voltaflora engine and read static sample banks."

  cors_config {
    access_control_allow_credentials = false
    origin_override                  = true

    access_control_allow_headers {
      items = ["*"]
    }

    access_control_allow_methods {
      items = ["GET", "HEAD", "OPTIONS"]
    }

    access_control_allow_origins {
      items = ["*"]
    }
  }

  custom_headers_config {
    items {
      header   = "Cross-Origin-Resource-Policy"
      value    = "cross-origin"
      override = true
    }
  }
}

module "frontend" {
  source                     = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/website"
  prefix                     = local.prefix
  hostname                   = local.synth_hostname
  site_directory             = "${path.module}/../../frontend/dist"
  encrypt                    = false
  spa_fallback               = true
  vpc                        = module.ctx.vpc
  og_artifact                = module.ctx.og_server
  response_headers_policy_id = aws_cloudfront_response_headers_policy.static_cors.id

  runtime_config = local.runtime_config

  # Serve Markdown guides, hosted engine bundle, samples, credits and Olos masks directly from the static origin.
  static_asset_path_patterns = ["*.md", "/engine/*", "/audio/*", "/masks/*"]

  og_config = {
    site_name = "Voltaflora"
    defaults = {
      title       = "Modular Synthesizer & Sequencer"
      description = "Build a synth from scratch, patch effects and sequence melodies and drums in your browser with Voltaflora."
      image       = "/voltaflora-share.png?v=2"
    }
    routes = [
      {
        pattern     = "/seedbank/items/:slug"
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

output "seedbank_url" {
  value = "https://${local.synth_hostname}/seedbank"
}

output "api_url" {
  value = "https://${local.api_hostname}"
}

output "mcp_server_url" {
  value = "https://${local.api_hostname}/mcp"
}
