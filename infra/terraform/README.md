# Terraform (DigitalOcean)

Infrastructure as code for staging and production. Dev runs as a namespace in the staging cluster.

```
modules/platform/          VPC, Kubernetes (DOKS), container registry, PostgreSQL with one database
                           and login per service, Valkey cache, private Spaces bucket, firewalls
environments/staging/      smaller nodes, single Postgres node
environments/production/   HA control plane, Postgres primary + standby
```

Rules:

- **Plan on every pull request, apply only from CI** (`.github/workflows/terraform.yml`). Nobody runs `apply` from a laptop.
- **State is remote and locked** (Spaces, `use_lockfile`). Never commit `*.tfstate`.
- **Databases accept connections only from the cluster** (database firewalls), over the private VPC.
- **Secrets never appear in output**: database passwords are `sensitive` and written to the secret manager by CI.

```bash
cd infra/terraform/environments/staging
terraform init && terraform plan
```

Switching cloud later (AWS, Azure, GCP) means writing a new `modules/platform` for that provider; services, images and Helm charts do not change.
