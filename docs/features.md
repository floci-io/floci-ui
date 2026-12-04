# Features

What the console offers beyond the generic Cloud Explorer list, create, inspect and delete views. Every service renders from its schema; these areas add a workspace where a flat form is not enough.

| Area | What you get |
|---|---|
| Storage | Object browser with prefixes, upload, download, copy, delete; Empty bucket for S3, including object versions and delete markers |
| Databases | DynamoDB records with paged scans, key queries on the table or a secondary index, and a PartiQL editor; Cosmos DB, Azure SQL / PostgreSQL and Aurora DSQL data explorers with a query editor (DSQL signs in with an IAM token); RDS update and snapshots |
| Compute | EC2 launch, power actions, AMIs, tags, console output; EKS nodegroups and Fargate profiles; Lambda invoke with tailed logs |
| Networking | VPC wizard, subnets, security groups, gateways, route tables, Elastic IPs |
| Messaging | SQS send, receive and purge |
| Workflows and logs | Step Functions execution history; CloudWatch Logs streams, events and Logs Insights; GCP Cloud Logging entries with severity and time filters |
| Security | Secrets (reveal on demand), KMS encrypt and decrypt, IAM users, roles and policies, Payment Cryptography keys and their public certificates |
| Tags | Add, change and remove a resource's tags from its inspector, on the services whose runtime takes tag changes: KMS keys, Parameter Store parameters and Payment Cryptography keys (an alias carries no tags of its own) |
| Email | SES mailbox with HTML, text and raw MIME preview |
| Settings | Light, dark or system theme; account and AWS region switchers |

## SES mailbox

For SES raw messages, the mailbox decodes the captured MIME headers and bodies
for search and preview while preserving the original `RawData`. Explicit fields
returned by the runtime take precedence over MIME-derived values. Messages that
cannot be parsed remain available in the raw view.
