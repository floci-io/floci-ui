import type {CloudAvailability, CloudProvider} from './types'

/**
 * The single source of truth for which services the console knows about.
 *
 * Availability is NOT declared here — it is derived per cloud from whether an
 * adapter is registered (see `CloudProxyService.services`). This file only
 * carries the presentation metadata the nav needs, which is why adding a
 * service is one row here plus one adapter, with no frontend edit.
 *
 * `CloudServiceType` is derived from these keys, so a new row is also a new
 * route-addressable service type. Keeping the union closed means an unknown
 * slug is a 404 instead of a service that silently 501s later.
 */

/** Sidebar grouping. A flat list stops being usable past ~12 services. */
export type ServiceGroup =
    | 'Compute'
    | 'Storage'
    | 'Databases'
    | 'Networking'
    | 'Integration'
    | 'Provisioning'
    | 'Security'
    | 'Observability'

export const SERVICE_GROUP_ORDER: ServiceGroup[] = [
    'Compute',
    'Storage',
    'Databases',
    'Networking',
    'Integration',
    'Provisioning',
    'Security',
    'Observability',
]

export interface ServiceCatalogMetadata {
    displayName: string
    /** Per-cloud display override, e.g. 'EKS' vs 'AKS' vs 'GKE'. */
    displayNameByCloud?: Partial<Record<CloudProvider, string>>
    docsSlugByCloud?: Partial<Record<CloudProvider, string>>
    description: string
    descriptionByCloud?: Partial<Record<CloudProvider, string>>
    /** Resolved to a component client-side; an unknown key degrades to a default. */
    iconKey: string
    group: ServiceGroup
    /** Sort order within the group. */
    order: number
    /** Defaults to the catalog key. A leading '/' marks a page outside Cloud Explorer. */
    route?: string
    /**
     * Per-cloud route override, for a category served by a standalone page on one
     * cloud and by Cloud Explorer on another.
     */
    routeByCloud?: Partial<Record<CloudProvider, string>>
    /**
     * Escape hatch for a service whose UI predates the SPI, so availability
     * cannot come from the registry. Every entry here is migration debt — delete
     * the field once a real adapter exists.
     */
    legacyAvailability?: Partial<Record<CloudProvider, CloudAvailability>>
    /**
     * The clouds where the service's resources do not belong to a region (S3
     * buckets, IAM, CloudFront, Route 53), so its list does not depend on the
     * region picked and an empty one does not name a region.
     */
    globalIn?: CloudProvider[]
}

export const SERVICE_CATALOG = {
    compute: {
        displayName: 'Compute',
        description: 'Virtual machines for running applications and workloads.',
        docsSlugByCloud: {aws: 'ec2', azure: 'vm', gcp: 'compute', oci: 'compute'},
        iconKey: 'compute', group: 'Compute', order: 10,
    },
    autoscaling: {
        displayName: 'Auto Scaling',
        description: 'Automatically adjust compute capacity to maintain availability.',
        docsSlugByCloud: {aws: 'autoscaling'},
        iconKey: 'loadbalancing',
        group: 'Compute',
        order: 15,
    },
    k8s: {
        displayName: 'k8s Engine',
        displayNameByCloud: {aws: 'EKS', azure: 'AKS', gcp: 'GKE', oci: 'OKE'},
        description: 'Managed Kubernetes clusters for containerized workloads.',
        docsSlugByCloud: {aws: 'eks', azure: 'aks', gcp: 'gke', oci: 'containerengine'},
        iconKey: 'k8s',
        group: 'Compute',
        order: 20,
    },
    serverless: {
        displayName: 'Serverless',
        displayNameByCloud: {oci: 'Functions'},
        description: 'Run functions without managing servers.',
        docsSlugByCloud: {aws: 'lambda', azure: 'functions', gcp: 'cloud-functions', oci: 'functions'},
        iconKey: 'serverless',
        group: 'Compute',
        order: 30,
    },
    webapps: {
        displayName: 'Web Apps',
        displayNameByCloud: {azure: 'App Service'},
        description: 'Host web applications without managing servers.',
        docsSlugByCloud: {azure: 'app-service'},
        iconKey: 'containers',
        group: 'Compute',
        order: 35,
    },
    containers: {
        displayName: 'Containers',
        displayNameByCloud: {aws: 'ECS', azure: 'Container Apps', gcp: 'Cloud Run', oci: 'Container Instances'},
        description: 'Deploy and run containerized applications.',
        docsSlugByCloud: {aws: 'ecs', azure: 'container-apps', gcp: 'cloud-run', oci: 'container-instances'},
        iconKey: 'containers',
        group: 'Compute',
        order: 40,
    },
    registry: {
        displayName: 'Container Registry',
        displayNameByCloud: {aws: 'ECR', azure: 'Container Registry'},
        description: 'Store and manage container images.',
        docsSlugByCloud: {aws: 'ecr', azure: 'acr', oci: 'artifacts'},
        iconKey: 'registry',
        group: 'Compute',
        order: 45,
    },
    sagemaker: {
        displayName: 'Machine Learning',
        displayNameByCloud: {aws: 'SageMaker AI', gcp: 'Vertex AI', oci: 'Data Science'},
        description: 'Build and host machine learning models.',
        docsSlugByCloud: {aws: 'sagemaker'},
        iconKey: 'sagemaker', group: 'Compute', order: 50,
    },
    storage: {
        globalIn: ['aws'],
        displayName: 'Storage',
        description: 'Store and manage files and objects.',
        docsSlugByCloud: {aws: 's3', azure: 'blob', gcp: 'gcs', oci: 'object-storage'},
        iconKey: 'storage', group: 'Storage', order: 10,
    },
    table: {
        displayName: 'Storage Tables',
        displayNameByCloud: {azure: 'Table Storage'},
        description: 'Store structured rows in key-value tables.',
        descriptionByCloud: {azure: 'Manage Azure Storage tables.'},
        docsSlugByCloud: {azure: 'table'},
        iconKey: 'database', group: 'Storage', order: 20,
    },
    filestorage: {
        displayName: 'File Storage',
        displayNameByCloud: {aws: 'EFS'},
        description: 'Manage shared file systems and how they are mounted.',
        docsSlugByCloud: {aws: 'efs'},
        iconKey: 'storage', group: 'Storage', order: 30,
    },
    database: {
        displayName: 'Database',
        description: 'Create and manage relational databases.',
        docsSlugByCloud: {aws: 'rds', azure: 'sql', gcp: 'cloud-sql-postgres', oci: 'psql'},
        iconKey: 'database', group: 'Databases', order: 10,
    },
    dsql: {
        displayName: 'Distributed SQL',
        displayNameByCloud: {aws: 'Aurora DSQL', gcp: 'Spanner'},
        description: 'Run distributed SQL databases that scale across nodes.',
        descriptionByCloud: {aws: 'Serverless distributed SQL clusters that sign in with IAM.'},
        docsSlugByCloud: {aws: 'dsql'},
        iconKey: 'database', group: 'Databases', order: 15,
    },
    cache: {
        displayName: 'Cache',
        displayNameByCloud: {aws: 'ElastiCache', azure: 'Azure Cache for Redis'},
        description: 'Run in-memory caches and replication groups.',
        docsSlugByCloud: {aws: 'elasticache', azure: 'redis'},
        iconKey: 'database', group: 'Databases', order: 18,
    },
    nosql: {
        displayName: 'NoSQL',
        // Both labels are declared even though each arrives with its own adapter,
        // so this row reads the same whichever of the two lands first. A label for
        // a cloud with no adapter is inert: availability comes from the registry.
        displayNameByCloud: {aws: 'DynamoDB', azure: 'Cosmos DB NoSQL', gcp: 'Firestore', oci: 'NoSQL Database'},
        description: 'Store and query non-relational data.',
        docsSlugByCloud: {aws: 'dynamodb', azure: 'cosmos', gcp: 'firestore', oci: 'nosql'},
        iconKey: 'nosql',
        group: 'Databases',
        order: 20,
    },
    search: {
        displayName: 'Search',
        displayNameByCloud: {aws: 'OpenSearch', azure: 'AI Search'},
        description: 'Run search and log analytics domains.',
        docsSlugByCloud: {aws: 'opensearch', azure: 'search'},
        iconKey: 'database', group: 'Databases', order: 25,
    },
    analytics: {
        displayName: 'Analytics',
        displayNameByCloud: {aws: 'Athena', gcp: 'BigQuery'},
        description: 'Browse analytics datasets and the tables inside them.',
        docsSlugByCloud: {aws: 'athena', gcp: 'bigquery'},
        iconKey: 'analytics', group: 'Databases', order: 30,
    },
    datacatalog: {
        displayName: 'Data Catalog',
        displayNameByCloud: {aws: 'Glue'},
        description: 'Browse catalog databases and the tables inside them.',
        docsSlugByCloud: {aws: 'glue'},
        iconKey: 'analytics', group: 'Databases', order: 35,
    },
    networking: {
        displayName: 'Networking',
        description: 'Connect and isolate cloud resources in virtual networks.',
        docsSlugByCloud: {aws: 'ec2', azure: 'network'},
        iconKey: 'networking', group: 'Networking', order: 10,
    },
    workflows: {
        displayName: 'Workflows',
        displayNameByCloud: {aws: 'Step Functions'},
        description: 'Coordinate application steps and long-running processes.',
        docsSlugByCloud: {aws: 'step-functions'},
        iconKey: 'workflows',
        group: 'Integration',
        order: 30,
    },
    loadbalancing: {
        displayName: 'Load Balancing',
        displayNameByCloud: {aws: 'ELB'},
        description: 'Distribute incoming traffic across application targets.',
        docsSlugByCloud: {aws: 'elb', oci: 'load-balancer'},
        iconKey: 'loadbalancing',
        group: 'Networking',
        order: 20,
    },
    cdn: {
        globalIn: ['aws'],
        displayName: 'CDN',
        displayNameByCloud: {aws: 'CloudFront'},
        description: 'Deliver content from edge locations with distributions.',
        docsSlugByCloud: {aws: 'cloudfront'},
        iconKey: 'networking',
        group: 'Networking',
        order: 30,
    },
    dns: {
        globalIn: ['aws'],
        displayName: 'DNS',
        displayNameByCloud: {aws: 'Route 53', gcp: 'Cloud DNS'},
        description: 'Manage DNS zones and the records they hold.',
        docsSlugByCloud: {aws: 'route53', gcp: 'cloud-dns', oci: 'dns'},
        iconKey: 'networking',
        group: 'Networking',
        order: 40,
    },
    servicediscovery: {
        displayName: 'Service Discovery',
        displayNameByCloud: {aws: 'Cloud Map'},
        description: 'Register namespaces and the services that applications look up by name.',
        docsSlugByCloud: {aws: 'cloudmap'},
        iconKey: 'networking',
        group: 'Networking',
        order: 50,
    },
    messaging: {
        displayName: 'Messaging',
        displayNameByCloud: {aws: 'SQS', azure: 'Service Bus', gcp: 'Pub/Sub', oci: 'Queue'},
        description: 'Exchange messages between applications.',
        descriptionByCloud: {
            aws: 'Queue messages between applications.',
            gcp: 'Publish and subscribe to messages across applications.',
            oci: 'Queue messages between applications.',
        },
        docsSlugByCloud: {aws: 'sqs', azure: 'service-bus', gcp: 'pubsub', oci: 'queue'},
        iconKey: 'messaging',
        group: 'Integration',
        order: 10,
    },
    sns: {
        displayName: 'Notifications',
        displayNameByCloud: {aws: 'SNS', oci: 'Notifications'},
        description: 'Publish notifications to the subscribers of a topic.',
        descriptionByCloud: {
            aws: 'Manage standard and FIFO notification topics.',
            oci: 'Manage notification topics and their HTTPS, function and email subscriptions.',
        },
        docsSlugByCloud: {aws: 'sns', oci: 'notifications'},
        iconKey: 'messaging', group: 'Integration', order: 11,
    },
    queue: {
        displayName: 'Storage Queues',
        displayNameByCloud: {azure: 'Queue Storage'},
        description: 'Create and inspect simple storage-backed queues.',
        descriptionByCloud: {azure: 'Create and inspect Azure Storage queues.'},
        docsSlugByCloud: {azure: 'queue'},
        iconKey: 'queue',
        group: 'Integration',
        order: 11,
    },
    streams: {
        displayName: 'Streams',
        displayNameByCloud: {aws: 'Kinesis', azure: 'Event Hubs', gcp: 'Managed Kafka', oci: 'Streaming'},
        description: 'Collect and process streaming data in real time.',
        docsSlugByCloud: {aws: 'kinesis', azure: 'event-hub', gcp: 'managed-kafka', oci: 'streaming'},
        iconKey: 'streams',
        group: 'Integration',
        order: 12,
    },
    managedkafka: {
        displayName: 'Managed Kafka',
        displayNameByCloud: {aws: 'MSK'},
        description: 'Run managed Apache Kafka clusters and their broker configurations.',
        docsSlugByCloud: {aws: 'msk'},
        iconKey: 'streams',
        group: 'Integration',
        order: 14,
    },
    firehose: {
        displayName: 'Data Firehose',
        description: 'Deliver streaming records to S3 and other destinations.',
        docsSlugByCloud: {aws: 'firehose'},
        iconKey: 'streams',
        group: 'Integration',
        order: 13,
    },
    events: {
        displayName: 'Events',
        displayNameByCloud: {aws: 'EventBridge', azure: 'Event Grid', gcp: 'Eventarc'},
        description: 'Route events from producers to application targets.',
        descriptionByCloud: {azure: 'Manage Event Grid custom topics and browse their event subscriptions.'},
        docsSlugByCloud: {aws: 'eventbridge', azure: 'event-grid', gcp: 'eventarc', oci: 'events'},
        iconKey: 'events',
        group: 'Integration',
        order: 15,
    },
    eventsv2: {
        displayName: 'Event Buses',
        displayNameByCloud: {aws: 'EventBridge V2'},
        description: 'Publish events to buses that deliver them to filtered subscribers.',
        docsSlugByCloud: {aws: 'eventbridgev2'},
        iconKey: 'events',
        group: 'Integration',
        order: 16,
    },
    messagebroker: {
        displayName: 'Message Brokers',
        displayNameByCloud: {aws: 'Amazon MQ'},
        description: 'Run managed RabbitMQ brokers and browse their configurations.',
        docsSlugByCloud: {aws: 'amazonmq'},
        iconKey: 'messaging',
        group: 'Integration',
        order: 17,
    },
    pipes: {
        displayName: 'Pipes',
        displayNameByCloud: {aws: 'EventBridge Pipes'},
        description: 'Connect a source to a target, with optional enrichment, and start or stop the pipe.',
        docsSlugByCloud: {aws: 'pipes'},
        iconKey: 'events',
        group: 'Integration',
        order: 18,
    },
    identity: {
        globalIn: ['aws'],
        displayName: 'Identity',
        description: 'Manage identities and access to cloud resources.',
        docsSlugByCloud: {aws: 'iam', azure: 'entra', gcp: 'iam', oci: 'identity'},
        iconKey: 'iam', group: 'Security', order: 5,
    },
    authorization: {
        displayName: 'Role Assignments',
        description: 'Browse role assignments and the built-in role definitions.',
        descriptionByCloud: {
            azure: 'Assign built-in roles to principals at a subscription or resource group, and browse the role definitions. Stored, not enforced.',
        },
        docsSlugByCloud: {azure: 'authorization'},
        iconKey: 'iam', group: 'Security', order: 7,
    },
    cognito: {
        displayName: 'User Sign-in',
        displayNameByCloud: {aws: 'Cognito', gcp: 'Identity Platform'},
        description: 'Manage application users and how they sign in.',
        descriptionByCloud: {
            aws: 'Manage user pools and application sign-in.',
            gcp: 'Add and manage the users who sign in to your applications.',
        },
        docsSlugByCloud: {aws: 'cognito'},
        iconKey: 'iam', group: 'Security', order: 6,
    },
    apigateway: {
        displayName: 'API Gateway',
        displayNameByCloud: {azure: 'API Management'},
        description: 'Create and manage APIs for application clients.',
        descriptionByCloud: {azure: 'Browse API Management services, APIs, products and backends.'},
        docsSlugByCloud: {aws: 'api-gateway', azure: 'apim'},
        iconKey: 'apigateway', group: 'Integration', order: 10,
    },
    email: {
        // The SES inbox Floci serves is shared, not regional.
        globalIn: ['aws'],
        displayName: 'Email',
        displayNameByCloud: {aws: 'SES Mailbox', azure: 'Communication Email'},
        description: 'Send and inspect application email.',
        docsSlugByCloud: {aws: 'ses', azure: 'email'},
        iconKey: 'email',
        group: 'Integration',
        order: 20,
    },
    kms: {
        displayName: 'Key Management',
        displayNameByCloud: {aws: 'KMS', azure: 'Key Vault Keys', gcp: 'Cloud KMS', oci: 'Vault'},
        description: 'Create and manage encryption keys.',
        docsSlugByCloud: {aws: 'kms', azure: 'key-vault', gcp: 'kms', oci: 'kms-vault'},
        iconKey: 'kms',
        group: 'Security',
        order: 20,
    },
    certificates: {
        displayName: 'Certificates',
        displayNameByCloud: {aws: 'ACM', azure: 'Key Vault Certificates'},
        description: 'Issue and manage certificates.',
        docsSlugByCloud: {aws: 'acm', azure: 'key-vault'},
        iconKey: 'kms',
        group: 'Security',
        order: 25,
    },
    paymentcryptography: {
        displayName: 'Payment Cryptography',
        description: 'Create and manage the encryption keys a payment operator holds.',
        docsSlugByCloud: {aws: 'payment-cryptography'},
        iconKey: 'paymentcryptography',
        group: 'Security',
        order: 27,
    },
    parameters: {
        displayName: 'Parameters',
        displayNameByCloud: {aws: 'Parameter Store'},
        description: 'Store configuration values for applications.',
        docsSlugByCloud: {aws: 'ssm'},
        iconKey: 'parameters',
        group: 'Security',
        order: 30,
    },
    secrets: {
        displayName: 'Secrets',
        displayNameByCloud: {aws: 'Secrets Manager', azure: 'Key Vault', gcp: 'Secret Manager', oci: 'Vault Secrets'},
        description: 'Store and manage application secrets.',
        docsSlugByCloud: {aws: 'secrets-manager', azure: 'key-vault', gcp: 'secret-manager', oci: 'kms-vault'},
        iconKey: 'secrets',
        group: 'Security',
        order: 10,
    },
    resourcegroups: {
        displayName: 'Resource Groups',
        description: 'Create and delete the groups that hold related resources.',
        descriptionByCloud: {azure: 'Create and delete the resource groups every Azure resource lives in.'},
        docsSlugByCloud: {aws: 'resource-groups', azure: 'arm'},
        iconKey: 'iac',
        group: 'Provisioning',
        order: 5,
    },
    iac: {
        displayName: 'Infrastructure as Code',
        displayNameByCloud: {aws: 'CloudFormation', azure: 'ARM Deployments'},
        description: 'Provision resources from infrastructure templates.',
        docsSlugByCloud: {aws: 'cloudformation', azure: 'deployments'},
        iconKey: 'iac',
        group: 'Provisioning',
        order: 10,
    },
    configuration: {
        displayName: 'Configuration',
        displayNameByCloud: {aws: 'AppConfig', azure: 'App Configuration'},
        description: 'Manage and deploy application configuration.',
        docsSlugByCloud: {aws: 'appconfig', azure: 'app-config'},
        iconKey: 'configuration',
        group: 'Provisioning',
        order: 20,
    },
    organizations: {
        globalIn: ['aws'],
        displayName: 'Organizations',
        displayNameByCloud: {aws: 'Organizations', azure: 'Management Groups', gcp: 'Projects'},
        description: 'Browse the member accounts, links and invitations of an organization.',
        descriptionByCloud: {
            azure: 'Create and delete the management groups that organize subscriptions, and see their hierarchy.',
            aws: 'Browse the organizational units and member accounts of an organization.',
            oci: 'Browse child tenancies, links and invitations of an organization.',
            gcp: 'Create, delete and recover the projects registered in the project registry.',
        },
        docsSlugByCloud: {aws: 'organizations', azure: 'managementgroups', oci: 'organizations', gcp: 'resource-manager'},
        iconKey: 'iam',
        group: 'Provisioning',
        order: 40,
    },
    governance: {
        displayName: 'Governance Rules',
        displayNameByCloud: {azure: 'Policy'},
        description: 'Browse the governance rules an organization applies to its members.',
        descriptionByCloud: {
            oci: 'Browse the governance rules a parent tenancy applies to its child tenancies.',
            azure: 'Manage custom policy definitions and the assignments that apply them to a subscription or resource group.',
        },
        docsSlugByCloud: {oci: 'governance-rules', azure: 'policy'},
        iconKey: 'iam',
        group: 'Provisioning',
        order: 50,
    },
    serviceusage: {
        displayName: 'Service Usage',
        displayNameByCloud: {gcp: 'Enabled APIs'},
        description: 'See which APIs a project has enabled.',
        descriptionByCloud: {gcp: 'See, enable and disable the APIs of the default project.'},
        docsSlugByCloud: {gcp: 'service-usage'},
        iconKey: 'configuration',
        group: 'Provisioning',
        order: 70,
    },
    budgets: {
        displayName: 'Budgets',
        displayNameByCloud: {gcp: 'Billing Budgets'},
        description: 'Set spending budgets and their alert thresholds for a billing account.',
        docsSlugByCloud: {gcp: 'billing-budgets'},
        iconKey: 'budgets',
        group: 'Provisioning',
        order: 60,
    },
    backup: {
        displayName: 'Backup',
        description: 'Create and delete backup vaults, and browse and delete backup plans.',
        docsSlugByCloud: {aws: 'backup'},
        iconKey: 'storage',
        group: 'Provisioning',
        order: 70,
    },
    cicd: {
        displayName: 'CI/CD',
        displayNameByCloud: {aws: 'CodeBuild'},
        description: 'Run builds for application projects.',
        docsSlugByCloud: {aws: 'codebuild'},
        iconKey: 'workflows',
        group: 'Provisioning',
        order: 30,
    },
    scheduler: {
        displayName: 'Scheduler',
        displayNameByCloud: {aws: 'EventBridge Scheduler', gcp: 'Cloud Scheduler'},
        description: 'Run jobs on a schedule.',
        docsSlugByCloud: {aws: 'scheduler', gcp: 'scheduler'},
        iconKey: 'scheduler',
        group: 'Integration',
        order: 20,
    },
    tasks: {
        displayName: 'Task Queues',
        displayNameByCloud: {gcp: 'Cloud Tasks'},
        description: 'Queue HTTP tasks and control their dispatch.',
        docsSlugByCloud: {gcp: 'cloud-tasks'},
        iconKey: 'messaging',
        group: 'Integration',
        order: 21,
    },
    logs: {
        displayName: 'Logs',
        displayNameByCloud: {aws: 'CloudWatch Logs', gcp: 'Cloud Logging'},
        description: 'Collect and inspect application logs.',
        docsSlugByCloud: {aws: 'cloudwatch', azure: 'monitor', gcp: 'logging'},
        iconKey: 'logs',
        group: 'Observability',
        order: 10,
    },
    cloudwatch: {
        displayName: 'Monitoring',
        displayNameByCloud: {aws: 'CloudWatch', azure: 'Azure Monitor', gcp: 'Cloud Monitoring'},
        description: 'Watch metrics and manage alarms.',
        descriptionByCloud: {gcp: 'Browse metrics, alert policies, notification channels and uptime checks.'},
        docsSlugByCloud: {aws: 'cloudwatch', azure: 'monitor', gcp: 'cloud-monitoring', oci: 'monitoring'},
        iconKey: 'monitoring',
        group: 'Observability',
        order: 20,
    },
    cloudtrail: {
        displayName: 'Audit Trail',
        displayNameByCloud: {aws: 'CloudTrail'},
        description: 'Record API activity in trails and browse the recent event history.',
        docsSlugByCloud: {aws: 'cloudtrail'},
        iconKey: 'logs',
        group: 'Observability',
        order: 25,
    },
    xray: {
        displayName: 'Tracing',
        displayNameByCloud: {aws: 'X-Ray', azure: 'Application Insights', gcp: 'Cloud Trace'},
        description: 'Follow distributed traces and the services they touched.',
        iconKey: 'monitoring',
        group: 'Observability',
        order: 30,
    },
    workrequests: {
        displayName: 'Operations',
        displayNameByCloud: {oci: 'Work Requests'},
        description: 'Follow asynchronous operations, their progress and errors.',
        iconKey: 'monitoring',
        group: 'Observability',
        order: 30,
    },
} as const satisfies Record<string, ServiceCatalogMetadata>

export type CloudServiceType = keyof typeof SERVICE_CATALOG

export interface ServiceCatalogEntry extends ServiceCatalogMetadata {
    service: CloudServiceType
}

/** Every known service, sorted by group then in-group order. */
export const SERVICE_CATALOG_ENTRIES: ServiceCatalogEntry[] = (
    Object.keys(SERVICE_CATALOG) as CloudServiceType[]
)
    .map((service) => ({service, ...SERVICE_CATALOG[service]}))
    .sort(compareCatalogEntries)

export const SERVICE_TYPES: CloudServiceType[] = SERVICE_CATALOG_ENTRIES.map((entry) => entry.service)

export function catalogEntry(service: string): ServiceCatalogEntry | undefined {
    return isServiceType(service) ? {service, ...SERVICE_CATALOG[service]} : undefined
}

/**
 * Route guard. A slug missing from the catalog is a 404 rather than a service
 * that renders and then fails on every call.
 */
export function isServiceType(value: string): value is CloudServiceType {
    return Object.hasOwn(SERVICE_CATALOG, value)
}

export function displayNameFor(entry: ServiceCatalogEntry, cloud: CloudProvider): string {
    return entry.displayNameByCloud?.[cloud] ?? entry.displayName
}

export function descriptionFor(entry: ServiceCatalogEntry, cloud: CloudProvider): string {
    return entry.descriptionByCloud?.[cloud] ?? entry.description
}

export function routeFor(entry: ServiceCatalogEntry, cloud?: CloudProvider): string {
    const perCloud = cloud ? entry.routeByCloud?.[cloud] : undefined
    return perCloud ?? entry.route ?? entry.service
}

export function compareCatalogEntries(a: ServiceCatalogEntry, b: ServiceCatalogEntry): number {
    const groupDelta = SERVICE_GROUP_ORDER.indexOf(a.group) - SERVICE_GROUP_ORDER.indexOf(b.group)
    return groupDelta !== 0 ? groupDelta : a.order - b.order
}

const DOCS_BASE_URL_BY_CLOUD: Record<CloudProvider, string> = {
    aws: 'https://floci.io/floci/services',
    azure: 'https://floci.io/floci-az/services',
    gcp: 'https://floci.io/floci-gcp/services',
    oci: 'https://floci.io/floci-oci/services',
}

export function docsUrlFor(entry: ServiceCatalogEntry, cloud: CloudProvider): string | undefined {
    const slug = entry.docsSlugByCloud?.[cloud]
    return slug ? `${DOCS_BASE_URL_BY_CLOUD[cloud]}/${slug}/` : undefined
}
