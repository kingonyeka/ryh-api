terraform {
  required_version = ">= 1.9"
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.45"
    }
  }
}

locals {
  name = "ryh-${var.environment}"
  tags = ["ryh", var.environment, "managed-by-terraform"]
}

# ---------------------------------------------------------------- network
resource "digitalocean_vpc" "this" {
  name     = local.name
  region   = var.region
  ip_range = var.environment == "production" ? "10.10.0.0/16" : (var.environment == "staging" ? "10.20.0.0/16" : "10.30.0.0/16")
}

# ---------------------------------------------------------------- kubernetes
data "digitalocean_kubernetes_versions" "this" {
  version_prefix = var.kubernetes_version_prefix
}

resource "digitalocean_kubernetes_cluster" "this" {
  name          = local.name
  region        = var.region
  version       = data.digitalocean_kubernetes_versions.this.latest_version
  vpc_uuid      = digitalocean_vpc.this.id
  ha            = var.ha_control_plane
  auto_upgrade  = true
  surge_upgrade = true
  tags          = local.tags

  maintenance_policy {
    day        = "sunday"
    start_time = "04:00"
  }

  node_pool {
    name       = "default"
    size       = var.node_size
    auto_scale = true
    min_nodes  = var.node_min
    max_nodes  = var.node_max
    tags       = local.tags
  }
}

# ---------------------------------------------------------------- container registry
# One registry per account; created only by the production stack.
resource "digitalocean_container_registry" "this" {
  count                  = var.environment == "production" ? 1 : 0
  name                   = "ryh"
  subscription_tier_slug = "professional"
  region                 = var.region
}

# ---------------------------------------------------------------- postgres (database per service)
resource "digitalocean_database_cluster" "postgres" {
  name                 = "${local.name}-pg"
  engine               = "pg"
  version              = "16"
  size                 = var.postgres_size
  region               = var.region
  node_count           = var.postgres_node_count
  private_network_uuid = digitalocean_vpc.this.id
  tags                 = local.tags

  maintenance_window {
    day  = "sunday"
    hour = "03:00:00"
  }
}

resource "digitalocean_database_db" "service" {
  for_each   = toset(var.services)
  cluster_id = digitalocean_database_cluster.postgres.id
  name       = each.key
}

resource "digitalocean_database_user" "service" {
  for_each   = toset(var.services)
  cluster_id = digitalocean_database_cluster.postgres.id
  name       = each.key
}

# Only the Kubernetes cluster may reach the database.
resource "digitalocean_database_firewall" "postgres" {
  cluster_id = digitalocean_database_cluster.postgres.id
  rule {
    type  = "k8s"
    value = digitalocean_kubernetes_cluster.this.id
  }
}

# ---------------------------------------------------------------- cache (Valkey, Redis-compatible)
resource "digitalocean_database_cluster" "cache" {
  name                 = "${local.name}-cache"
  engine               = "valkey"
  version              = "8"
  size                 = "db-s-1vcpu-2gb"
  region               = var.region
  node_count           = 1
  private_network_uuid = digitalocean_vpc.this.id
  tags                 = local.tags
}

resource "digitalocean_database_firewall" "cache" {
  cluster_id = digitalocean_database_cluster.cache.id
  rule {
    type  = "k8s"
    value = digitalocean_kubernetes_cluster.this.id
  }
}

# ---------------------------------------------------------------- object storage
resource "digitalocean_spaces_bucket" "files" {
  name   = "${local.name}-files"
  region = var.region
  acl    = "private"

  versioning {
    enabled = true
  }

  lifecycle_rule {
    enabled                                = true
    abort_incomplete_multipart_upload_days = 1
    noncurrent_version_expiration {
      days = 90
    }
  }
}
