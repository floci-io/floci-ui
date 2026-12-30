# Configuration

The variables the API reads, and how to run the console behind an emulator or a reverse proxy. The [MCP server](mcp.md) reads the same variables.

Set in `packages/api/.env` (defaults shown).

| Variable | Default |
|---|---|
| `FLOCI_CLOUD` | unset: a standalone console that serves every cloud and opens on AWS. An emulator that starts the console sets its own cloud (`aws`, `az`, `gcp` or `oci`), and the console then serves that cloud alone |
| `FLOCI_ENDPOINT` | `http://localhost:4566`. The endpoint of the emulator named by `FLOCI_CLOUD`, or the AWS endpoint when `FLOCI_CLOUD` is unset. A cloud's own variable below wins over it |
| `AWS_ENDPOINT_URL` | unset; the AWS endpoint when `FLOCI_ENDPOINT` does not name it |
| `FLOCI_AZURE_ENDPOINT` | `http://localhost:4577` |
| `FLOCI_GCP_ENDPOINT` | `http://localhost:4588` |
| `FLOCI_OCI_ENDPOINT` | `http://localhost:4599` |
| `FLOCI_EMULATOR_HOST` | `localhost`. The host the four default endpoints above name; any endpoint variable wins over it |
| `FLOCI_AZURE_ACCOUNT_NAME` / `_SUBSCRIPTION_ID` / `_RESOURCE_GROUP` | `devstoreaccount1` / `00000000-0000-0000-0000-000000000000` / `floci-local` |
| `FLOCI_AZURE_LOCATION` | `eastus`: the location new Azure resources default to |
| `FLOCI_AZURE_ACCOUNT_KEY` | the well-known `devstoreaccount1` development key. The key of `FLOCI_AZURE_ACCOUNT_NAME` that the API signs its Blob, Queue and Table requests with (Shared Key), so the storage views keep working when floci-az refuses anonymous storage requests (`parity-overrides.strict-storage-access`) or checks the key (`strict-storage-keys`). Set it when floci-az has a configured or regenerated key for the account. It stays on the API server and never reaches the browser |
| `FLOCI_INFO_URL` | unset. The emulator's `/_floci/info` manifest; the console takes the defaults it declares (Azure storage account, subscription, location) for any variable left unset |
| `FLOCI_GCP_PROJECT` / `_LOCATION` | `floci-local` / `us-central1` |
| `FLOCI_GCP_BILLING_ACCOUNT` | `000000-000000-000000`: the billing account whose budgets the console lists and creates |
| `FLOCI_OCI_REGION` | `us-ashburn-1` |
| `FLOCI_OCI_TENANCY_ID` | Floci-OCI's built-in tenancy |
| `FLOCI_OCI_NAMESPACE` | unset, discovered from the runtime |
| `FLOCI_DEFAULT_ACCOUNT_ID` | `000000000000` |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `us-east-1`, `test`, `test` |
| `PORT` | `4501` |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:4500,http://127.0.0.1:4500` |

`CORS_ALLOWED_ORIGINS` is a comma separated allow-list. It gates Secrets Manager, the KMS encrypt, decrypt, sign, verify, rotate, and cancel-deletion routes, the export route, and the KMS and payment cryptography key routes: the list of the account's keys, the row of a key, and the writes on them (the create, the delete, the tags, the policy, the replication, and the usage). The bodyless key mutation routes also reject untrusted browser origins on the request itself. The console reaches the API same-origin and does not need an allow-list entry.

## Started by an emulator

An emulator can start the console as its sidecar (floci-az does, at `/_floci/ui`) under the Floci
Console Contract v2: it sets `FLOCI_CLOUD`, `FLOCI_ENDPOINT` and `FLOCI_INFO_URL` plus its cloud's own
variables, and polls `GET /api/health` until the console reports `{"status": "ok"}`. Scoped to a cloud,
`ok` means that emulator answered, even when its own health reports a service problem; a standalone
console always reports `ok`. The image declares the contract with `io.floci.console.*` labels.

## Remote hosts and reverse proxies

For a standalone console behind a reverse proxy, give the console its own origin
and send all paths to the UI/API service (`4500` for the single image). This includes
`/assets/*`, `/api/*`, and frontend routes such as `/console/aws` and `/settings`.
Sending frontend routes to Floci core (`4566`) can return S3 `NoSuchBucket` XML on
a page refresh instead of the console's HTML.

The standalone console uses root-relative assets, API URLs and frontend routes.
Proxying only `/_floci/ui*` while another service owns `/` does not add base-path
support; use a separate console hostname instead of a partial path mapping.

A proxy that ends the TLS forwards the request over plain HTTP, so the console
sees a different scheme than the browser used. Forward `X-Forwarded-Proto` and
keep the `Host` header, and the console knows the origin the browser had. A
proxy that does neither is treated as a separate origin, so the console's own
address has to be on `CORS_ALLOWED_ORIGINS` for its own writes to be allowed.

Set `FLOCI_ENDPOINT` on the service running the API, using an address reachable
from that service. For example, on a shared Compose network it is
`http://floci:4566`. In a container, `http://localhost:4566` refers to that container,
not the host or the Floci service. `FLOCI_CORE_URL` and `FLOCI_AWS_ENDPOINT` are not
configuration variables used by this API.

The browser requests `/api/clouds/aws/status`; the API probes the runtime's
`/_floci/health`. A `localhost:4566` address in a runtime error describes the API's
configured endpoint. Check `/api/clouds/aws/status` through the console origin
and refresh a frontend route when troubleshooting the proxy.
