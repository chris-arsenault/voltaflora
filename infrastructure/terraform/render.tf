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
}

# Run Studio's offline renderer inside the existing API invocation. The layer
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
