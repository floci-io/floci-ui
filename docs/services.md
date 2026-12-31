# Supported services

Which services the console and the MCP server offer on each cloud.

Generated from the service catalog and adapter registry, so it never drifts. After changing either, run `cd packages/api && bun run scripts/service-matrix.ts`.

| Group | Service | AWS | Azure | GCP | OCI |
|---|---|:-:|:-:|:-:|:-:|
| Compute | Compute | ✅ | ✅ | ✅ | ✅ |
| Compute | Auto Scaling | ✅ | – | – | – |
| Compute | k8s Engine (AWS: EKS, Azure: AKS, GCP: GKE, OCI: OKE) | ✅ | ✅ | ✅ | ✅ |
| Compute | Serverless (OCI: Functions) | ✅ | ✅ | ✅ | ✅ |
| Compute | Web Apps (Azure: App Service) | – | ✅ | – | – |
| Compute | Containers (AWS: ECS, Azure: Container Apps, GCP: Cloud Run, OCI: Container Instances) | ✅ | ✅ | ✅ | ✅ |
| Compute | Container Registry (AWS: ECR) | ✅ | ✅ | – | ✅ |
| Compute | Machine Learning (AWS: SageMaker AI) | ✅ | – | – | – |
| Storage | Storage | ✅ | ✅ | ✅ | ✅ |
| Storage | Storage Tables (Azure: Table Storage) | – | ✅ | – | – |
| Storage | File Storage (AWS: EFS) | ✅ | – | – | – |
| Databases | Database | ✅ | ✅ | ✅ | ✅ |
| Databases | Distributed SQL (AWS: Aurora DSQL) | ✅ | – | – | – |
| Databases | Cache (AWS: ElastiCache, Azure: Azure Cache for Redis) | ✅ | ✅ | – | – |
| Databases | NoSQL (AWS: DynamoDB, Azure: Cosmos DB NoSQL, GCP: Firestore, OCI: NoSQL Database) | ✅ | ✅ | ✅ | ✅ |
| Databases | Search (AWS: OpenSearch, Azure: AI Search) | ✅ | ✅ | – | – |
| Databases | Analytics (AWS: Athena, GCP: BigQuery) | ✅ | – | ✅ | – |
| Databases | Data Catalog (AWS: Glue) | ✅ | – | – | – |
| Networking | Networking | 👁 | ✅ | ✅ | ✅ |
| Networking | Load Balancing (AWS: ELB) | ✅ | – | – | ✅ |
| Networking | CDN (AWS: CloudFront) | ✅ | – | – | – |
| Networking | DNS (AWS: Route 53, GCP: Cloud DNS) | ✅ | – | ✅ | ✅ |
| Networking | Service Discovery (AWS: Cloud Map) | ✅ | – | – | – |
| Integration | Messaging (AWS: SQS, Azure: Service Bus, GCP: Pub/Sub, OCI: Queue) | ✅ | ✅ | ✅ | ✅ |
| Integration | API Gateway (Azure: API Management) | ✅ | 👁 | – | – |
| Integration | Notifications (AWS: SNS) | ✅ | – | – | ✅ |
| Integration | Storage Queues (Azure: Queue Storage) | – | ✅ | – | – |
| Integration | Streams (AWS: Kinesis, Azure: Event Hubs, GCP: Managed Kafka, OCI: Streaming) | ✅ | ✅ | ✅ | ✅ |
| Integration | Data Firehose | ✅ | – | – | – |
| Integration | Managed Kafka (AWS: MSK) | ✅ | – | – | – |
| Integration | Events (AWS: EventBridge, Azure: Event Grid, GCP: Eventarc) | ✅ | ✅ | ✅ | ✅ |
| Integration | Event Buses (AWS: EventBridge V2) | ✅ | – | – | – |
| Integration | Message Brokers (AWS: Amazon MQ) | ✅ | – | – | – |
| Integration | Pipes (AWS: EventBridge Pipes) | ✅ | – | – | – |
| Integration | Email (AWS: SES Mailbox, Azure: Communication Email) | 👁 | 👁 | – | – |
| Integration | Scheduler (AWS: EventBridge Scheduler, GCP: Cloud Scheduler) | ✅ | – | ✅ | – |
| Integration | Task Queues (GCP: Cloud Tasks) | – | – | ✅ | – |
| Integration | Workflows (AWS: Step Functions) | ✅ | – | – | – |
| Provisioning | Resource Groups | ✅ | ✅ | – | – |
| Provisioning | Infrastructure as Code (AWS: CloudFormation, Azure: ARM Deployments) | ✅ | 👁 | – | – |
| Provisioning | Configuration (AWS: AppConfig, Azure: App Configuration) | ✅ | ✅ | – | – |
| Provisioning | CI/CD (AWS: CodeBuild) | ✅ | – | – | – |
| Provisioning | Organizations (Azure: Management Groups, GCP: Projects) | ✅ | ✅ | ✅ | 👁 |
| Provisioning | Governance Rules (Azure: Policy) | – | ✅ | – | 👁 |
| Provisioning | Budgets (GCP: Billing Budgets) | – | – | ✅ | – |
| Provisioning | Service Usage (GCP: Enabled APIs) | – | – | 👁 | – |
| Provisioning | Backup | ✅ | – | – | – |
| Security | Identity | ✅ | ✅ | ✅ | ✅ |
| Security | User Sign-in (AWS: Cognito, GCP: Identity Platform) | ✅ | – | ✅ | – |
| Security | Role Assignments | – | ✅ | – | – |
| Security | Secrets (AWS: Secrets Manager, Azure: Key Vault, GCP: Secret Manager, OCI: Vault Secrets) | ✅ | ✅ | ✅ | ✅ |
| Security | Key Management (AWS: KMS, Azure: Key Vault Keys, GCP: Cloud KMS, OCI: Vault) | ✅ | ✅ | 👁 | ✅ |
| Security | Certificates (AWS: ACM, Azure: Key Vault Certificates) | ✅ | ✅ | – | – |
| Security | Payment Cryptography | ✅ | – | – | – |
| Security | Parameters (AWS: Parameter Store) | ✅ | – | – | – |
| Observability | Logs (AWS: CloudWatch Logs, GCP: Cloud Logging) | ✅ | – | ✅ | – |
| Observability | Monitoring (AWS: CloudWatch, Azure: Azure Monitor, GCP: Cloud Monitoring) | ✅ | ✅ | ✅ | ✅ |
| Observability | Tracing (AWS: X-Ray) | 👁 | – | – | – |
| Observability | Operations (OCI: Work Requests) | – | – | – | 👁 |

✅ list, inspect, create, delete · 👁 read-only or partial · ⏳ adapter registered, runtime gap · – not available

AWS X-Ray lists the traces of the last hour, filtered by a search box, and inspects one trace's segments and services; it is read-only here, because traces are written by an instrumented app, an SDK or the X-Ray daemon. The window is fixed and there is no expression filter, because the shared view renders neither. Verified with SDK-mocked adapter tests and against a local Floci running with traces the CLI and the daemon wrote. It needs a Floci build that includes the X-Ray API from floci-io/floci#7733: against `floci/floci:latest-compat`, which does not serve it yet, the service is listed as coming soon with that reason, and a direct list call answers `501 operation_not_implemented` instead of a not found error.

AWS EventBridge Scheduler list, inspect, create, and delete are verified with SDK-mocked adapter tests. Live Floci runtime integration has not been exercised.

AWS EventBridge V2 event buses and SQS subscribers: list, inspect, create, and delete are verified with SDK-mocked adapter tests. Live Floci runtime integration has not been exercised.

AWS Resource Groups lists the groups of the account and Region, creates a tag-query group from a name, a tag key and optional values, and deletes a group. The query covers every supported resource type, the only kind Floci answers, and a key without values matches any value of it. Create refuses a name of only one or two periods, which the resource URL cannot carry. Inspect shows the group's query and the ARNs of the resources it holds; a group made from a service configuration, such as an EC2 capacity reservation pool, inspects with no query. It wires `ListGroups`, `GetGroup`, `GetGroupQuery`, `CreateGroup`, `DeleteGroup` and `ListGroupResources`. Group tags, query and description updates, and creating capacity pools or changing their members are not offered. Verified with SDK-mocked adapter tests and against a local build of Floci core on 2026-12-30: an empty list, creating groups with and without tag values, inspecting their queries and members and a capacity reservation pool, the 400 answers for invalid names (`.` and `..` among them) and a taken name, the 404 for a missing group, and delete. The groups, queries and members matched what the AWS CLI reads.

AWS MSK (Managed Kafka) lists clusters and broker configurations in one table, creates and deletes a provisioned cluster and a configuration, and inspects a cluster's state, bootstrap brokers, broker nodes and associated SCRAM secrets, and a configuration's revisions. It wires `CreateClusterV2`, `ListClustersV2`, `DescribeClusterV2`, `DeleteCluster`, `GetBootstrapBrokers`, `ListNodes`, `ListScramSecrets`, `CreateConfiguration`, `ListConfigurations`, `DescribeConfiguration`, `DeleteConfiguration` and `ListConfigurationRevisions`. GetBootstrapBrokers fails while Floci has no bootstrap string (500 on Floci 2.7.0, 400 since floci-io/floci#12800), which happens before a cluster is ACTIVE, so the three inspect reads are tolerated as absent when they fail on a non-ACTIVE cluster and surfaced off an ACTIVE one. ListNodes and ListScramSecrets are skipped for a serverless cluster, which Floci does not serve them for. Serverless clusters are listed but not created, and topics, records, SCRAM mutation and cluster policies are not offered. GCP's Managed Kafka is served separately under the Streams row, because the `streams` service for AWS is Kinesis. Verified with SDK-mocked adapter tests covering list, inspect (including a still-creating and a serverless cluster, and a missing configuration), create, delete, pagination and validation, and against a local Floci nightly on 2026-12-29: a configuration and a provisioned cluster were created, the cluster was inspected while CREATING (the bootstrap-brokers 500 is tolerated) and once ACTIVE (brokers and nodes match `aws kafka get-bootstrap-brokers` and `list-nodes`), the configuration's revisions were checked, then both were deleted.

Azure Resource Groups list, inspect, create, and delete are verified with adapter tests and against Floci-AZ `latest` and `nightly`. Create refuses a name that is taken, in any case, instead of updating that group. Deleting a group removes the resources inside it only when the runtime is configured to cascade, as Azure does.

Azure Policy lists, inspects, creates and deletes custom policy definitions and their assignments at subscription or resource group scope, verified with adapter tests and against Floci-AZ `latest` only. Floci-AZ seeds no built-in definitions, so none are listed. Create refuses a name that is taken instead of updating it, and a definition an assignment still uses cannot be deleted. Policy set definitions, exemptions, compliance states and management group scope are not wired.

Azure Role Assignments lists, inspects, creates and deletes role assignments at subscription or resource group scope, and lists and inspects the built-in role definitions, verified with adapter tests and against Floci-AZ `latest` on 2026-12-23. The role is picked from the built-in definitions. Assignments are stored, not enforced, so they grant nothing. Create refuses a taken name, the runtime refuses the same principal and role at the same scope under a second name with a conflict, and an unknown principal is accepted, where Azure answers `PrincipalNotFound`. Custom role definitions, management group and resource scopes are not wired.

Azure Management Groups list, inspect, create, and delete are verified with adapter tests and against Floci-AZ `latest`. The tenant root group is listed and cannot be deleted. Create refuses a name that is taken, because a PUT on an existing group updates it and moves it to the root. A group must be empty to be deleted, so a group holding child groups or subscriptions answers a conflict. Inspect shows the parent, the child groups and the subscriptions placed in the group. Placing subscriptions and moving groups are not offered.

GCP Projects (Resource Manager v1) list, inspect, create, delete and recover are verified with adapter tests and against Floci-GCP `latest` on 2026-12-23. A delete only marks the project `DELETE_REQUESTED`, it stays listed, and Recover calls `:undelete`. Create refuses an ID that is taken with a conflict. Inspect shows the project number, parent and labels. In its default mode the runtime registers any project ID a request names, so a GET or DELETE of an ID nobody created would add a ghost project; the adapter looks projects up through the list filter, which only reads. The default project cannot be deleted here. Updating a project and walking its ancestry are not offered.

GCP Billing Budgets list, inspect, create and delete are verified with adapter tests and against Floci-GCP `latest` on 2026-12-24. Budgets are read from one billing account, `000000-000000-000000` by default and `FLOCI_GCP_BILLING_ACCOUNT` otherwise. Create takes a name, a specified amount in USD or the last period spend, a period, alert thresholds in percent and the projects the budget covers. Inspect shows the amount, period, thresholds, projects and etag. The runtime answers `{}` when a budget is deleted that does not exist, so the adapter reads the budget first and reports a missing one as not found. Floci-GCP tracks no spend, so a budget never crosses a threshold and the view shows no spend figure and no creation time. Updating a budget and Pub/Sub notifications are not offered.

Azure Queue Storage messages: send (Put Message), receive (Get Messages), delete (with the id and pop receipt) and clear (Clear Messages) are verified with adapter tests and against Floci-AZ. A receive hides the messages for one second only, so a message read in the console is back on the queue almost at once, and its pop receipt still deletes it.

GCP Pub/Sub messages: publish, pull and acknowledge are verified with adapter tests and against Floci-GCP. A topic holds no messages of its own, so a receive pulls from the topic's existing subscriptions and refuses when it has none; an acknowledge goes to the subscription the message came from.

OCI NoSQL Database tables: list, create from DDL, inspect and delete were verified against Floci-OCI nightly. Creation resolves the table OCID from its work request; deleted tombstones are omitted. Schema, indexes and table limits were checked through the API and browser, including an invalid DDL error. Row editing and queries are not offered.

OCI VCNs and subnets: list, create, inspect and delete were verified against Floci-OCI nightly, with a subnet outside its VCN CIDR returning the runtime validation error. VCN inspection includes subnets, internet/NAT/service gateways, route tables, security lists and NSGs. A subnet was created through the generic parent selector in the browser.

OCI Compute instances: list, launch, inspect, terminate and start/stop/restart were verified against Floci-OCI nightly-12072026 with COMPUTE_MOCK=false and real Ubuntu 24.04 Docker instances, plus adapter tests and browser checks. The private IP matched Docker, guest process execution passed, and termination removed the container. Inspection includes shape, image, VNICs and private IP. Floci-OCI 0.8.0 does not expose Compute; the service reports that runtime gap with an upgrade reason.

GCP IAM service accounts can be disabled and enabled from their inspector. The generic update API calls the provider disable or enable action, then reads the account back. List and inspector refresh were verified against Floci-GCP 0.14.0, and the control was verified disabled while that runtime was stopped. Custom roles do not offer this action.

GCP Cloud Monitoring lists metric descriptors beside alert policies, notification channels and uptime checks, and retains time-series inspection. The configuration kinds support create, inspect and delete on Floci-GCP 0.14.0 or newer. Older runtimes list metric descriptors only and keep metric operations; selecting an unsupported kind explains the upgrade requirement. Notification channel credentials, including PagerDuty service keys, and uptime authentication credentials are omitted from resource metadata; non-secret channel labels remain visible.

OCI Monitoring via Floci-OCI 0.9.1 on 2026-12-29: alarms and custom metrics list as rows of one view, filtered by type. An alarm lists with its state (`OK`, `FIRING` or `SUSPENDED`) and severity, is created from a name, a metric namespace, an MQL query with a condition and a Notifications topic OCID, and is deleted; inspecting one shows the query, destinations, history and suppressions. A metric is read only: inspecting it returns the recent points of each of its streams, and it cannot be deleted because the runtime expires posted data points after 14 days. Metric ids are `namespace/name`, with a resource group appended when the metric has one. Verified with adapter tests, live against the runtime with an alarm that fired and cleared, and in the browser.

Azure Service Bus: ARM namespaces, queues, topics and subscriptions support create, list, inspect and delete. Namespace and topic inspection lists their children, with lock duration, delivery count and TTL on entity inspection. Legacy namespaces stay visible and keep their original API for inspect and delete; they are not ARM resources and cannot manage children through ARM. AMQP messaging is not offered.

GCP Cloud Logging lists project sinks beside logs, with their destination, filter and writer identity. Sinks support create, inspect, enable, disable and delete on Floci-GCP 0.12.0 or newer. Older runtimes retain log listing and entries; unsupported sink listing and creation explain the upgrade requirement. State changes preserve the destination, filter and writer identity. Log rows remain read-only. Log-based metrics are not offered.

Azure AI Search services: list, create, inspect and delete were verified against Floci-AZ latest on 2026-12-07, with adapter tests and empty and populated browser views. Inspection lists indexes and their real document counts. Query execution is not offered.


AWS API Gateway v2 via Floci core 2.6.0: HTTP and WebSocket APIs list and inspect correctly with the regenerated frozen lockfiles. The corrected schema also merges cleanly with current main. A separate integration against main passed 3425 API and 681 frontend tests, type-check, build and lint. No history was rewritten.

AWS EKS via Floci core `latest-compat` on 2026-12-16: clusters are created with a name, an optional Kubernetes version, a cluster role ARN and subnet IDs, and deleted. With the Docker socket the compose stack mounts, a cluster is a k3s container that goes from `CREATING` to `ACTIVE` in about 15 seconds. Subnets must exist and share a VPC, as the runtime checks. Verified with adapter tests, live against the runtime, and in the browser.

AWS RDS snapshots via Floci core `latest-compat` on 2026-12-16: list, create, delete and restore into a new instance (with an optional instance class) were verified with adapter and route tests, through the API against the AWS CLI, and in the browser with populated and empty views.

Known runtime gaps (the adapter is ready, the emulator is not):

- AKS clusters never leave `Failed` locally, so AKS stays read-only.

GCP Cloud Tasks via Floci-GCP latest on 2026-12-16: queues list with their state and rate limits, are created, paused, resumed, purged and deleted, and inspecting one lists its pending tasks. A task shows its method, URL without credentials or query, and timings, never its headers or body. Creating and running tasks is not offered. Verified with adapter tests, live against the runtime, and in the browser.

OCI Notifications via Floci-OCI latest on 2026-12-16: topics and their subscriptions list, create, inspect and delete as rows of one view, filtered by type. A subscription picks its topic and is HTTPS, function or email; HTTPS and email subscriptions stay `PENDING` until confirmed, as the runtime reports. Inspecting a topic lists its subscriptions and their state. Verified with adapter tests, live against the runtime, and in the browser with empty and populated views.

OCI Load Balancer via Floci-OCI latest on 2026-12-16: load balancers list with their shape, IP address and state, are created in a subnet (the new id comes from the work request) and deleted, and inspecting one shows its backend sets, each backend with its health, and its listeners. Deleted load balancers, which the runtime keeps listing as `DELETED`, are left out. Backend sets, backends and listeners are read here, not edited. Verified with adapter tests, live against the runtime, and in the browser.

OCI Container Instances via Floci-OCI 0.9.1 on 2026-12-29, with real Docker containers: instances list with their state, shape and container count, are created in a subnet from an image, shape, OCPUs and memory, and are deleted. Create, start, stop, restart and delete return before Docker has finished, so a row can read `CREATING` or `UPDATING` until it is refreshed, and the power buttons stay disabled until the state settles. Inspecting an instance lists its containers with their image and state, and its private IP, which matched the Docker pod. A container's log (its last 1000 lines) is read on demand from the inspector. The VNIC is read, not edited, and volumes, health checks and the other container settings are not offered. Verified with adapter tests, live against the runtime, and in the browser with empty and populated views.

OCI DNS via Floci-OCI latest on 2026-12-16: global and private zones list with their scope and serial, global primary zones are created (a trailing dot is dropped, as the runtime does) and any zone is deleted, and inspecting a zone lists its records with domain, type, TTL and RDATA, including the protected apex SOA and NS. A private zone needs a view, so it is created elsewhere and only listed here. Verified with adapter tests, live against the runtime, and in the browser.

GCP Service Usage via Floci-GCP 0.16.0 on 2026-12-29: the default project's tracked APIs list with their state, can be filtered to enabled or disabled, an API is enabled by name and enabled or disabled from its row, and inspect shows its name, state and project. The state is recorded but not enforced unless the runtime runs with enforcement on, which it does not report, so the console says so and cannot show the setting. The runtime lists only the APIs it has tracked, plus its default-enabled set when it runs with enforcement on, not Google's whole catalog, and sends no title, so the title column stays empty. An API is never deleted, so the matrix marks the row partial. Not covered: batch enable, service identities and projects other than the default one.

Azure App Service via Floci-AZ 0.20.0 on 2026-12-29, in real and in mocked mode: web apps (`Microsoft.Web/sites`) list with their plan, state and default hostname, Function Apps are left to Serverless, container web apps are created in an existing resource group with an optional plan and port and deleted, and inspect shows the app setting names (the values are never read into the response), the deployment slots and whether the host answers. The runtime replaces a site that already exists, accepts any name and any resource group, so the adapter checks those itself. In mocked mode the host answers 503 and the console says so as a host status, not as an error. Inspecting a web app makes one request to its host, which starts the container in real mode. Not covered: Kudu deployments, code sites, slot swaps and plan management.

OCI Container Registry via Floci-OCI 0.9.1 on 2026-12-29: repositories list with their image count, layer count and size, are created (private or public, mutable or immutable) and deleted, and inspecting one lists its images with their versions, layers and size. Each image can be deleted, which the runtime treats as a soft delete, and a single version can be removed, which untags it. Images pushed with `docker push` to the local registry host appear at once. A repository whose images cannot be read stays listed, and the runtime error is shown when its images cannot be deleted. Verified with adapter tests, live against the runtime with a real push, and in the browser with empty and populated views.

Azure Communication Email via Floci-AZ latest on 2026-12-22: captured messages list newest first and open in the email inspector with recipients and text and HTML bodies, a test message is sent through the ACS data plane (`POST /emails:send`), and the mailbox is cleared. The list carries only the recipient count, so search matches subject and sender, not addresses. Deleting a single message is not offered, because the runtime clears the whole mailbox only. Nothing is delivered. Verified with adapter tests, live against the runtime, and in the browser with empty and populated views.

GCP Identity Platform via Floci-GCP on 2026-12-16: users are added with an email and a password (display name and email verification optional), and the password is never returned. A taken email answers the runtime's `EMAIL_EXISTS` validation error. Verified with adapter tests, live against the runtime, and in the browser.

Azure AKS via Floci-AZ latest on 2026-12-16: clusters are created in an existing resource group with a node count and VM size, and deleted. With the Docker socket a cluster is a k3s container that reaches `Succeeded` in seconds; the compose stack runs AKS mocked (`FLOCI_AZ_SERVICES_AKS_MOCKED`), which reports `Succeeded` at once. Without either, a cluster settles at `Failed`, and the console shows that state. Verified with adapter tests, live against the runtime, and in the browser.

GCP Cloud DNS via Floci-GCP latest on 2026-12-16: public and private managed zones list, create (the DNS name gets its trailing dot) and delete, and inspecting a zone lists its record sets with type, TTL and data. Floci-GCP stores the records and answers no DNS queries. A zone that still holds records beyond its apex NS and SOA cannot be deleted, as in Cloud DNS. floci-gcp 0.14.0 does not serve Cloud DNS, so the service shows as coming soon there. Verified with adapter tests, live against the runtime, and in the browser.

AWS EC2 Auto Scaling groups: `list`, `create`, `update` (capacity bounds: `minSize`, `maxSize`, `desiredCapacity`), `inspect` (with scaling activities and policies), and `delete` are verified with SDK-mocked adapter tests, route tests, and against `floci/floci:latest-compat` via Docker Compose (`POST` create, `GET` list and inspect, `PATCH` partial/full capacity updates including `.`, `..`, and `team/web.asg`, `400` validation rejections, `DELETE`, and `404` on missing groups). When `desiredCapacity` is omitted on an update, the adapter leaves it to the runtime as AWS does; `floci/floci:latest-compat` accepts those updates without auto-adjusting `DesiredCapacity` yet. Other group settings, tag editing, and launch configuration management are not offered in this slice.

AWS Backup lists backup vaults and backup plans in one table, creates and deletes an empty vault, deletes a plan, and inspects a vault's lock state (`Locked`, `LockDate`, `MinRetentionDays`, `MaxRetentionDays`) and access policy, and a plan's rules. It wires `ListBackupVaults`, `DescribeBackupVault`, `CreateBackupVault`, `DeleteBackupVault`, `GetBackupVaultAccessPolicy`, `ListBackupPlans`, `GetBackupPlan` and `DeleteBackupPlan`. A vault that holds recovery points shows delete as unavailable, because the runtime refuses to delete it, and a plan that still has resource selections is refused by the runtime with its own message. A vault with no access policy inspects with none. Plans are not created here, and recovery points, selections, jobs, notifications and vault lock changes are not offered. Verified with SDK-mocked adapter tests covering list, inspect, create, delete and validation, and against a local Floci nightly on 2026-12-29: listing vaults and plans, creating and deleting a vault, deleting a plan, inspecting a vault with no policy, with an access policy and with a lock (7 to 30 days), and inspecting a plan with its rule, all matching the AWS CLI.

Amazon MQ lists RabbitMQ brokers and their configurations in one table, creates a broker (RabbitMQ 3.13, 4.2 or 4.3 in the single instance deployment mode, with an admin user whose password has 12 to 250 characters, which is never returned; Floci runs its configured RabbitMQ image whatever the version, so the choice sets the version the broker reports), deletes a broker or a configuration, and inspects a broker's state, engine, endpoints, console URL, logs and the configuration it holds, and a configuration's latest revision with its data decoded. It wires `ListBrokers`, `DescribeBroker`, `CreateBroker`, `DeleteBroker`, `ListConfigurations`, `DescribeConfiguration`, `DescribeConfigurationRevision` and `DeleteConfiguration`. A configuration a broker holds is refused by the runtime with its own message. The engine version is only in the inspector, because `ListBrokers` does not return it. ActiveMQ, users, reboot, tags, and creating or updating configurations are not offered. Verified with SDK-mocked adapter tests covering list, paging, inspect, create, validation and delete, and against a local Floci nightly of 2026-12-30 with Amazon MQ in mock mode (no RabbitMQ container was started): creating and deleting brokers from the console, inspecting a broker with and without a configuration, inspecting a configuration, the held-configuration refusal and a duplicate name, all matching the AWS CLI. Older nightlies reject `ListConfigurations` signed for `mq`, because the MSK route claims the path, and the table then lists brokers only.

AWS Cloud Map lists namespaces and their services in one table, filtered by kind, creates and deletes an HTTP, public DNS or private DNS namespace (a private one takes a VPC id) and a service in a namespace, and inspects a namespace's services and, for a DNS namespace, its hosted zone id, and a service's registered instances. It wires `ListNamespaces`, `GetNamespace`, `CreateHttpNamespace`, `CreatePublicDnsNamespace`, `CreatePrivateDnsNamespace`, `DeleteNamespace`, `GetOperation`, `ListServices`, `GetService`, `CreateService`, `DeleteService` and `ListInstances`. A namespace create or delete returns an operation, which is read once and not polled: a completed create returns the namespace, a pending one returns a row built from the request and the operation's target, which offers no delete, and a failed one raises the operation's error. ListServices filters after it picks a page, so a namespace's services are read past empty pages until no token is left. Instances are read with ListInstances, because DiscoverInstances goes to a `data-` host prefix that a local endpoint does not answer. The runtime refuses to delete a namespace that still holds services, or a service that still has instances, and the console answers 409. A service with instances shows delete as unavailable, because the console does not deregister instances. Registering instances, a service's DNS records and health checks, and updates are not offered. Verified with SDK-mocked adapter tests and against a local build of Floci core on 2026-12-30: the empty list, creating, inspecting and deleting an HTTP namespace and a service, a public DNS namespace whose hosted zone matches `aws route53 get-hosted-zone`, a private DNS namespace with a VPC, the 400, 404 and 409 answers, and a create and a delete with `FLOCI_SERVICES_CLOUDMAP_OPERATION_COMPLETION_DELAY_SECONDS=5`, where the create returns the pending row.

EventBridge Pipes lists pipes with their state, desired state, source and target, creates a pipe from a source ARN, a target ARN and a role ARN (with an optional enrichment and a desired state of `RUNNING` or `STOPPED`), starts, stops and deletes it, and inspects its source, enrichment, target, role, parameter blocks and tags. It wires `ListPipes`, `DescribePipe`, `CreatePipe`, `DeletePipe`, `StartPipe` and `StopPipe`, and reuses the power route and panel that compute instances use, so start and stop are the same `POST` verbs under the `pipes` service, and the MCP `start` and `stop` actions reach it too. The runtime does not validate a pipe name or the source ARN, so the console checks the name against the AWS pattern (a name of only periods is left out, since it cannot be addressed in a URL path). Floci applies an enrichment only for a Lambda function on an SQS or DynamoDB stream source. Updating a pipe, tags, logging and the source and target parameter blocks are not offered, so a Kafka source, a Kinesis stream or FIFO queue target, and the other targets that need parameters cannot be created from the console. Verified with SDK-mocked adapter tests covering list, paging, inspect, create, validation, delete, start and stop, a panel test for pipes, and against a local Floci nightly of 2026-12-30 with SQS source and target queues: creating a pipe with an enrichment from the console, starting and stopping it, deleting it, a duplicate name and a missing pipe, all matching the AWS CLI. A Kafka source (which starts a sidecar container) and a delivery of messages through a pipe were not exercised.

Known runtime gaps (the adapter is ready, the emulator is not):

- RDS `CreateDBSnapshot`: Floci answers 501; listing works.

Adding a service is a catalog row, a schema and an adapter, with no frontend change. See [AGENTS.md](../AGENTS.md).

<p align="center">
  <img src="images/floci-ui-console-azure.png" alt="Azure console home with services grouped by category" width="900" />
</p>

Azure Monitor lists and inspects Log Analytics workspaces. Workspace creation and deletion are supported. Application Insights components are read-only and require Floci-AZ 0.18.0 or later; older runtimes continue to show workspaces. KQL execution is not offered.

OCI Events: rules list with their state and JSON condition (filterable by `ACTIVE` or `INACTIVE`), are created with a display name, JSON condition and one delivery action (Notifications topic, Streaming stream or Functions function OCID), are enabled or disabled from the row via `UpdateRule`, and are deleted. Inspecting a rule shows its condition and delivery actions. Invalid conditions are forwarded to the runtime so its HTTP 400 error reaches the caller. Delivery requires the chosen destination service (Notifications, Streaming or Functions) to be enabled in Floci-OCI; an active rule saved while its target service is disabled does not deliver events.
