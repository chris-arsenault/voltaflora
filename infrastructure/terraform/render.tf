# Keep renders out of the public site. This bucket is deliberately unversioned
# so expiration removes the audio itself.
resource "aws_s3_bucket" "renders" {
  bucket_prefix = "${local.prefix}-renders-"
}

resource "aws_s3_bucket_public_access_block" "renders" {
  bucket                  = aws_s3_bucket.renders.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "renders" {
  bucket = aws_s3_bucket.renders.id
  rule {
    id     = "delete-rendered-mp3s"
    status = "Enabled"
    filter { prefix = "mp3/" }
    expiration { days = 1 }
  }
  rule {
    id     = "delete-render-jobs"
    status = "Enabled"
    filter { prefix = "jobs/" }
    expiration { days = 1 }
  }
}

# Studio's offline renderer, for previews in the API and downloads below. The layer
# includes Node and sample banks, so publish the zip through S3.
data "archive_file" "renderer" {
  type        = "zip"
  source_dir  = "${path.module}/../../frontend/dist-render"
  output_path = "${path.module}/.terraform/renderer.zip"

  lifecycle {
    precondition {
      condition     = fileexists("${path.module}/../../frontend/dist-render/node")
      error_message = "Build the renderer on Linux x86_64 for the API Lambda."
    }
  }
}

resource "aws_s3_object" "renderer" {
  bucket      = aws_s3_bucket.renders.id
  key         = "build/renderer.zip"
  source      = data.archive_file.renderer.output_path
  source_hash = data.archive_file.renderer.output_base64sha256
}

resource "aws_lambda_layer_version" "renderer" {
  layer_name               = "${local.prefix}-renderer"
  compatible_architectures = ["x86_64"]
  compatible_runtimes      = ["provided.al2023"]
  s3_bucket                = aws_s3_object.renderer.bucket
  s3_key                   = aws_s3_object.renderer.key
  source_code_hash         = data.archive_file.renderer.output_base64sha256
  lifecycle {
    create_before_destroy = true
  }
}

# Downloads take about as long as the song, which is too long for a request.
# The API stores a job in the bucket, and S3 starts this function with it.
module "render" {
  source = "git::https://github.com/chris-arsenault/ahara-tf-patterns.git//modules/lambda"

  name        = "${local.prefix}-render"
  binary      = "${path.module}/../../backend/target/lambda/voltaflora-render/bootstrap"
  role_arn    = module.api.role_arn
  vpc         = module.ctx.vpc
  layers      = [aws_lambda_layer_version.renderer.arn]
  timeout     = 900
  memory_size = 2048
  environment = {
    RENDER_BUCKET = aws_s3_bucket.renders.id
    RUST_LOG      = "voltaflora=info"
  }
}

resource "aws_lambda_permission" "render_jobs" {
  statement_id  = "AllowRenderJobs"
  action        = "lambda:InvokeFunction"
  function_name = module.render.function_name
  principal     = "s3.amazonaws.com"
  source_arn    = aws_s3_bucket.renders.arn
}

resource "aws_s3_bucket_notification" "render_jobs" {
  bucket = aws_s3_bucket.renders.id
  lambda_function {
    lambda_function_arn = module.render.function_arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "jobs/"
  }
  depends_on = [aws_lambda_permission.render_jobs]
}
