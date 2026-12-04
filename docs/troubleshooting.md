# Troubleshooting

Common symptoms, and how to find out which layer is at fault.

| Symptom | Fix |
|---|---|
| `ECONNREFUSED` on `/api/*` | The API is down. Run `pnpm dev:api`, then `curl localhost:4501/api/clouds`. |
| `EADDRINUSE` on 4501 | Another API is running. Stop it first. |
| Cloud shows `Not connected` | Check the runtime on `/_floci/health`, which every cloud answers: `curl localhost:4566/_floci/health` (Azure `:4577`, GCP `:4588`, OCI `:4599`), then `curl localhost:4501/api/clouds/<cloud>/status`. Images older than floci-gcp 0.14.0 and floci-oci 0.7.0 answer only their legacy `/_floci-gcp/health` or `/_floci-oci/health`; the console falls back to it and its status carries a `hint` to upgrade. |
| One service is unavailable | `curl "localhost:4501/api/clouds/<cloud>/status?services=all"`. `errorCode` tells you why: `operation_not_implemented` (the runtime lacks it), `runtime_unavailable` (unreachable), `operation_not_supported` (no adapter). |
| AWS auth errors | Keep `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` as `test`, matching the runtime. With `FLOCI_SERVICES_S3_ENFORCE_AUTH=true` the default account signs with `AWS_ACCESS_KEY_ID`, which Floci accepts when it is `test` or registered in Floci IAM. Other accounts sign with their account id and need enforcement off. |
| An S3 bucket looks empty but will not delete (`BucketNotEmpty`) | See [Empty bucket](#empty-bucket) below. |

## Empty bucket

When an S3 bucket looks empty but will not delete (`BucketNotEmpty`), it still holds object versions or delete markers, which the object list does not show. Select it and use **Empty bucket**, then delete it. Empty bucket lists every version with `ListObjectVersions` before deleting any, deletes them by version ID with `DeleteObjects` (1,000 per request), then checks nothing is left. It holds only object keys and version IDs in memory, never object contents, and stops starting requests after 120 seconds, and a delete request that gets no answer within 25 seconds ends the run. Either reports `runtime_unavailable` even though the runtime is up; when the message says deletion had started, run Empty bucket again to continue. It is not atomic: a failure or timeout part way through can leave some versions deleted, and something writing to the bucket meanwhile makes it fail rather than report success. Uploads, deletes and copies the console still has running on that bucket refuse it with `resource_conflict` (409) before anything is deleted, and are themselves refused while it runs.
