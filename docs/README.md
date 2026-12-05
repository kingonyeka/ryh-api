# Documentation

Diagrams are written in [Mermaid](https://mermaid.js.org) so they live next to the code, render on GitHub, and change in the same pull request as the behaviour they describe. Install the _Markdown Preview Mermaid_ extension to see them in VS Code.

| Folder                                    | What is in it                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [architecture/](architecture/overview.md) | System context, services, deployment, communication, events, idempotency, permissions, security |
| [services/](services/README.md)           | Every microservice: endpoints, events, configuration (generated)                                |
| [flows/](flows/README.md)                 | Every user journey: sequence diagram, steps, failure paths, test suite (generated)              |
| [api/](api/conventions.md)                | API conventions: versioning, errors, pagination, idempotency, headers                           |
| [adr/](adr/README.md)                     | Architecture decision records                                                                   |
| [devops/](devops/ci-cd.md)                | CI/CD pipeline and environments                                                                 |
| [runbooks/](runbooks/README.md)           | Local development, deploy and rollback, incidents                                               |

Generated files carry a header saying where they come from. Edit the source (`tools/generators/…`), not the output.
