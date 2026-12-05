output "cluster_id" {
  value = digitalocean_kubernetes_cluster.this.id
}

output "cluster_endpoint" {
  value = digitalocean_kubernetes_cluster.this.endpoint
}

output "postgres_private_host" {
  value = digitalocean_database_cluster.postgres.private_host
}

output "service_database_passwords" {
  description = "Written to the secret manager by CI; never printed"
  value       = { for k, u in digitalocean_database_user.service : k => u.password }
  sensitive   = true
}

output "cache_private_uri" {
  value     = digitalocean_database_cluster.cache.private_uri
  sensitive = true
}

output "files_bucket" {
  value = digitalocean_spaces_bucket.files.name
}
