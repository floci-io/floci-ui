import {OciNoSqlAdapter} from './adapter-oci/OciNoSqlAdapter'
import {OciNetworkingAdapter} from './adapter-oci/OciNetworkingAdapter'
import {OciComputeAdapter} from './adapter-oci/OciComputeAdapter'
import {OciContainerInstancesAdapter} from './adapter-oci/OciContainerInstancesAdapter'
import {AzureMonitorAdapter} from './adapter-azure/AzureMonitorAdapter'
import {AzureSearchAdapter} from './adapter-azure/AzureSearchAdapter'
import {CloudAdapterRegistry} from './registry/CloudAdapterRegistry'
import {AwsComputeAdapter} from './adapter-aws/AwsComputeAdapter'
import {AwsNetworkingAdapter} from './adapter-aws/AwsNetworkingAdapter'
import {AwsDatabaseAdapter} from './adapter-aws/AwsDatabaseAdapter'
import {AwsDsqlAdapter} from './adapter-aws/AwsDsqlAdapter'
import {AwsEksAdapter} from './adapter-aws/AwsEksAdapter'
import {AwsStorageAdapter} from './adapter-aws/AwsStorageAdapter'
import {AwsLogsAdapter} from './adapter-aws/AwsLogsAdapter'
import {AwsCloudTrailAdapter} from './adapter-aws/AwsCloudTrailAdapter'
import {AzureNoSqlAdapter} from './adapter-azure/AzureNoSqlAdapter'
import {AwsDynamoDbAdapter} from './adapter-aws/AwsDynamoDbAdapter'
import {AzureDatabaseAdapter} from './adapter-azure/AzureDatabaseAdapter'
import {AzureEventHubsAdapter} from './adapter-azure/AzureEventHubsAdapter'
import {AzureServiceBusAdapter} from './adapter-azure/AzureServiceBusAdapter'
import {AzureQueueAdapter} from './adapter-azure/AzureQueueAdapter'
import {AzureStorageAdapter} from './adapter-azure/AzureStorageAdapter'
import {AzureTableAdapter} from './adapter-azure/AzureTableAdapter'
import {AzureAksAdapter} from './adapter-azure/AzureAksAdapter'
import {AzureRegistryAdapter} from './adapter-azure/AzureRegistryAdapter'
import {AzureCacheAdapter} from './adapter-azure/AzureCacheAdapter'
import {AzureApiManagementAdapter} from './adapter-azure/AzureApiManagementAdapter'
import {AzureEventGridAdapter} from './adapter-azure/AzureEventGridAdapter'
import {AzureContainerAppsAdapter} from './adapter-azure/AzureContainerAppsAdapter'
import {AzureWebAppsAdapter} from './adapter-azure/AzureWebAppsAdapter'
import {AzureComputeAdapter} from './adapter-azure/AzureComputeAdapter'
import {AzureNetworkingAdapter} from './adapter-azure/AzureNetworkingAdapter'
import {GcpStorageAdapter} from './adapter-gcp/GcpStorageAdapter'
import {GcpCloudFunctionsAdapter} from './adapter-gcp/GcpCloudFunctionsAdapter'
import {GcpCloudSqlAdapter} from './adapter-gcp/GcpCloudSqlAdapter'
import {GcpComputeAdapter} from './adapter-gcp/GcpComputeAdapter'
import {GcpCloudTasksAdapter} from './adapter-gcp/GcpCloudTasksAdapter'
import {GcpCloudDnsAdapter} from './adapter-gcp/GcpCloudDnsAdapter'
import {GcpGkeAdapter} from './adapter-gcp/GcpGkeAdapter'
import {GcpCloudRunAdapter} from './adapter-gcp/GcpCloudRunAdapter'
import {GcpPubSubAdapter} from './adapter-gcp/GcpPubSubAdapter'
import {GcpBillingBudgetsAdapter} from './adapter-gcp/GcpBillingBudgetsAdapter'
import {GcpResourceManagerAdapter} from './adapter-gcp/GcpResourceManagerAdapter'
import {GcpServiceUsageAdapter} from './adapter-gcp/GcpServiceUsageAdapter'
import {GcpSecretManagerAdapter} from './adapter-gcp/GcpSecretManagerAdapter'
import {GcpSchedulerAdapter} from './adapter-gcp/GcpSchedulerAdapter'
import {GcpEventarcAdapter} from './adapter-gcp/GcpEventarcAdapter'
import {GcpLoggingAdapter} from './adapter-gcp/GcpLoggingAdapter'
import {GcpFirestoreAdapter} from './adapter-gcp/GcpFirestoreAdapter'
import {GcpNetworkingAdapter} from './adapter-gcp/GcpNetworkingAdapter'
import {GcpBigQueryAdapter} from './adapter-gcp/GcpBigQueryAdapter'
import {GcpKmsAdapter} from './adapter-gcp/GcpKmsAdapter'
import {GcpManagedKafkaAdapter} from './adapter-gcp/GcpManagedKafkaAdapter'
import {GcpMonitoringAdapter} from './adapter-gcp/GcpMonitoringAdapter'
import {GcpIdentityAdapter} from './adapter-gcp/GcpIdentityAdapter'
import {GcpIdentityPlatformAdapter} from './adapter-gcp/GcpIdentityPlatformAdapter'
import {OciStorageAdapter} from './adapter-oci/OciStorageAdapter'
import {OciIdentityAdapter} from './adapter-oci/OciIdentityAdapter'
import {OciQueueAdapter} from './adapter-oci/OciQueueAdapter'
import {OciStreamingAdapter} from './adapter-oci/OciStreamingAdapter'
import {OciKmsAdapter} from './adapter-oci/OciKmsAdapter'
import {OciSecretsAdapter} from './adapter-oci/OciSecretsAdapter'
import {OciFunctionsAdapter} from './adapter-oci/OciFunctionsAdapter'
import {OciOkeAdapter} from './adapter-oci/OciOkeAdapter'
import {OciDatabaseAdapter} from './adapter-oci/OciDatabaseAdapter'
import {OciWorkRequestsAdapter} from './adapter-oci/OciWorkRequestsAdapter'
import {OciOrganizationsAdapter} from './adapter-oci/OciOrganizationsAdapter'
import {OciGovernanceRulesAdapter} from './adapter-oci/OciGovernanceRulesAdapter'
import {OciMonitoringAdapter} from './adapter-oci/OciMonitoringAdapter'
import {OciNotificationsAdapter} from './adapter-oci/OciNotificationsAdapter'
import {OciEventsAdapter} from './adapter-oci/OciEventsAdapter'
import {OciLoadBalancerAdapter} from './adapter-oci/OciLoadBalancerAdapter'
import {OciDnsAdapter} from './adapter-oci/OciDnsAdapter'
import {OciArtifactsAdapter} from './adapter-oci/OciArtifactsAdapter'
import {AwsSqsAdapter} from './adapter-aws/AwsSqsAdapter'
import {AwsSnsAdapter} from './adapter-aws/AwsSnsAdapter'
import {AwsCloudWatchAdapter} from './adapter-aws/AwsCloudWatchAdapter'
import {CloudProxyService} from './service/CloudProxyService'
import {AzureServerlessAdapter} from './adapter-azure/AzureServerlessAdapter'
import {AzureAppConfigAdapter} from './adapter-azure/AzureAppConfigAdapter'
import {AzureDeploymentsAdapter} from './adapter-azure/AzureDeploymentsAdapter'
import {AzureKeyVaultAdapter} from './adapter-azure/AzureKeyVaultAdapter'
import {AzureKeyVaultCertificatesAdapter} from './adapter-azure/AzureKeyVaultCertificatesAdapter'
import {AzureKeyVaultKeysAdapter} from './adapter-azure/AzureKeyVaultKeysAdapter'
import {AzureManagedIdentityAdapter} from './adapter-azure/AzureManagedIdentityAdapter'
import {AzureResourceGroupsAdapter} from './adapter-azure/AzureResourceGroupsAdapter'
import {AzurePolicyAdapter} from './adapter-azure/AzurePolicyAdapter'
import {AzureAuthorizationAdapter} from './adapter-azure/AzureAuthorizationAdapter'
import {AzureManagementGroupsAdapter} from './adapter-azure/AzureManagementGroupsAdapter'
import {AwsServerlessAdapter} from './adapter-aws/AwsServerlessAdapter'
import {AwsParameterStoreAdapter} from './adapter-aws/AwsParameterStoreAdapter'
import {AwsAcmAdapter} from './adapter-aws/AwsAcmAdapter'
import {AwsElastiCacheAdapter} from './adapter-aws/AwsElastiCacheAdapter'
import {AwsOpenSearchAdapter} from './adapter-aws/AwsOpenSearchAdapter'
import {AwsCodeBuildAdapter} from './adapter-aws/AwsCodeBuildAdapter'
import {AwsKmsAdapter} from './adapter-aws/AwsKmsAdapter'
import {AwsPaymentCryptographyAdapter} from './adapter-aws/AwsPaymentCryptographyAdapter'
import {AwsStepFunctionsAdapter} from './adapter-aws/AwsStepFunctionsAdapter'
import {AwsLoadBalancingAdapter} from './adapter-aws/AwsLoadBalancingAdapter'
import {AwsEventBridgeAdapter} from './adapter-aws/AwsEventBridgeAdapter'
import {AwsEventBridgeV2Adapter} from './adapter-aws/AwsEventBridgeV2Adapter'
import {AwsIamAdapter} from './adapter-aws/AwsIamAdapter'
import {AwsCognitoAdapter} from './adapter-aws/AwsCognitoAdapter'
import {AwsApiGatewayAdapter} from './adapter-aws/AwsApiGatewayAdapter'
import {AwsCloudFormationAdapter} from './adapter-aws/AwsCloudFormationAdapter'
import {AwsSecretsAdapter} from './adapter-aws/AwsSecretsAdapter'
import {AwsSesAdapter} from './adapter-aws/AwsSesAdapter'
import {AzureCommunicationEmailAdapter} from './adapter-azure/AzureCommunicationEmailAdapter'
import {AwsAppConfigAdapter} from './adapter-aws/AwsAppConfigAdapter'
import {AwsKinesisAdapter} from './adapter-aws/AwsKinesisAdapter'
import {AwsMskAdapter} from './adapter-aws/AwsMskAdapter'
import {AwsFirehoseAdapter} from './adapter-aws/AwsFirehoseAdapter'
import {AwsSageMakerAdapter} from './adapter-aws/AwsSageMakerAdapter'
import {AwsEcsAdapter} from './adapter-aws/AwsEcsAdapter'
import {AwsRegistryAdapter} from './adapter-aws/AwsRegistryAdapter'
import {AwsCloudFrontAdapter} from './adapter-aws/AwsCloudFrontAdapter'
import {AwsRoute53Adapter} from './adapter-aws/AwsRoute53Adapter'
import {AwsCloudMapAdapter} from './adapter-aws/AwsCloudMapAdapter'
import {AwsSchedulerAdapter} from './adapter-aws/AwsSchedulerAdapter'
import {AwsAthenaAdapter} from './adapter-aws/AwsAthenaAdapter'
import {AwsGlueAdapter} from './adapter-aws/AwsGlueAdapter'
import {AwsEfsAdapter} from './adapter-aws/AwsEfsAdapter'
import {AwsAutoScalingAdapter} from './adapter-aws/AwsAutoScalingAdapter'
import {AwsResourceGroupsAdapter} from './adapter-aws/AwsResourceGroupsAdapter'
import {AwsOrganizationsAdapter} from './adapter-aws/AwsOrganizationsAdapter'
import {AwsXrayAdapter} from './adapter-aws/AwsXrayAdapter'
import {AwsBackupAdapter} from './adapter-aws/AwsBackupAdapter'
import {AwsMqAdapter} from './adapter-aws/AwsMqAdapter'
import {AwsPipesAdapter} from './adapter-aws/AwsPipesAdapter'
import {awsClientsForAccount, resolveAccountId, resolveRegion} from './aws'
import {createEc2Service} from './services/ec2'
import {createEksService} from './services/eks'
import {createRdsService} from './services/rds'

/**
 * Build the adapter registry for an account and AWS region. The account id
 * drives the AWS SDK credentials and the region the SDK clients' region (see
 * aws.ts), so every AWS call is isolated to that account and region; Azure, GCP
 * and OCI adapters use their own runtime auth model and are account-neutral.
 *
 * Exported separately from the service so tests can assert registry contents —
 * notably that every adapter implements what its schema advertises — without
 * reaching into private state.
 */
export function createCloudAdapterRegistry(accountId?: string | null, region?: string | null): CloudAdapterRegistry {
    const clients = awsClientsForAccount(accountId, region)
    const awsRegion = resolveRegion(region)
    const ec2Service = createEc2Service(clients.ec2)

    return new CloudAdapterRegistry([
        new AwsStorageAdapter(clients.s3, awsRegion),
        new AwsDynamoDbAdapter(clients.dynamodb),
        new AwsEksAdapter(createEksService(clients.eks)),
        new AwsDatabaseAdapter(createRdsService(clients.rds), clients.rds, clients.pi),
        new AwsDsqlAdapter(clients.dsql, clients.sts),
        new AwsElastiCacheAdapter(clients.elasticache),
        new AwsOpenSearchAdapter(clients.opensearch),
        new AwsCodeBuildAdapter(clients.codebuild),
        new AwsComputeAdapter(ec2Service),
        new AwsNetworkingAdapter(ec2Service),
        new AwsServerlessAdapter(clients.lambda, clients.s3, clients.dynamodb, clients.sqs, clients.kinesis),
        new AwsLogsAdapter(clients.logs, awsRegion),
        new AwsCloudTrailAdapter(clients.cloudtrail, awsRegion),
        new AwsParameterStoreAdapter(clients.ssm, awsRegion),
        new AwsKmsAdapter(clients.kms),
        new AwsPaymentCryptographyAdapter(clients.paymentCryptography),
        new AwsAcmAdapter(clients.acm),
        new AwsStepFunctionsAdapter(clients.sfn),
        new AwsLoadBalancingAdapter(clients.elbv2),
        new AwsEventBridgeAdapter(clients.eventbridge),
        new AwsEventBridgeV2Adapter(clients.eventbridgeV2),
        new AwsIamAdapter(clients.iam),
        new AwsCognitoAdapter(clients.cognito),
        new AwsApiGatewayAdapter(clients.apiGateway, clients.apiGatewayV2),
        new AwsCloudFormationAdapter(clients.cloudformation),
        new AwsSecretsAdapter(clients.secretsManager),
        new AwsSesAdapter(),
        new AwsAppConfigAdapter(clients.appConfig),
        new AwsKinesisAdapter(clients.kinesis),
        new AwsMskAdapter(clients.kafka),
        new AwsFirehoseAdapter(clients.firehose),
        new AwsSageMakerAdapter(clients.sagemaker),
        new AwsEcsAdapter(clients.ecs),
        new AwsRegistryAdapter(clients.ecr),
        new AwsCloudFrontAdapter(clients.cloudfront),
        new AwsRoute53Adapter(clients.route53),
        new AwsCloudMapAdapter(clients.serviceDiscovery),
        new AwsSchedulerAdapter(clients.scheduler),
        new AwsAthenaAdapter(clients.athena),
        new AwsGlueAdapter(clients.glue),
        new AwsEfsAdapter(clients.efs),
        new AwsAutoScalingAdapter(clients.autoScaling, awsRegion),
        new AwsResourceGroupsAdapter(clients.resourceGroups),
        new AwsOrganizationsAdapter(clients.organizations),
        new AwsXrayAdapter(clients.xray, awsRegion),
        new AwsBackupAdapter(clients.backup),
        new AwsMqAdapter(clients.mq),
        new AwsPipesAdapter(clients.pipes),
        new AzureStorageAdapter(),
        new AzureCommunicationEmailAdapter(),
        new AzureTableAdapter(),
        new AzureServiceBusAdapter(),
        new AzureEventHubsAdapter(),
        new AzureQueueAdapter(),
        new AzureDatabaseAdapter(),
        new AzureAksAdapter(),
        new AzureContainerAppsAdapter(),
        new AzureWebAppsAdapter(),
        new AzureRegistryAdapter(),
        new AzureCacheAdapter(),
        new AzureMonitorAdapter(),
        new AzureSearchAdapter(),
        new AzureApiManagementAdapter(),
        new AzureEventGridAdapter(),
        new AzureNoSqlAdapter(),
        new AzureComputeAdapter(),
        new AzureNetworkingAdapter(),
        new GcpStorageAdapter(),
        new GcpCloudFunctionsAdapter(),
        new GcpCloudSqlAdapter(),
        new GcpGkeAdapter(),
        new GcpComputeAdapter(),
        new GcpCloudTasksAdapter(),
        new GcpCloudDnsAdapter(),
        new GcpCloudRunAdapter(),
        new GcpPubSubAdapter(),
        new GcpSecretManagerAdapter(),
        new GcpResourceManagerAdapter(),
        new GcpServiceUsageAdapter(),
        new GcpBillingBudgetsAdapter(),
        new GcpSchedulerAdapter(),
        new GcpEventarcAdapter(),
        new GcpLoggingAdapter(),
        new GcpMonitoringAdapter(),
        new GcpFirestoreAdapter(),
        new GcpNetworkingAdapter(),
        new GcpKmsAdapter(),
        new GcpManagedKafkaAdapter(),
        new GcpBigQueryAdapter(),
        new GcpIdentityAdapter(),
        new GcpIdentityPlatformAdapter(),
        new OciStorageAdapter(),
        new OciIdentityAdapter(),
        new OciQueueAdapter(),
        new OciStreamingAdapter(),
        new OciKmsAdapter(),
        new OciSecretsAdapter(),
        new OciFunctionsAdapter(),
        new OciOkeAdapter(),
        new OciDatabaseAdapter(),
        new OciNoSqlAdapter(),
        new OciNetworkingAdapter(),
        new OciComputeAdapter(),
        new OciContainerInstancesAdapter(),
        new OciWorkRequestsAdapter(),
        new OciOrganizationsAdapter(),
        new OciGovernanceRulesAdapter(),
        new OciMonitoringAdapter(),
        new OciNotificationsAdapter(),
        new OciEventsAdapter(),
        new OciLoadBalancerAdapter(),
        new OciDnsAdapter(),
        new OciArtifactsAdapter(),
        new AwsSqsAdapter(clients.sqs, awsRegion),
        new AwsSnsAdapter(clients.sns),
        new AwsCloudWatchAdapter(clients.cloudwatch),
        new AzureServerlessAdapter(),
        new AzureKeyVaultAdapter(),
        new AzureKeyVaultKeysAdapter(),
        new AzureKeyVaultCertificatesAdapter(),
        new AzureAppConfigAdapter(),
        new AzureDeploymentsAdapter(),
        new AzureManagedIdentityAdapter(),
        new AzureResourceGroupsAdapter(),
        new AzurePolicyAdapter(),
        new AzureAuthorizationAdapter(),
        new AzureManagementGroupsAdapter(),
    ])
}

export function createCloudProxyService(accountId?: string | null, region?: string | null): CloudProxyService {
    const resolvedRegion = resolveRegion(region)
    return new CloudProxyService(createCloudAdapterRegistry(accountId, resolvedRegion), undefined, undefined, resolvedRegion)
}

const serviceCache = new Map<string, CloudProxyService>()

/** Return a cached account- and region-scoped CloudProxyService, building it on first use. */
export function serviceForAccount(accountId?: string | null, region?: string | null): CloudProxyService {
    const id = resolveAccountId(accountId)
    const resolvedRegion = resolveRegion(region)
    const key = `${id}/${resolvedRegion}`
    let service = serviceCache.get(key)
    if (!service) {
        service = createCloudProxyService(id, resolvedRegion)
        serviceCache.set(key, service)
    }
    return service
}
