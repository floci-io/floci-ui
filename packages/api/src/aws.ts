import { S3Client } from "@aws-sdk/client-s3";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { EKSClient } from "@aws-sdk/client-eks";
import { EC2Client } from "@aws-sdk/client-ec2";
import { PIClient } from "@aws-sdk/client-pi";
import { RDSClient } from "@aws-sdk/client-rds";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { CloudTrailClient } from "@aws-sdk/client-cloudtrail";
import { SSMClient } from "@aws-sdk/client-ssm";
import { ACMClient } from "@aws-sdk/client-acm";
import { ElastiCacheClient } from "@aws-sdk/client-elasticache";
import { CodeBuildClient } from "@aws-sdk/client-codebuild";
import { OpenSearchClient } from "@aws-sdk/client-opensearch";
import { KMSClient } from "@aws-sdk/client-kms";
import { PaymentCryptographyClient } from "@aws-sdk/client-payment-cryptography";
import { SFNClient } from "@aws-sdk/client-sfn";
import { AthenaClient } from "@aws-sdk/client-athena";
import { GlueClient } from "@aws-sdk/client-glue";
import { readingOverpreciseEpochs } from "./adapter-aws/epochPrecision";
import { EFSClient } from "@aws-sdk/client-efs";
import { AutoScalingClient } from "@aws-sdk/client-auto-scaling";
import { OrganizationsClient } from "@aws-sdk/client-organizations";
import { ElasticLoadBalancingV2Client } from "@aws-sdk/client-elastic-load-balancing-v2";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { EventBridgeV2Client } from "@aws-sdk/client-eventbridgev2";
import { SQSClient } from "@aws-sdk/client-sqs";
import { SNSClient } from "@aws-sdk/client-sns";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { IAMClient } from "@aws-sdk/client-iam";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { APIGatewayClient } from "@aws-sdk/client-api-gateway";
import { ApiGatewayV2Client } from "@aws-sdk/client-apigatewayv2";
import { CloudFormationClient } from "@aws-sdk/client-cloudformation";
import { AppConfigClient } from "@aws-sdk/client-appconfig";
import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { DSQLClient } from "@aws-sdk/client-dsql";
import { KafkaClient } from "@aws-sdk/client-kafka";
import { KinesisClient } from "@aws-sdk/client-kinesis";
import { FirehoseClient } from "@aws-sdk/client-firehose";
import { SageMakerClient } from "@aws-sdk/client-sagemaker";
import { ECSClient } from "@aws-sdk/client-ecs";
import { ECRClient } from "@aws-sdk/client-ecr";
import { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { Route53Client } from "@aws-sdk/client-route-53";
import { ServiceDiscoveryClient } from "@aws-sdk/client-servicediscovery";
import { ResourceGroupsClient } from "@aws-sdk/client-resource-groups";
import { SchedulerClient } from "@aws-sdk/client-scheduler";
import { XRayClient } from "@aws-sdk/client-xray";
import { BackupClient } from "@aws-sdk/client-backup";
import { MqClient } from "@aws-sdk/client-mq";
import { PipesClient } from "@aws-sdk/client-pipes";
import { STSClient } from "@aws-sdk/client-sts";
import { cloudEndpoint } from "./service/endpoints";

// Same default as runtimeProbe and the SES adapter. Without one, the SDK would
// send every call to real AWS. Adapters that reach Floci beyond the SDK, such
// as Aurora DSQL's data connection, use it too.
export const endpoint = cloudEndpoint("aws");

// Region names: a geography prefix, one or more location words, and an ordinal
// (us-east-1, eu-central-1, us-gov-west-1, cn-north-1, ap-southeast-5).
const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

export function isRegion(value: string | null | undefined): value is string {
  return typeof value === "string" && REGION_PATTERN.test(value);
}

/**
 * The region used when a request does not (validly) name one: AWS_REGION, as
 * before requests could name one, so a console that never sends a region
 * behaves as it did.
 */
export function defaultRegion(): string {
  return process.env.AWS_REGION || "us-east-1";
}

/** A caller-supplied region if it looks like one, otherwise the default. */
export function resolveRegion(raw?: string | null): string {
  return isRegion(raw) ? raw : defaultRegion();
}

// Floci derives the AWS account from AWS_ACCESS_KEY_ID: a value that is exactly
// 12 digits is used verbatim as the account id, and resources are isolated per
// account. Any other key (e.g. "test", "AKIA...") falls back to
// FLOCI_DEFAULT_ACCOUNT_ID (000000000000). We lean on that contract to scope the
// console to an account: the access key *is* the account id and the secret can
// be any non-empty string (Floci does not validate it).
const DEFAULT_ACCOUNT_ID = process.env.FLOCI_DEFAULT_ACCOUNT_ID || "000000000000";
const SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY || "floci";

export function isAccountId(value: string | null | undefined): value is string {
  return typeof value === "string" && /^\d{12}$/.test(value);
}

/** The account used when a request does not (validly) specify one. */
export function defaultAccountId(): string {
  const envKey = process.env.AWS_ACCESS_KEY_ID;
  return isAccountId(envKey) ? envKey : DEFAULT_ACCOUNT_ID;
}

/** Normalize a caller-supplied account id, falling back to the default. */
export function resolveAccountId(raw?: string | null): string {
  return isAccountId(raw) ? raw : defaultAccountId();
}

/**
 * The credentials a client for `accountId` signs with. The account id doubles as
 * the access key, except for the default account when AWS_ACCESS_KEY_ID is set:
 * that key already maps to the default account, and it is the one Floci accepts
 * when it enforces S3 auth (`FLOCI_SERVICES_S3_ENFORCE_AUTH`), which rejects a
 * key that is neither "test" nor registered in Floci IAM. Other accounts keep
 * the account id as the key, so they need enforcement off.
 */
export function credentialsForAccount(accountId: string): { accessKeyId: string; secretAccessKey: string } {
  const envKey = process.env.AWS_ACCESS_KEY_ID;
  const accessKeyId = envKey && accountId === defaultAccountId() ? envKey : accountId;
  return { accessKeyId, secretAccessKey: SECRET_ACCESS_KEY };
}

export type AwsClients = {
  s3: S3Client;
  lambda: LambdaClient;
  eks: EKSClient;
  ec2: EC2Client;
  rds: RDSClient;
  pi: PIClient;
  secretsManager: SecretsManagerClient;
  logs: CloudWatchLogsClient;
  cloudwatch: CloudWatchClient;
  cloudtrail: CloudTrailClient;
  ssm: SSMClient;
  kms: KMSClient;
  paymentCryptography: PaymentCryptographyClient;
  acm: ACMClient;
  elasticache: ElastiCacheClient;
  opensearch: OpenSearchClient;
  codebuild: CodeBuildClient;
  sfn: SFNClient;
  elbv2: ElasticLoadBalancingV2Client;
  eventbridge: EventBridgeClient;
  eventbridgeV2: EventBridgeV2Client;
  sqs: SQSClient;
  sns: SNSClient;
  iam: IAMClient;
  dynamodb: DynamoDBClient;
  apiGateway: APIGatewayClient;
  apiGatewayV2: ApiGatewayV2Client;
  cloudformation: CloudFormationClient;
  appConfig: AppConfigClient;
  cognito: CognitoIdentityProviderClient;
  kafka: KafkaClient;
  kinesis: KinesisClient;
  firehose: FirehoseClient;
  sagemaker: SageMakerClient;
  ecs: ECSClient;
  ecr: ECRClient;
  cloudfront: CloudFrontClient;
  route53: Route53Client;
  serviceDiscovery: ServiceDiscoveryClient;
  scheduler: SchedulerClient;
  athena: AthenaClient;
  glue: GlueClient;
  efs: EFSClient;
  autoScaling: AutoScalingClient;
  resourceGroups: ResourceGroupsClient;
  organizations: OrganizationsClient;
  xray: XRayClient;
  dsql: DSQLClient;
  backup: BackupClient;
  mq: MqClient;
  pipes: PipesClient;
  sts: STSClient;
};

export type AwsClientName = keyof AwsClients;

const clientCache = new Map<string, AwsClients>();

function buildClients(accountId: string, region: string): AwsClients {
  const base = {
    region,
    credentials: credentialsForAccount(accountId),
    endpoint,
    forcePathStyle: true,
  };
  return {
    s3: new S3Client({ ...base, forcePathStyle: true }),
    lambda: new LambdaClient(base),
    eks: new EKSClient(base),
    ec2: new EC2Client(base),
    rds: new RDSClient(base),
    pi: new PIClient(base),
    secretsManager: new SecretsManagerClient(base),
    logs: new CloudWatchLogsClient(base),
    cloudwatch: new CloudWatchClient(base),
    cloudtrail: new CloudTrailClient(base),
    ssm: new SSMClient(base),
    kms: new KMSClient(base),
    paymentCryptography: new PaymentCryptographyClient(base),
    acm: new ACMClient(base),
    elasticache: new ElastiCacheClient(base),
    opensearch: new OpenSearchClient(base),
    codebuild: new CodeBuildClient(base),
    sfn: new SFNClient(base),
    elbv2: new ElasticLoadBalancingV2Client(base),
    eventbridge: new EventBridgeClient(base),
    eventbridgeV2: new EventBridgeV2Client(base),
    sqs: new SQSClient(base),
    sns: new SNSClient(base),
    iam: new IAMClient(base),
    dynamodb: new DynamoDBClient(base),
    apiGateway: new APIGatewayClient(base),
    apiGatewayV2: new ApiGatewayV2Client(base),
    cloudformation: new CloudFormationClient(base),
    appConfig: new AppConfigClient(base),
    cognito: new CognitoIdentityProviderClient(base),
    kafka: new KafkaClient(base),
    kinesis: new KinesisClient(base),
    firehose: new FirehoseClient(base),
    sagemaker: new SageMakerClient(base),
    ecs: new ECSClient(base),
    ecr: new ECRClient(base),
    cloudfront: new CloudFrontClient(base),
    route53: new Route53Client(base),
    serviceDiscovery: new ServiceDiscoveryClient(base),
    scheduler: new SchedulerClient(base),
    athena: new AthenaClient(base),
    // Floci core sends Glue table times with nanosecond precision, which the SDK refuses.
    glue: readingOverpreciseEpochs(new GlueClient(base)),
    efs: new EFSClient(base),
    autoScaling: new AutoScalingClient(base),
    resourceGroups: new ResourceGroupsClient(base),
    organizations: new OrganizationsClient(base),
    xray: new XRayClient(base),
    dsql: new DSQLClient(base),
    backup: new BackupClient(base),
    mq: new MqClient(base),
    pipes: new PipesClient(base),
    sts: new STSClient(base),
  };
}

/**
 * Return the cached AWS SDK client set bound to a given account and region.
 * Clients are cheap to build but each holds connection state, so we memoize one
 * set per resolved account id and region.
 */
export function awsClientsForAccount(accountId?: string | null, region?: string | null): AwsClients {
  const id = resolveAccountId(accountId);
  const resolvedRegion = resolveRegion(region);
  const key = `${id}/${resolvedRegion}`;
  let clients = clientCache.get(key);
  if (!clients) {
    clients = buildClients(id, resolvedRegion);
    clientCache.set(key, clients);
  }
  return clients;
}

// Default-account singletons in the default region: the defaults of the service
// and route factories (and their tests). Request handling resolves clients per
// account and region via awsClientsForAccount(): the Cloud Explorer proxy in
// cloudProxy.ts, and the EC2, EKS and Secrets Manager routes via routes/scoped.ts.
export const awsClients = awsClientsForAccount(defaultAccountId());

export const s3 = awsClients.s3;
export const lambda = awsClients.lambda;
export const eks = awsClients.eks;
export const ec2 = awsClients.ec2;
export const rds = awsClients.rds;
export const secretsManager = awsClients.secretsManager;
export const eventbridge = awsClients.eventbridge;
export const sqs = awsClients.sqs;
export const iam = awsClients.iam;
export const dynamodb = awsClients.dynamodb;
export const apiGateway = awsClients.apiGateway;
export const apiGatewayV2 = awsClients.apiGatewayV2;
export const cloudformation = awsClients.cloudformation;
export const cognito = awsClients.cognito;
export const kinesis = awsClients.kinesis;
export const firehose = awsClients.firehose;
export const scheduler = awsClients.scheduler;
