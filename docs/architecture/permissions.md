# Roles and permissions

Access is checked in every service by the global `AuthGuard` from [`@ryh/auth`](../../packages/auth): a valid RS256 token is required unless a route is `@Public()`, then `@AllowKinds()` and `@RequirePermissions()` are enforced. Record-level rules (a physician sees only assigned patients) are enforced in each service's application layer.

Permission names are `<resource>:<action>` and match the admin permission matrix (AD·16). The source list is `Permissions` in `packages/auth/src/principal.ts`.

| Permission                                                  | Super admin | Physician | Physician + Educator | Course editor | Content editor  | Finance | Support |
| ----------------------------------------------------------- | :---------: | :-------: | :------------------: | :-----------: | :-------------: | :-----: | :-----: |
| `patients:read` view patient list and profiles              |      ✓      | assigned  |       assigned       |       —       |        —        |    —    |    ✓    |
| `clinical:read` clinical notes and assessments              |      ✓      | assigned  |       assigned       |       —       |        —        |    —    |    —    |
| `patients:message` message patients                         |      ✓      |     ✓     |          ✓           |       —       |        —        |    —    |    ✓    |
| `consultations:read_all` see all scheduled calls            |      ✓      |     —     |          —           |       —       |        —        |    —    |    ✓    |
| `consultations:manage` add, reschedule, cancel, run calls   |      ✓      |    own    |         own          |       —       |        —        |    —    |    ✓    |
| `recordings:publish` publish recordings and recommendations |      ✓      |     ✓     |          ✓           |       —       |        —        |    —    |    —    |
| `reports:approve` approve AI report drafts                  |      ✓      |     ✓     |          ✓           |       —       |        —        |    —    |    —    |
| `transactions:read` view transactions                       |      ✓      |     —     |          —           |       —       |        —        |    ✓    |    —    |
| `refunds:issue` issue refunds                               |      ✓      |     —     |          —           |       —       |        —        |    ✓    |    —    |
| `courses:edit` courses, videos, transcripts                 |      ✓      |     —     |          ✓           |       ✓       | notes, captions |    —    |    —    |
| `assignments:review` review submissions                     |      ✓      |     —     |          ✓           |       ✓       |        —        |    —    |    —    |
| `courses:publish` publish course changes                    |      ✓      |     —     |          —           |       —       |        —        |    —    |    —    |
| `team:manage` invite members, change roles                  |      ✓      |     —     |          —           |       —       |        —        |    —    |    —    |
| `settings:manage` settings and pricing                      |      ✓      |     —     |          —           |       —       |        —        |    —    |    —    |
| `audit:read` read and export the audit log                  |      ✓      |     —     |          —           |       —       |        —        |    —    |    —    |

Notes:

- **Custom roles** are built from this matrix by a Super admin (AD·16).
- **Access requests** (GA·11–13): a member can request a permission outside their role; a Super admin approves; the grant has an owner and optional end date and is audited.
- **Break-glass**: a Super admin opening health data outside the normal path must give a reason; the security owner is alerted.
- **Patients** carry no permissions; patient routes use `@AllowKinds('patient')` and are scoped to the caller's own records.
- **Services** call `/internal/*` routes with short-lived service tokens (`kind: service`) over mutual TLS; the gateway never exposes `/internal/*`.
