import { API_BASE_URL, apiClient, apiEndpointKeys } from "./api";
import type { ActivityPage, ActivityQuery } from "@/types/activity";
import type {
  CloudDescriptor,
  CloudProvider,
  CloudServiceDescriptor,
  CloudServiceStatus,
  CloudServiceType,
  CloudStatus,
} from "@/types/cloud";
import type {
  AppConfigConfigurationProfile,
  AppConfigDeployment,
  AppConfigDeploymentStrategy,
  AppConfigEnvironment,
  AppConfigHostedConfigurationVersion,
  ChildCollection,
  ChildItem,
  CloudResource,
  CollectionPage,
  CosmosContainer,
  CosmosItem,
  CosmosQueryResult,
  CreateDatabaseSnapshotInput,
  RestoreDatabaseSnapshotInput,
  CreateKubernetesFargateProfileInput,
  CreateKubernetesNodegroupInput,
  CreateLambdaTriggerInput,
  DatabaseSnapshot,
  DeleteLambdaTriggerOptions,
  EmptyBucketResult,
  KeyQuery,
  KubernetesFargateProfile,
  KubernetesNodegroup,
  LambdaTrigger,
  LogsInsightsQueryInput,
  LogsInsightsQueryResult,
  SqlCredentials,
  SqlDatabase,
  SqlEngine,
  SqlQueryResult,
  SqlTable,
  StorageObjectList,
} from "@/types/resource";
import type { ServiceSchema } from "@/types/schema";
import { getAccountId } from "@/lib/accountStore";
import { getRegion } from "@/lib/regionStore";
import { type RequestScope, scopeHeaders } from "@/lib/requestScope";

type CloudPathParams = Record<string, string>;

const DATABASE_MUTATION_TIMEOUT_MS = 5 * 60_000;
const SQL_DATA_TIMEOUT_MS = 45_000;
/**
 * A cold EKS create has taken over 70 seconds against Floci before the cluster
 * turned ACTIVE. A browser that gave up at the default budget would report a
 * failure for a cluster that exists, and a retry would collide with it.
 */
const K8S_MUTATION_TIMEOUT_MS = 3 * 60_000;
/** Floci completes Insights queries instantly by default, but bounded server-side polling can take longer. */
const LOGS_QUERY_TIMEOUT_MS = 20_000;
/** Cold starts pull a container image; measured at ~60s on a first invoke. */
const INVOKE_TIMEOUT_MS = 120_000;
/** The API stops emptying after 120s and keeps the connection for 150s, so wait past both. */
const EMPTY_BUCKET_TIMEOUT_MS = 180_000;
/**
 * The API changes the Regions of a key with one command for the Regions that
 * go and one for the Regions that come, and each of them may be retried, so a
 * request waits longer than a single call would. The API holds the connection
 * for 120 seconds, and the browser waits past it: a change that outlived the
 * browser would be reported as a failure for a change the service holds.
 */
const REPLICATION_TIMEOUT_MS = 180_000;

/**
 * The export reads the key that leaves, the key it leaves under and the block,
 * so it is not one call and it is given the time those calls take.
 */
const EXPORT_TIMEOUT_MS = 180_000;

export async function listClouds(
  signal?: AbortSignal,
): Promise<CloudDescriptor[]> {
  const res = await apiClient.call<CloudDescriptor[]>(
    apiEndpointKeys.clouds.list,
    { signal },
  );
  return res.data;
}

/** The console's recorded changes across every cloud it serves. */
export async function listActivity(
  query: ActivityQuery,
  signal?: AbortSignal,
): Promise<ActivityPage> {
  const params: Record<string, string | number | boolean | undefined> = {
    cloud: query.cloud,
    service: query.service,
    operation: query.operation,
    status: query.status,
    resourceType: query.resourceType,
    search: query.search,
    from: query.from,
    to: query.to,
    cursor: query.cursor,
    limit: query.limit,
  };
  const res = await apiClient.call<ActivityPage>(
    apiEndpointKeys.activity.list,
    { signal, params },
  );
  return res.data;
}

export async function listCloudServices(
  cloud: CloudProvider,
  signal?: AbortSignal,
): Promise<CloudServiceDescriptor[]> {
  const res = await apiClient.call<CloudServiceDescriptor[]>(
    apiEndpointKeys.clouds.services,
    requestOptions(cloud, "cloud-proxy", { signal }),
    { cloud },
  );
  return res.data;
}

export async function  getCloudStatus(
  cloud: CloudProvider,
  signal?: AbortSignal,
): Promise<CloudStatus> {
  const res = await apiClient.call<CloudStatus>(
    apiEndpointKeys.clouds.status,
    requestOptions(cloud, "cloud-proxy", { signal }),
    { cloud },
  );
  return res.data;
}

export async function getCloudServiceStatus(
  cloud: CloudProvider,
  service: CloudServiceType,
  signal?: AbortSignal,
): Promise<CloudServiceStatus> {
  const res = await apiClient.call<CloudServiceStatus>(
    apiEndpointKeys.clouds.serviceStatus,
    requestOptions(cloud, service, { signal }),
    { cloud, service },
  );
  return res.data;
}

export async function getServiceSchema(
  cloud: CloudProvider,
  service: CloudServiceType,
  signal?: AbortSignal,
): Promise<ServiceSchema> {
  const res = await apiClient.call<ServiceSchema>(
    apiEndpointKeys.clouds.schema,
    requestOptions(cloud, service, { signal }),
    { cloud, service },
  );
  return res.data;
}

export async function listCloudResources(
  cloud: CloudProvider,
  service: CloudServiceType,
  search?: string,
  signal?: AbortSignal,
  filters?: Record<string, string>,
): Promise<CloudResource[]> {
  const res = await apiClient.call<CloudResource[]>(
    apiEndpointKeys.clouds.resources.list,
    requestOptions(cloud, service, { signal, params: { search, ...filters } }),
    { cloud, service },
  );
  return res.data;
}

export async function getCloudResource(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  signal?: AbortSignal,
): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.get,
    requestOptions(cloud, service, { signal }),
    { cloud, service, id },
  );
  return res.data;
}

export async function createCloudResource(
  cloud: CloudProvider,
  service: CloudServiceType,
  values: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CloudResource> {
  const timeout =
    (cloud === "azure" || cloud === "aws") && service === "database"
      ? DATABASE_MUTATION_TIMEOUT_MS
      : cloud === "aws" && service === "k8s"
        ? K8S_MUTATION_TIMEOUT_MS
        : undefined;
  const res = await apiClient.call<CloudResource, Record<string, unknown>>(
    apiEndpointKeys.clouds.resources.create,
    requestOptions(cloud, service, { signal, body: values, timeout }),
    { cloud, service },
  );
  return res.data;
}

export async function updateCloudResource(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  values: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CloudResource> {
  const timeout =
    (cloud === "azure" || cloud === "aws") && service === "database"
      ? DATABASE_MUTATION_TIMEOUT_MS
      : undefined;
  const res = await apiClient.call<CloudResource, Record<string, unknown>>(
    apiEndpointKeys.clouds.resources.update,
    requestOptions(cloud, service, { signal, body: values, timeout }),
    { cloud, service, id },
  );
  return res.data;
}

/**
 * The tags of a resource, changed.
 *
 * A key with a null value is one whose tag is removed.
 */
export async function updateCloudResourceTags(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  tags: Record<string, string | null>,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void, Record<string, string | null>>(
    apiEndpointKeys.clouds.resources.tags,
    requestOptions(cloud, service, { signal, body: tags }),
    { cloud, service, id },
  );
}

export async function deleteCloudResource(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  signal?: AbortSignal,
  scope?: RequestScope,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.resources.delete,
    requestOptions(cloud, service, {
      signal,
      headers: scope ? scopeHeaders(scope) : undefined,
      timeout: cloud === "aws" && service === "k8s" ? K8S_MUTATION_TIMEOUT_MS : undefined,
    }),
    { cloud, service, id },
  );
}

export async function clearEmailInbox(
  cloud: CloudProvider,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.email.inbox.clear,
    requestOptions(cloud, "email", { signal }),
    { cloud },
  );
}
export interface ServerlessInvokeResult {
  statusCode: number;
  payload: string;
  functionError?: string;
  logResult?: string;
  executionDuration?: number;
}

export type KmsEncryptionAlgorithm =
  | "SYMMETRIC_DEFAULT"
  | "RSAES_OAEP_SHA_1"
  | "RSAES_OAEP_SHA_256";

export type KmsSigningAlgorithm =
  | "SHA_256_RSA_PKCS1_V1_5"
  | "SHA_384_RSA_PKCS1_V1_5"
  | "SHA_512_RSA_PKCS1_V1_5"
  | "ECDSA_SHA_256"
  | "ECDSA_SHA_384"
  | "ECDSA_SHA_512";

export interface KmsSignRequest {
  messageBase64: string;
  signingAlgorithm: KmsSigningAlgorithm;
}

export interface KmsSignResponse {
  signatureBase64: string;
  keyId: string;
  keyVersionId: string;
  signingAlgorithm: KmsSigningAlgorithm;
}

export interface KmsVerifyRequest extends KmsSignRequest {
  signatureBase64: string;
  keyVersionId: string;
}

export interface KmsVerifyResponse {
  isSignatureValid: boolean;
}

export interface KmsEncryptRequest {
  plaintextBase64: string;
  encryptionAlgorithm: KmsEncryptionAlgorithm;
  encryptionContext?: Record<string, string>;
}

export interface KmsEncryptResponse {
  ciphertextBlobBase64: string;
  keyId: string;
  encryptionAlgorithm: KmsEncryptionAlgorithm;
}

export interface KmsDecryptRequest {
  ciphertextBlobBase64: string;
  encryptionAlgorithm: KmsEncryptionAlgorithm;
  encryptionContext?: Record<string, string>;
}

export interface KmsDecryptResponse {
  plaintextBase64: string;
  keyId: string;
  encryptionAlgorithm: KmsEncryptionAlgorithm;
}

export async function invokeCloudResource(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  payload: string,
  signal?: AbortSignal,
): Promise<ServerlessInvokeResult> {
  const res = await apiClient.call<ServerlessInvokeResult, { payload: string }>(
    apiEndpointKeys.clouds.resources.invoke,
    requestOptions(cloud, service, {
      signal,
      body: { payload },
      // A cold invoke can exceed a minute while the runtime pulls and starts the
      // function container, so the 10s default would abort a request that is
      // working. The user-visible alternative is a timeout error for a function
      // that in fact ran.
      timeout: INVOKE_TIMEOUT_MS,
    }),
    { cloud, service, id },
  );
  return res.data;
}

/**
 * The material a payment cryptography key leaves under.
 *
 * <p>Mirrors packages/api/src/cloud-spi/types.ts.
 */
export interface ExportedPaymentCryptographyKey {
  keyMaterial: string;
  /** The form the material is in, as the reference names it. */
  format: "TR31_KEY_BLOCK" | "TR34_KEY_BLOCK" | null;
  wrappingKeyArn: string | null;
  keyCheckValue: string | null;
}

/** Whether the key may be used, as the request says it. */
export interface PaymentCryptographyUsageRequest {
  enabled: boolean;
}

/** The usage of a payment cryptography key, set. */
export async function setPaymentCryptographyKeyUsage(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  body: PaymentCryptographyUsageRequest,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void, PaymentCryptographyUsageRequest>(
    apiEndpointKeys.clouds.resources.usage,
    requestOptions(cloud, service, { signal, body }),
    { cloud, service, id },
  );
}

/**
 * The Regions a payment key is replicated to, changed.
 *
 * <p>The two lists are the Regions to add and the Regions to take away. A
 * Region that is in both is refused, and a request that names no Region at
 * all is refused too.
 */
export interface PaymentCryptographyReplicationRequest {
  /** The Regions to add to the ones the key holds. */
  addReplicationRegions?: string[];
  /** The Regions to take away from the ones the key holds. */
  removeReplicationRegions?: string[];
}

export async function setPaymentCryptographyKeyReplication(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  body: PaymentCryptographyReplicationRequest,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void, PaymentCryptographyReplicationRequest>(
    apiEndpointKeys.clouds.resources.replication,
    requestOptions(cloud, service, { signal, body, timeout: REPLICATION_TIMEOUT_MS }),
    { cloud, service, id },
  );
}

/**
 * The policy of a key, as the request carries it.
 *
 * <p>An empty policy removes the one the key holds.
 */
export interface PaymentCryptographyPolicyRequest {
  policy: string;
}

export async function setPaymentCryptographyKeyPolicy(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  body: PaymentCryptographyPolicyRequest,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void, PaymentCryptographyPolicyRequest>(
    apiEndpointKeys.clouds.resources.policy,
    requestOptions(cloud, service, { signal, body }),
    { cloud, service, id },
  );
}

/** The material a key leaves under, wrapped by a key the account holds. */
export async function exportPaymentCryptographyKey(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  body: { wrappingKeyArn: string },
  signal?: AbortSignal,
): Promise<ExportedPaymentCryptographyKey> {
  const res = await apiClient.call<ExportedPaymentCryptographyKey, { wrappingKeyArn: string }>(
    apiEndpointKeys.clouds.resources.exportKey,
    requestOptions(cloud, service, { signal, body, timeout: EXPORT_TIMEOUT_MS }),
    { cloud, service, id },
  );
  // The answer is checked here, so an export that produced nothing is a
  // message the panel knows how to show rather than a silent success.
  if (!res.data?.keyMaterial) {
    throw new Error("The service returned no key material.");
  }
  return res.data;
}

export async function encryptKmsResource(
  cloud: CloudProvider,
  id: string,
  body: KmsEncryptRequest,
  signal?: AbortSignal,
): Promise<KmsEncryptResponse> {
  const res = await apiClient.call<KmsEncryptResponse, KmsEncryptRequest>(
    apiEndpointKeys.clouds.resources.encrypt,
    requestOptions(cloud, "kms", { signal, body }),
    { cloud, id },
  );
  return res.data;
}

export async function decryptKmsResource(
  cloud: CloudProvider,
  id: string,
  body: KmsDecryptRequest,
  signal?: AbortSignal,
): Promise<KmsDecryptResponse> {
  const res = await apiClient.call<KmsDecryptResponse, KmsDecryptRequest>(
    apiEndpointKeys.clouds.resources.decrypt,
    requestOptions(cloud, "kms", { signal, body }),
    { cloud, id },
  );
  return res.data;
}

export async function rotateKmsResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.rotate,
    requestOptions(cloud, "kms", {signal}),
    {cloud, id},
  );
  return res.data;
}

export async function signKmsResource(
  cloud: CloudProvider,
  id: string,
  body: KmsSignRequest,
  signal?: AbortSignal,
): Promise<KmsSignResponse> {
  const res = await apiClient.call<KmsSignResponse, KmsSignRequest>(
    apiEndpointKeys.clouds.resources.sign,
    requestOptions(cloud, "kms", {signal, body}),
    {cloud, id},
  );
  return res.data;
}

export async function verifyKmsResource(
  cloud: CloudProvider,
  id: string,
  body: KmsVerifyRequest,
  signal?: AbortSignal,
): Promise<KmsVerifyResponse> {
  const res = await apiClient.call<KmsVerifyResponse, KmsVerifyRequest>(
    apiEndpointKeys.clouds.resources.verify,
    requestOptions(cloud, "kms", {signal, body}),
    {cloud, id},
  );
  return res.data;
}

export type ComputePowerAction = "start" | "stop" | "reboot";

/** The services whose resources take the power verbs: compute instances, OCI container instances and EventBridge pipes. */
export type PowerService = "compute" | "containers" | "pipes";

export async function powerComputeResource(
  cloud: CloudProvider,
  id: string,
  action: ComputePowerAction,
  signal?: AbortSignal,
  service: PowerService = "compute",
): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.power,
    requestOptions(cloud, service, {signal}),
    {cloud, service, id, action},
  );
  return res.data;
}

export async function cancelKmsDeletionResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.cancelDeletion,
    requestOptions(cloud, "kms", {signal}),
    {cloud, id},
  );
  return res.data;
}

export async function recoverSecretResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.recover,
    requestOptions(cloud, "secrets", { signal }),
    { cloud, id },
  );
  return res.data;
}

export interface SecretValue {
  versionId: string | null;
  secretString?: string;
  secretBinaryBase64?: string;
  createdAt: string | null;
}

/** A secret's current value. The answer is plaintext: callers keep it out of shared caches. */
export async function revealSecretValue(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<SecretValue> {
  const res = await apiClient.call<SecretValue>(
    apiEndpointKeys.clouds.resources.secretValue,
    requestOptions(cloud, "secrets", { signal }),
    { cloud, id },
  );
  return res.data;
}

export async function setSecretValue(cloud: CloudProvider, id: string, value: string): Promise<{ versionId: string | null }> {
  const res = await apiClient.call<{ versionId: string | null }>(
    apiEndpointKeys.clouds.resources.setSecretValue,
    requestOptions(cloud, "secrets", { body: { value } }),
    { cloud, id },
  );
  return res.data;
}

export async function purgeDeletedSecretResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.resources.purgeDeleted,
    requestOptions(cloud, "secrets", { signal }),
    { cloud, id },
  );
}

export async function recoverKmsResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.recoverKms,
    requestOptions(cloud, "kms", { signal }),
    { cloud, id },
  );
  return res.data;
}

export async function purgeDeletedKmsResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.resources.purgeDeletedKms,
    requestOptions(cloud, "kms", { signal }),
    { cloud, id },
  );
}

export async function recoverIdentityResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.recoverIdentity,
    requestOptions(cloud, "identity", { signal }),
    { cloud, id },
  );
  return res.data;
}

export async function recoverOrganizationResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.recoverOrganization,
    requestOptions(cloud, "organizations", { signal }),
    { cloud, id },
  );
  return res.data;
}

export async function recoverCertificateResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource>(
    apiEndpointKeys.clouds.resources.recoverCertificate,
    requestOptions(cloud, "certificates", { signal }),
    { cloud, id },
  );
  return res.data;
}

export async function purgeDeletedCertificateResource(cloud: CloudProvider, id: string, signal?: AbortSignal): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.resources.purgeDeletedCertificate,
    requestOptions(cloud, "certificates", { signal }),
    { cloud, id },
  );
}

export interface QueueMessageAttribute {
  dataType: string;
  value: string;
}

export interface QueueMessage {
  messageId: string;
  body: string;
  receiptHandle: string;
  attributes?: Record<string, string>;
  messageAttributes?: Record<string, QueueMessageAttribute>;
  md5OfBody?: string;
}

export interface SendQueueMessageResult {
  messageId: string;
  md5OfMessageBody?: string;
}

export async function sendQueueMessage(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  body: string,
  attributes?: Record<string, string>,
  signal?: AbortSignal,
): Promise<SendQueueMessageResult> {
  const res = await apiClient.call<SendQueueMessageResult, { body: string; attributes?: Record<string, string> }>(
    apiEndpointKeys.clouds.resources.sendMessage,
    requestOptions(cloud, service, { signal, body: { body, attributes } }),
    { cloud, service, id },
  );
  return res.data;
}

export async function receiveQueueMessages(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  maxMessages?: number,
  signal?: AbortSignal,
): Promise<QueueMessage[]> {
  const res = await apiClient.call<{ messages: QueueMessage[] }>(
    apiEndpointKeys.clouds.resources.receiveMessages,
    requestOptions(cloud, service, { signal, params: { maxMessages } }),
    { cloud, service, id },
  );
  return res.data.messages;
}

export type StreamCursorType = "TRIM_HORIZON" | "LATEST" | "AT_OFFSET" | "AFTER_OFFSET" | "AT_TIME";

export interface PutStreamMessageEntry {
  partition?: string;
  offset?: number;
  timestamp?: string;
  error?: string;
  errorMessage?: string;
}

export interface PutStreamMessagesResult {
  failures: number;
  entries: PutStreamMessageEntry[];
}

export interface ReadStreamMessagesInput {
  partition: string;
  cursorType: StreamCursorType;
  offset?: number;
  time?: string;
  limit?: number;
  cursor?: string;
}

export interface StreamMessage {
  partition: string;
  offset: number;
  timestamp: string;
  key: string | null;
  value: string;
  valueEncoding: "utf8" | "base64";
}

export interface ReadStreamMessagesResult {
  messages: StreamMessage[];
  nextCursor?: string;
}

export async function putStreamMessages(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  messages: Array<{ key?: string; value: string }>,
  signal?: AbortSignal,
): Promise<PutStreamMessagesResult> {
  const res = await apiClient.call<PutStreamMessagesResult, { messages: Array<{ key?: string; value: string }> }>(
    apiEndpointKeys.clouds.resources.putStreamMessages,
    requestOptions(cloud, service, { signal, body: { messages } }),
    { cloud, service, id },
  );
  return res.data;
}

export async function readStreamMessages(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  input: ReadStreamMessagesInput,
  signal?: AbortSignal,
): Promise<ReadStreamMessagesResult> {
  const res = await apiClient.call<ReadStreamMessagesResult>(
    apiEndpointKeys.clouds.resources.readStreamMessages,
    requestOptions(cloud, service, { signal, params: { ...input } }),
    { cloud, service, id },
  );
  return res.data;
}

export async function deleteQueueMessage(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  receiptHandle: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.resources.deleteMessage,
    requestOptions(cloud, service, { signal, params: { receiptHandle } }),
    { cloud, service, id },
  );
}

export async function purgeQueue(
  cloud: CloudProvider,
  service: CloudServiceType,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.resources.purgeQueue,
    requestOptions(cloud, service, { signal }),
    { cloud, service, id },
  );
}

/**
 * Permanently delete every object version and delete marker in an AWS bucket.
 * The account and region are passed explicitly so the request runs where the
 * user confirmed it, even if another account or region is selected before it is sent.
 */
export async function emptyStorageBucket(
  scope: RequestScope,
  cloud: CloudProvider,
  resourceId: string,
  signal?: AbortSignal,
): Promise<EmptyBucketResult> {
  const res = await apiClient.call<EmptyBucketResult>(
    apiEndpointKeys.clouds.storage.empty,
    requestOptions(cloud, "storage", {
      signal,
      headers: scopeHeaders(scope),
      timeout: EMPTY_BUCKET_TIMEOUT_MS,
    }),
    storagePathParams(cloud, resourceId),
  );
  return res.data;
}

// Object calls name their account and region explicitly: a write that settles after
// another account or region is selected still lands in, and refreshes, the one it started in.
export async function listStorageObjects(
  scope: RequestScope,
  cloud: CloudProvider,
  resourceId: string,
  prefix?: string,
  signal?: AbortSignal,
): Promise<StorageObjectList> {
  const res = await apiClient.call<StorageObjectList>(
    apiEndpointKeys.clouds.storage.objects.list,
    requestOptions(cloud, "storage", {
      signal,
      params: { prefix },
      headers: scopeHeaders(scope),
    }),
    storagePathParams(cloud, resourceId),
  );
  return res.data;
}

export async function uploadStorageObject(
  scope: RequestScope,
  cloud: CloudProvider,
  resourceId: string,
  key: string,
  file: File | Blob,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.storage.objects.upload,
    requestOptions(cloud, "storage", {
      signal,
      rawBody: file,
      params: { key },
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        ...scopeHeaders(scope),
      },
    }),
    storagePathParams(cloud, resourceId),
  );
}

export function storageObjectDownloadUrl(
  cloud: CloudProvider,
  resourceId: string,
  key: string,
): string {
  const path = `/clouds/${encodeURIComponent(
    cloud,
  )}/services/storage/resources/${encodeURIComponent(resourceId)}/object`;
  // This URL is opened directly by the browser (anchor/img), so it bypasses the
  // request interceptor — pass the account (and region, once one is selected)
  // as query params the API also reads.
  const region = getRegion();
  return `${API_BASE_URL}${path}?key=${encodeURIComponent(
    key,
  )}&account=${encodeURIComponent(getAccountId())}${
    region ? `&region=${encodeURIComponent(region)}` : ""
  }`;
}

export async function deleteStorageObject(
  scope: RequestScope,
  cloud: CloudProvider,
  resourceId: string,
  key: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.storage.objects.delete,
    requestOptions(cloud, "storage", {
      signal,
      params: { key },
      headers: scopeHeaders(scope),
    }),
    storagePathParams(cloud, resourceId),
  );
}

export async function copyStorageObject(
  scope: RequestScope,
  cloud: CloudProvider,
  srcResourceId: string,
  srcKey: string,
  destKey: string,
  destResourceId?: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void, Record<string, unknown>>(
    apiEndpointKeys.clouds.storage.objects.copy,
    requestOptions(cloud, "storage", {
      signal,
      body: { srcKey, destKey, ...(destResourceId ? { destResourceId } : {}) },
      headers: scopeHeaders(scope),
    }),
    storagePathParams(cloud, srcResourceId),
  );
}

export async function listCosmosContainers(
  cloud: CloudProvider,
  databaseId: string,
  signal?: AbortSignal,
): Promise<CosmosContainer[]> {
  const res = await apiClient.call<CosmosContainer[]>(
    apiEndpointKeys.clouds.nosql.cosmos.containers.list,
    requestOptions(cloud, "nosql", { signal }),
    databasePathParams(cloud, databaseId),
  );
  return res.data;
}

export async function createCosmosContainer(
  cloud: CloudProvider,
  databaseId: string,
  values: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CosmosContainer> {
  const res = await apiClient.call<CosmosContainer, Record<string, unknown>>(
    apiEndpointKeys.clouds.nosql.cosmos.containers.create,
    requestOptions(cloud, "nosql", { signal, body: values }),
    databasePathParams(cloud, databaseId),
  );
  return res.data;
}

export async function deleteCosmosContainer(
  cloud: CloudProvider,
  databaseId: string,
  containerId: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.nosql.cosmos.containers.delete,
    requestOptions(cloud, "nosql", { signal }),
    { ...databasePathParams(cloud, databaseId), containerId },
  );
}



export async function listCosmosItems(
  cloud: CloudProvider,
  databaseId: string,
  containerId: string,
  signal?: AbortSignal,
): Promise<CosmosItem[]> {
  const res = await apiClient.call<CosmosItem[]>(
    apiEndpointKeys.clouds.nosql.cosmos.items.list,
    requestOptions(cloud, "nosql", { signal }),
    { ...databasePathParams(cloud, databaseId), containerId },
  );
  return res.data;
}

export async function upsertCosmosItem(
  cloud: CloudProvider,
  databaseId: string,
  containerId: string,
  document: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CosmosItem> {
  const res = await apiClient.call<CosmosItem, Record<string, unknown>>(
    apiEndpointKeys.clouds.nosql.cosmos.items.upsert,
    requestOptions(cloud, "nosql", { signal, body: document }),
    { ...databasePathParams(cloud, databaseId), containerId },
  );
  return res.data;
}

export async function deleteCosmosItem(
  cloud: CloudProvider,
  databaseId: string,
  containerId: string,
  itemId: string,
  partitionKey?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.nosql.cosmos.items.delete,
    requestOptions(cloud, "nosql", {
      signal,
      params: partitionKey ? { partitionKey } : undefined,
    }),
    { ...databasePathParams(cloud, databaseId), containerId, itemId },
  );
}

export async function queryCosmosItems(
  cloud: CloudProvider,
  databaseId: string,
  containerId: string,
  query: string,
  signal?: AbortSignal,
): Promise<CosmosQueryResult> {
  const res = await apiClient.call<CosmosQueryResult, { query: string }>(
    apiEndpointKeys.clouds.nosql.cosmos.items.query,
    requestOptions(cloud, "nosql", { signal, body: { query } }),
    { ...databasePathParams(cloud, databaseId), containerId },
  );
  return res.data;
}

export async function listChildCollections(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CollectionPage<ChildCollection>> {
  const res = await apiClient.call<CollectionPage<ChildCollection>>(
    apiEndpointKeys.clouds.childCollections.list,
    requestOptions(cloud, service, { signal, params: cursor ? { cursor } : undefined }),
    { cloud, service, id: resourceId },
  );
  return res.data;
}

export async function listCollectionItems(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  collectionId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CollectionPage<ChildItem>> {
  const res = await apiClient.call<CollectionPage<ChildItem>>(
    apiEndpointKeys.clouds.childCollections.items.list,
    requestOptions(cloud, service, { signal, params: cursor ? { cursor } : undefined }),
    { cloud, service, id: resourceId, cid: collectionId },
  );
  return res.data;
}

export async function deleteChildCollection(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  collectionId: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.childCollections.delete,
    requestOptions(cloud, service, { signal }),
    { cloud, service, id: resourceId, cid: collectionId },
  );
}

export async function deleteCollectionItem(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  collectionId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.childCollections.items.delete,
    requestOptions(cloud, service, { signal }),
    { cloud, service, id: resourceId, cid: collectionId, itemId },
  );
}

export async function listFlatItems(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CollectionPage<ChildItem>> {
  const res = await apiClient.call<CollectionPage<ChildItem>>(
    apiEndpointKeys.clouds.childCollections.flatItems.list,
    requestOptions(cloud, service, { signal, params: cursor ? { cursor } : undefined }),
    { cloud, service, id: resourceId },
  );
  return res.data;
}

export async function putFlatItem(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ChildItem> {
  const res = await apiClient.call<ChildItem, Record<string, unknown>>(
    apiEndpointKeys.clouds.childCollections.flatItems.put,
    requestOptions(cloud, service, { signal, body }),
    { cloud, service, id: resourceId },
  );
  return res.data;
}

export async function deleteFlatItem(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.childCollections.flatItems.delete,
    requestOptions(cloud, service, { signal }),
    { cloud, service, id: resourceId, itemId },
  );
}

/**
 * The continuation cursor travels in the body with the statement it belongs
 * to, never in the URL.
 */
export async function queryFlatItems(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  query: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CollectionPage<ChildItem>> {
  const res = await apiClient.call<CollectionPage<ChildItem>, { query: string; cursor?: string }>(
    apiEndpointKeys.clouds.childCollections.flatItems.query,
    requestOptions(cloud, service, { signal, body: cursor ? { query, cursor } : { query } }),
    { cloud, service, id: resourceId },
  );
  return res.data;
}

export async function queryFlatItemsByKey(
  cloud: CloudProvider,
  service: CloudServiceType,
  resourceId: string,
  query: KeyQuery,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CollectionPage<ChildItem>> {
  const res = await apiClient.call<CollectionPage<ChildItem>, KeyQuery & { cursor?: string }>(
    apiEndpointKeys.clouds.childCollections.flatItems.keyQuery,
    requestOptions(cloud, service, { signal, body: cursor ? { ...query, cursor } : query }),
    { cloud, service, id: resourceId },
  );
  return res.data;
}

export async function listSqlDatabases(
  cloud: CloudProvider,
  service: string,
  serverId: string,
  engine: SqlEngine,
  credentials: SqlCredentials,
  signal?: AbortSignal,
): Promise<SqlDatabase[]> {
  const res = await apiClient.call<SqlDatabase[], SqlCredentials & { engine: SqlEngine }>(
    apiEndpointKeys.clouds.database.sql.databases,
    requestOptions(cloud, service, {
      signal,
      body: { ...credentials, engine },
      timeout: SQL_DATA_TIMEOUT_MS,
    }),
    { cloud, service, id: serverId },
  );
  return res.data;
}

export async function listSqlTables(
  cloud: CloudProvider,
  service: string,
  serverId: string,
  engine: SqlEngine,
  database: string,
  credentials: SqlCredentials,
  signal?: AbortSignal,
): Promise<SqlTable[]> {
  const res = await apiClient.call<
    SqlTable[],
    SqlCredentials & { database: string; engine: SqlEngine }
  >(
    apiEndpointKeys.clouds.database.sql.tables,
    requestOptions(cloud, service, {
      signal,
      body: { ...credentials, database, engine },
      timeout: SQL_DATA_TIMEOUT_MS,
    }),
    { cloud, service, id: serverId },
  );
  return res.data;
}

export async function querySql(
  cloud: CloudProvider,
  service: string,
  serverId: string,
  engine: SqlEngine,
  database: string,
  credentials: SqlCredentials,
  query: string,
  signal?: AbortSignal,
): Promise<SqlQueryResult> {
  const res = await apiClient.call<
    SqlQueryResult,
    SqlCredentials & { database: string; engine: SqlEngine; query: string }
  >(
    apiEndpointKeys.clouds.database.sql.query,
    requestOptions(cloud, service, {
      signal,
      body: { ...credentials, database, engine, query },
      timeout: SQL_DATA_TIMEOUT_MS,
    }),
    { cloud, service, id: serverId },
  );
  return res.data;
}

export async function queryLogs(
  cloud: CloudProvider,
  logGroupName: string,
  input: LogsInsightsQueryInput,
  signal?: AbortSignal,
): Promise<LogsInsightsQueryResult> {
  const res = await apiClient.call<LogsInsightsQueryResult, LogsInsightsQueryInput>(
    apiEndpointKeys.clouds.logs.query,
    requestOptions(cloud, "logs", { signal, body: input, timeout: LOGS_QUERY_TIMEOUT_MS }),
    { cloud, id: logGroupName },
  );
  return res.data;
}

/** Cross-log-group Insights query — same runtime call as queryLogs, but service-level (no single :id) so it can span multiple groups at once. */
export async function queryLogsAcrossGroups(
  cloud: CloudProvider,
  input: LogsInsightsQueryInput & { logGroupNames: string[] },
  signal?: AbortSignal,
): Promise<LogsInsightsQueryResult> {
  const res = await apiClient.call<LogsInsightsQueryResult, LogsInsightsQueryInput & { logGroupNames: string[] }>(
    apiEndpointKeys.clouds.logs.insightsQuery,
    requestOptions(cloud, "logs", { signal, body: input, timeout: LOGS_QUERY_TIMEOUT_MS }),
    { cloud },
  );
  return res.data;
}

export async function databaseInsights<T>(
  id: string,
  body: DatabaseInsightsRequest,
  signal?: AbortSignal,
): Promise<T> {
  const res = await apiClient.call<T, DatabaseInsightsRequest>(
    apiEndpointKeys.clouds.database.insights,
    requestOptions("aws", "database", { body, signal }),
    { cloud: "aws", id },
  );
  return res.data;
}

export type InsightsRange = { start: string; end: string };
export type InsightsFilter = { sqlId?: string; wait?: string };
type DatabaseInsightsRequest =
  | ({ action: "overview"; filter?: InsightsFilter } & InsightsRange)
  | ({ action: "dimensions"; group: "locks" | "plans"; filter?: InsightsFilter; nextToken?: string } & InsightsRange)
  | { action: "detail"; group: "sql" | "locks" | "plans"; key: string }
  | { action: "listReports"; nextToken?: string }
  | ({ action: "createReport" } & InsightsRange)
  | { action: "getReport"; reportId: string };

export async function listDatabaseSnapshots(
  cloud: CloudProvider,
  instanceIdentifier?: string,
  signal?: AbortSignal,
): Promise<DatabaseSnapshot[]> {
  const res = await apiClient.call<DatabaseSnapshot[]>(
    apiEndpointKeys.clouds.database.snapshots.list,
    requestOptions(cloud, "database", {
      signal,
      params: instanceIdentifier ? { instanceIdentifier } : undefined,
    }),
    { cloud },
  );
  return res.data;
}

export async function createDatabaseSnapshot(
  cloud: CloudProvider,
  input: CreateDatabaseSnapshotInput,
  signal?: AbortSignal,
): Promise<DatabaseSnapshot> {
  const res = await apiClient.call<DatabaseSnapshot, CreateDatabaseSnapshotInput>(
    apiEndpointKeys.clouds.database.snapshots.create,
    requestOptions(cloud, "database", { signal, body: input }),
    { cloud },
  );
  return res.data;
}

export async function deleteDatabaseSnapshot(
  cloud: CloudProvider,
  snapshotIdentifier: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.database.snapshots.delete,
    requestOptions(cloud, "database", { signal }),
    { cloud, id: snapshotIdentifier },
  );
}

export async function restoreDatabaseSnapshot(
  cloud: CloudProvider,
  snapshotIdentifier: string,
  input: RestoreDatabaseSnapshotInput,
  signal?: AbortSignal,
): Promise<CloudResource> {
  const res = await apiClient.call<CloudResource, RestoreDatabaseSnapshotInput>(
    apiEndpointKeys.clouds.database.snapshots.restore,
    requestOptions(cloud, "database", { signal, body: input }),
    { cloud, id: snapshotIdentifier },
  );
  return res.data;
}

export async function listDatabaseOrderableClasses(
  cloud: CloudProvider,
  engine?: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const res = await apiClient.call<string[]>(
    apiEndpointKeys.clouds.database.orderableClasses.list,
    requestOptions(cloud, "database", {
      signal,
      params: engine ? { engine } : undefined,
    }),
    { cloud },
  );
  return res.data;
}

export async function listKubernetesNodegroups(
  cloud: CloudProvider,
  clusterId: string,
  signal?: AbortSignal,
): Promise<KubernetesNodegroup[]> {
  const res = await apiClient.call<KubernetesNodegroup[]>(
    apiEndpointKeys.clouds.k8s.nodegroups.list,
    requestOptions(cloud, "k8s", {signal}),
    {cloud, id: clusterId},
  )
  return res.data
}

export async function createKubernetesNodegroup(
  cloud: CloudProvider,
  clusterId: string,
  input: CreateKubernetesNodegroupInput,
): Promise<KubernetesNodegroup> {
  const res = await apiClient.call<KubernetesNodegroup, CreateKubernetesNodegroupInput>(
    apiEndpointKeys.clouds.k8s.nodegroups.create,
    requestOptions(cloud, "k8s", {body: input}),
    {cloud, id: clusterId},
  )
  return res.data
}

export async function deleteKubernetesNodegroup(
  cloud: CloudProvider,
  clusterId: string,
  nodegroupId: string,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.k8s.nodegroups.delete,
    requestOptions(cloud, "k8s"),
    {cloud, id: clusterId, nodegroupId},
  )
}

export async function listKubernetesFargateProfiles(
  cloud: CloudProvider,
  clusterId: string,
  signal?: AbortSignal,
): Promise<KubernetesFargateProfile[]> {
  const res = await apiClient.call<KubernetesFargateProfile[]>(
    apiEndpointKeys.clouds.k8s.fargateProfiles.list,
    requestOptions(cloud, "k8s", {signal}),
    {cloud, id: clusterId},
  )
  return res.data
}

export async function createKubernetesFargateProfile(
  cloud: CloudProvider,
  clusterId: string,
  input: CreateKubernetesFargateProfileInput,
): Promise<KubernetesFargateProfile> {
  const res = await apiClient.call<KubernetesFargateProfile, CreateKubernetesFargateProfileInput>(
    apiEndpointKeys.clouds.k8s.fargateProfiles.create,
    requestOptions(cloud, "k8s", {body: input}),
    {cloud, id: clusterId},
  )
  return res.data
}

export async function deleteKubernetesFargateProfile(
  cloud: CloudProvider,
  clusterId: string,
  profileId: string,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.k8s.fargateProfiles.delete,
    requestOptions(cloud, "k8s"),
    {cloud, id: clusterId, profileId},
  )
}

export async function listAppConfigEnvironments(
  cloud: CloudProvider,
  applicationId: string,
  signal?: AbortSignal,
): Promise<AppConfigEnvironment[]> {
  const res = await apiClient.call<AppConfigEnvironment[]>(
    apiEndpointKeys.clouds.configuration.environments.list,
    requestOptions(cloud, "configuration", {signal}),
    {cloud, id: applicationId},
  );
  return res.data;
}

export async function createAppConfigEnvironment(
  cloud: CloudProvider,
  applicationId: string,
  values: Record<string, unknown>,
): Promise<AppConfigEnvironment> {
  const res = await apiClient.call<AppConfigEnvironment, Record<string, unknown>>(
    apiEndpointKeys.clouds.configuration.environments.create,
    requestOptions(cloud, "configuration", {body: values}),
    {cloud, id: applicationId},
  );
  return res.data;
}

export async function deleteAppConfigEnvironment(
  cloud: CloudProvider,
  applicationId: string,
  environmentId: string,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.configuration.environments.delete,
    requestOptions(cloud, "configuration"),
    {cloud, id: applicationId, environmentId},
  );
}

export async function listAppConfigConfigurationProfiles(
  cloud: CloudProvider,
  applicationId: string,
  signal?: AbortSignal,
): Promise<AppConfigConfigurationProfile[]> {
  const res = await apiClient.call<AppConfigConfigurationProfile[]>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.list,
    requestOptions(cloud, "configuration", {signal}),
    {cloud, id: applicationId},
  );
  return res.data;
}

export async function createAppConfigConfigurationProfile(
  cloud: CloudProvider,
  applicationId: string,
  values: Record<string, unknown>,
): Promise<AppConfigConfigurationProfile> {
  const res = await apiClient.call<AppConfigConfigurationProfile, Record<string, unknown>>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.create,
    requestOptions(cloud, "configuration", {body: values}),
    {cloud, id: applicationId},
  );
  return res.data;
}

export async function deleteAppConfigConfigurationProfile(
  cloud: CloudProvider,
  applicationId: string,
  profileId: string,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.delete,
    requestOptions(cloud, "configuration"),
    {cloud, id: applicationId, profileId},
  );
}

export async function listAppConfigHostedConfigurationVersions(
  cloud: CloudProvider,
  applicationId: string,
  profileId: string,
  signal?: AbortSignal,
): Promise<AppConfigHostedConfigurationVersion[]> {
  const res = await apiClient.call<AppConfigHostedConfigurationVersion[]>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.hostedVersions.list,
    requestOptions(cloud, "configuration", {signal}),
    {cloud, id: applicationId, profileId},
  );
  return res.data;
}

export async function getAppConfigHostedConfigurationVersion(
  cloud: CloudProvider,
  applicationId: string,
  profileId: string,
  versionNumber: number,
  signal?: AbortSignal,
): Promise<AppConfigHostedConfigurationVersion> {
  const res = await apiClient.call<AppConfigHostedConfigurationVersion>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.hostedVersions.get,
    requestOptions(cloud, "configuration", {signal}),
    {cloud, id: applicationId, profileId, versionNumber: String(versionNumber)},
  );
  return res.data;
}

export async function createAppConfigHostedConfigurationVersion(
  cloud: CloudProvider,
  applicationId: string,
  profileId: string,
  values: Record<string, unknown>,
): Promise<AppConfigHostedConfigurationVersion> {
  const res = await apiClient.call<AppConfigHostedConfigurationVersion, Record<string, unknown>>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.hostedVersions.create,
    requestOptions(cloud, "configuration", {body: values}),
    {cloud, id: applicationId, profileId},
  );
  return res.data;
}

export async function deleteAppConfigHostedConfigurationVersion(
  cloud: CloudProvider,
  applicationId: string,
  profileId: string,
  versionNumber: number,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.configuration.configurationProfiles.hostedVersions.delete,
    requestOptions(cloud, "configuration"),
    {cloud, id: applicationId, profileId, versionNumber: String(versionNumber)},
  );
}

export async function listAppConfigDeploymentStrategies(
  cloud: CloudProvider,
  signal?: AbortSignal,
): Promise<AppConfigDeploymentStrategy[]> {
  const res = await apiClient.call<AppConfigDeploymentStrategy[]>(
    apiEndpointKeys.clouds.configuration.deploymentStrategies.list,
    requestOptions(cloud, "configuration", {signal}),
    {cloud},
  );
  return res.data;
}

export async function createAppConfigDeploymentStrategy(
  cloud: CloudProvider,
  values: Record<string, unknown>,
): Promise<AppConfigDeploymentStrategy> {
  const res = await apiClient.call<AppConfigDeploymentStrategy, Record<string, unknown>>(
    apiEndpointKeys.clouds.configuration.deploymentStrategies.create,
    requestOptions(cloud, "configuration", {body: values}),
    {cloud},
  );
  return res.data;
}

export async function deleteAppConfigDeploymentStrategy(
  cloud: CloudProvider,
  strategyId: string,
): Promise<void> {
  await apiClient.call<void>(
    apiEndpointKeys.clouds.configuration.deploymentStrategies.delete,
    requestOptions(cloud, "configuration"),
    {cloud, strategyId},
  );
}

export async function startAppConfigDeployment(
  cloud: CloudProvider,
  applicationId: string,
  environmentId: string,
  values: Record<string, unknown>,
): Promise<AppConfigDeployment> {
  const res = await apiClient.call<AppConfigDeployment, Record<string, unknown>>(
    apiEndpointKeys.clouds.configuration.environments.deployments.start,
    requestOptions(cloud, "configuration", {body: values}),
    {cloud, id: applicationId, environmentId},
  );
  return res.data;
}

export async function getAppConfigDeployment(
  cloud: CloudProvider,
  applicationId: string,
  environmentId: string,
  deploymentNumber: number,
  signal?: AbortSignal,
): Promise<AppConfigDeployment> {
  const res = await apiClient.call<AppConfigDeployment>(
    apiEndpointKeys.clouds.configuration.environments.deployments.get,
    requestOptions(cloud, "configuration", {signal}),
    {cloud, id: applicationId, environmentId, deploymentNumber: String(deploymentNumber)},
  );
  return res.data;
}

export async function listLambdaTriggers(
  cloud: CloudProvider,
  functionName: string,
  signal?: AbortSignal,
): Promise<LambdaTrigger[]> {
  const res = await apiClient.call<LambdaTrigger[]>(
    apiEndpointKeys.clouds.serverless.triggers.list,
    requestOptions(cloud, "serverless", { signal }),
    { cloud, id: functionName },
  );
  return res.data;
}

export async function createLambdaTrigger(
  cloud: CloudProvider,
  functionName: string,
  input: CreateLambdaTriggerInput,
): Promise<LambdaTrigger> {
  const res = await apiClient.call<LambdaTrigger, CreateLambdaTriggerInput>(
    apiEndpointKeys.clouds.serverless.triggers.create,
    requestOptions(cloud, "serverless", { body: input }),
    { cloud, id: functionName },
  );
  return res.data;
}

export async function deleteLambdaTrigger(
  cloud: CloudProvider,
  functionName: string,
  triggerId: string,
  options?: DeleteLambdaTriggerOptions,
): Promise<void> {
  await apiClient.call(
    apiEndpointKeys.clouds.serverless.triggers.delete,
    requestOptions(cloud, "serverless", {
      params: {
        type: options?.type,
        bucket: options?.bucket,
      },
    }),
    { cloud, id: functionName, triggerId },
  );
}


function requestOptions<TBody = unknown>(
  cloud: CloudProvider,
  service: string,
  options: {
    signal?: AbortSignal;
    params?: Record<string, string | number | boolean | undefined>;
    body?: TBody;
    rawBody?: BodyInit;
    headers?: HeadersInit;
    /** Overrides the client default; needed for calls that can legitimately run long. */
    timeout?: number;
  } = {},
) {
  return {
    ...options,
    telemetry: { provider: cloud, service },
  };
}

function storagePathParams(
  cloud: CloudProvider,
  resourceId: string,
): CloudPathParams {
  return { cloud, id: resourceId };
}

function databasePathParams(
  cloud: CloudProvider,
  databaseId: string,
): CloudPathParams {
  return { cloud, id: databaseId };
}
