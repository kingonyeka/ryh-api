terraform {
  required_version = ">= 1.9"
  # Remote state with locking (DigitalOcean Spaces is S3-compatible).
  backend "s3" {
    bucket                      = "ryh-terraform-state"
    key                         = "production/terraform.tfstate"
    region                      = "us-east-1"
    endpoints                   = { s3 = "https://nyc3.digitaloceanspaces.com" }
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    use_path_style              = true
    use_lockfile                = true
  }
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.45"
    }
  }
}

provider "digitalocean" {} # token from DIGITALOCEAN_TOKEN (GitHub OIDC → secret)

module "platform" {
  source              = "../../modules/platform"
  environment         = "production"
  ha_control_plane    = true
  node_min            = 3
  node_max            = 8
  postgres_node_count = 2 # primary + standby, automatic failover
}
