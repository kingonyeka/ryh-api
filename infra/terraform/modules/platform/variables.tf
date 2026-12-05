variable "environment" {
  description = "dev, staging or production"
  type        = string
  validation {
    condition     = contains(["dev", "staging", "production"], var.environment)
    error_message = "environment must be dev, staging or production."
  }
}

variable "region" {
  description = "DigitalOcean region, e.g. nyc3 (close to US clients) or ams3"
  type        = string
  default     = "nyc3"
}

variable "kubernetes_version_prefix" {
  description = "Minor version to track; the latest patch is picked automatically"
  type        = string
  default     = "1.31."
}

variable "node_size" {
  type    = string
  default = "s-4vcpu-8gb"
}

variable "node_min" {
  type    = number
  default = 3
}

variable "node_max" {
  type    = number
  default = 8
}

variable "ha_control_plane" {
  description = "High-availability control plane ($40/month); on in production"
  type        = bool
  default     = false
}

variable "postgres_size" {
  type    = string
  default = "db-s-2vcpu-4gb"
}

variable "postgres_node_count" {
  description = "1 = no standby; 2 = primary + standby with automatic failover"
  type        = number
  default     = 1
}

variable "services" {
  description = "One database and one login per microservice (database per service)"
  type        = list(string)
  default = [
    "identity", "client_profile", "assessment", "catalogue", "orders", "payments", "scheduling",
    "consultation", "video", "media", "learning", "health_tracking", "ai", "messaging",
    "notifications", "files", "reviews", "analytics", "audit",
  ]
}
