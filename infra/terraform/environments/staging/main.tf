terraform {
  required_version = ">= 1.9"
  backend "s3" {
    bucket                      = "ryh-terraform-state"
    key                         = "staging/terraform.tfstate"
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

provider "digitalocean" {}

# Same shape as production, smaller: dev runs as a namespace in this cluster.
module "platform" {
  source              = "../../modules/platform"
  environment         = "staging"
  node_size           = "s-2vcpu-4gb"
  node_min            = 2
  node_max            = 4
  postgres_size       = "db-s-1vcpu-2gb"
  postgres_node_count = 1
}
