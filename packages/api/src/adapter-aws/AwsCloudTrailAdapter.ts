import {
    CreateTrailCommand,
    DeleteTrailCommand,
    DescribeTrailsCommand,
    GetEventSelectorsCommand,
    GetTrailCommand,
    GetTrailStatusCommand,
    LookupEventsCommand,
    type AdvancedEventSelector,
    type CloudTrailClient,
    type Event,
    type EventSelector,
    type GetTrailStatusResponse,
    type Trail,
} from '@aws-sdk/client-cloudtrail'
import {resolveRegion} from '../aws'
import {
    AWS_CLOUDTRAIL_BUCKET_NAME_MESSAGE,
    AWS_CLOUDTRAIL_BUCKET_NAME_PATTERN,
    AWS_CLOUDTRAIL_KINDS,
    AWS_CLOUDTRAIL_TRAIL_NAME_MESSAGE,
    AWS_CLOUDTRAIL_TRAIL_NAME_PATTERN,
    awsCloudTrailSchema,
    type AwsCloudTrailKind,
} from '../cloud-spi/cloudtrailSchema'
import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {mapWithLimit} from '../concurrency'
import {regionFromArn} from './arnRegion'

/**
 * CloudTrail through Floci core, which serves the JSON 1.1 CloudTrail target.
 * Every call here is one the floci/floci CloudTrail service documents:
 *
 *   DescribeTrails, GetTrail, CreateTrail, DeleteTrail
 *   GetTrailStatus, GetEventSelectors, LookupEvents
 *
 * A trail's id is its ARN, which every trail call takes in place of the name.
 * An event's id is `event:` and its EventId. Trails are listed with
 * `includeShadowTrails: false`, so a multi-Region trail is listed in its home
 * Region only, the one Region where AWS lets it be deleted.
 *
 * The event history is read newest first, four pages of 50, so the list holds
 * the newest 200 events, and an event row says the list is incomplete when
 * LookupEvents still has a page to give. Floci keeps that history in memory and
 * records IAM and STS calls, S3 bucket calls and the Secrets Manager
 * `PutSecretValue` and `UpdateSecret` writes there, not CloudTrail's own
 * CreateTrail and DeleteTrail. Events are history: they cannot be deleted.
 */

const EVENT_PREFIX = 'event:'
/** LookupEvents answers at most 50 events a page. */
const EVENT_PAGE_SIZE = 50
const EVENT_PAGES = 4
const EVENT_WINDOW = EVENT_PAGE_SIZE * EVENT_PAGES
const STATUS_CONCURRENCY = 8
const TRAIL_NAME = new RegExp(AWS_CLOUDTRAIL_TRAIL_NAME_PATTERN)
const BUCKET_NAME = new RegExp(AWS_CLOUDTRAIL_BUCKET_NAME_PATTERN)

const EVENT_DELETE_REASON = 'Events are a record of past calls: they cannot be deleted.'
const INCOMPLETE_HISTORY = `Only the newest ${EVENT_WINDOW} events of the event history are listed.`

export class AwsCloudTrailAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'cloudtrail' as const

    constructor(
        private readonly client: CloudTrailClient,
        private readonly region: string = resolveRegion(),
    ) {}

    schema(): ServiceSchema {
        return awsCloudTrailSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = optionalKind(query.filters?.kind)
        const [trails, events] = await Promise.all([
            kind === 'events' ? [] : this.listTrails(),
            kind === 'trails' ? [] : this.listEvents(),
        ])
        const resources = [...trails, ...events]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        return id.startsWith(EVENT_PREFIX) ? this.getEvent(id.slice(EVENT_PREFIX.length)) : this.getTrail(id)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = trailName(input.values.name)
        const bucket = bucketName(input.values.s3BucketName)
        const created = await this.client.send(new CreateTrailCommand({Name: name, S3BucketName: bucket}))
        if (!created.TrailARN) throw new RuntimeError('CloudTrail did not return the created trail')
        return trailResource({...created, Name: created.Name ?? name, S3BucketName: created.S3BucketName ?? bucket}, null, this.region)
    }

    async delete(id: string): Promise<void> {
        if (id.startsWith(EVENT_PREFIX)) throw new NotSupportedError(EVENT_DELETE_REASON)
        await this.client.send(new DeleteTrailCommand({Name: id}))
    }

    async health(): Promise<void> {
        await this.client.send(new DescribeTrailsCommand({includeShadowTrails: false}))
    }

    private async listTrails(): Promise<CloudResource[]> {
        const response = await this.client.send(new DescribeTrailsCommand({includeShadowTrails: false}))
        const rows = await mapWithLimit(response.trailList ?? [], STATUS_CONCURRENCY, async (trail) => {
            const status = await this.statusOf(trail)
            return status === undefined ? null : trailResource(trail, status, this.region)
        })
        return rows.filter((row): row is CloudResource => row !== null)
    }

    /** The trail's logging status, or undefined when the trail was deleted after it was listed. */
    private async statusOf(trail: Trail): Promise<GetTrailStatusResponse | undefined> {
        try {
            return await this.client.send(new GetTrailStatusCommand({Name: trail.TrailARN ?? trail.Name}))
        } catch (error) {
            if (isNotFound(error)) return undefined
            throw error
        }
    }

    /** The newest events, newest first, as the loop of the CloudWatch Logs adapter reads its pages. */
    private async listEvents(): Promise<CloudResource[]> {
        const events: Event[] = []
        let nextToken: string | undefined
        let page = 0
        do {
            const response = await this.client.send(new LookupEventsCommand({MaxResults: EVENT_PAGE_SIZE, NextToken: nextToken}))
            events.push(...(response.Events ?? []))
            nextToken = response.NextToken
            page += 1
        } while (nextToken && page < EVENT_PAGES)
        const incomplete = Boolean(nextToken)
        return events.map((event) => eventResource(event, this.region, {incomplete}))
    }

    private async getEvent(eventId: string): Promise<CloudResource | null> {
        if (!eventId) return null
        const response = await this.client.send(new LookupEventsCommand({
            LookupAttributes: [{AttributeKey: 'EventId', AttributeValue: eventId}],
            MaxResults: 1,
        }))
        const event = (response.Events ?? []).find((candidate) => candidate.EventId === eventId)
        return event ? eventResource(event, this.region, {includeRecord: true}) : null
    }

    private async getTrail(id: string): Promise<CloudResource | null> {
        let trail: Trail | undefined
        try {
            trail = (await this.client.send(new GetTrailCommand({Name: id}))).Trail
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        if (!trail) return null
        const name = trail.TrailARN ?? id
        const [status, selectors] = await Promise.all([
            this.client.send(new GetTrailStatusCommand({Name: name})),
            this.client.send(new GetEventSelectorsCommand({TrailName: name})),
        ])
        const resource = trailResource(trail, status, this.region)
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                eventSelectors: (selectors.EventSelectors ?? []).map(eventSelectorView),
                advancedEventSelectors: (selectors.AdvancedEventSelectors ?? []).map(advancedEventSelectorView),
            },
        }
    }
}

function trailResource(trail: Trail, status: GetTrailStatusResponse | null, clientRegion: string): CloudResource {
    const arn = trail.TrailARN ?? ''
    const name = trail.Name ?? ''
    return {
        id: arn || name,
        name,
        cloud: 'aws',
        service: 'cloudtrail',
        type: 'trail',
        region: trail.HomeRegion ?? regionFromArn(arn) ?? clientRegion,
        createdAt: null,
        status: status ? (status.IsLogging ? 'Logging' : 'Not logging') : null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            s3BucketName: trail.S3BucketName ?? null,
            s3KeyPrefix: trail.S3KeyPrefix ?? null,
            snsTopicArn: trail.SnsTopicARN ?? null,
            homeRegion: trail.HomeRegion ?? regionFromArn(arn),
            isMultiRegionTrail: trail.IsMultiRegionTrail ?? null,
            includeGlobalServiceEvents: trail.IncludeGlobalServiceEvents ?? null,
            logFileValidationEnabled: trail.LogFileValidationEnabled ?? null,
            isOrganizationTrail: trail.IsOrganizationTrail ?? null,
            hasCustomEventSelectors: trail.HasCustomEventSelectors ?? null,
            hasInsightSelectors: trail.HasInsightSelectors ?? null,
            kmsKeyId: trail.KmsKeyId ?? null,
            cloudWatchLogsLogGroupArn: trail.CloudWatchLogsLogGroupArn ?? null,
            isLogging: status?.IsLogging ?? null,
            startLoggingTime: status?.StartLoggingTime?.toISOString() ?? null,
            stopLoggingTime: status?.StopLoggingTime?.toISOString() ?? null,
            latestDeliveryTime: status?.LatestDeliveryTime?.toISOString() ?? null,
            latestDeliveryError: status?.LatestDeliveryError ?? null,
        },
    }
}

function eventResource(
    event: Event,
    region: string,
    options: {incomplete?: boolean; includeRecord?: boolean} = {},
): CloudResource {
    const eventId = event.EventId ?? ''
    return {
        id: `${EVENT_PREFIX}${eventId}`,
        name: event.EventName || eventId,
        cloud: 'aws',
        service: 'cloudtrail',
        type: 'event',
        region,
        createdAt: event.EventTime?.toISOString() ?? null,
        status: null,
        unavailableActions: {delete: EVENT_DELETE_REASON},
        ...(options.incomplete ? {incompleteListing: INCOMPLETE_HISTORY} : {}),
        metadata: {
            provider: 'aws',
            eventId: eventId || null,
            eventSource: event.EventSource || null,
            username: event.Username || null,
            accessKeyId: event.AccessKeyId || null,
            readOnly: event.ReadOnly === 'true' ? true : event.ReadOnly === 'false' ? false : null,
            resources: (event.Resources ?? []).map((resource) => ({
                type: resource.ResourceType ?? null,
                name: resource.ResourceName ?? null,
            })),
            ...(options.includeRecord ? {record: recordView(event.CloudTrailEvent)} : {}),
        },
    }
}

function eventSelectorView(selector: EventSelector) {
    return {
        readWriteType: selector.ReadWriteType ?? null,
        includeManagementEvents: selector.IncludeManagementEvents ?? null,
        excludeManagementEventSources: selector.ExcludeManagementEventSources ?? [],
        dataResources: (selector.DataResources ?? []).map((resource) => ({
            type: resource.Type ?? null,
            values: resource.Values ?? [],
        })),
    }
}

/** A field selector with the operators it sets. Floci sends every operator, the unset ones as empty lists. */
function advancedEventSelectorView(selector: AdvancedEventSelector) {
    return {
        name: selector.Name ?? null,
        fieldSelectors: (selector.FieldSelectors ?? []).map((field) => ({
            field: field.Field ?? null,
            ...operator('equals', field.Equals),
            ...operator('startsWith', field.StartsWith),
            ...operator('endsWith', field.EndsWith),
            ...operator('notEquals', field.NotEquals),
            ...operator('notStartsWith', field.NotStartsWith),
            ...operator('notEndsWith', field.NotEndsWith),
        })),
    }
}

function operator(name: string, values: string[] | undefined): Record<string, string[]> {
    return values && values.length > 0 ? {[name]: values} : {}
}

/** The record as a trail delivers it, parsed, or as sent when it does not parse. */
function recordView(record: string | undefined): unknown {
    if (!record) return null
    try {
        return JSON.parse(record)
    } catch {
        return record
    }
}

function optionalKind(value: unknown): AwsCloudTrailKind | null {
    if (value === undefined || value === null || value === '') return null
    if (typeof value === 'string' && (AWS_CLOUDTRAIL_KINDS as readonly string[]).includes(value)) {
        return value as AwsCloudTrailKind
    }
    throw new ValidationError(`kind must be one of ${AWS_CLOUDTRAIL_KINDS.join(', ')}`)
}

function requiredString(value: unknown, field: string): string {
    if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new ValidationError(`${field} must be a string`)
    }
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) throw new ValidationError(`${field} is required`)
    return text
}

function trailName(value: unknown): string {
    const name = requiredString(value, 'name')
    if (name.length < 3 || name.length > 128 || !TRAIL_NAME.test(name)) {
        throw new ValidationError(AWS_CLOUDTRAIL_TRAIL_NAME_MESSAGE)
    }
    return name
}

function bucketName(value: unknown): string {
    const bucket = requiredString(value, 's3BucketName')
    if (!BUCKET_NAME.test(bucket)) throw new ValidationError(AWS_CLOUDTRAIL_BUCKET_NAME_MESSAGE)
    return bucket
}

function matches(resource: CloudResource, search: string): boolean {
    const metadata = resource.metadata
    const resourceNames = ((metadata.resources as {name: string | null}[] | undefined) ?? []).map((item) => item.name)
    return [resource.name, metadata.arn, metadata.s3BucketName, metadata.eventSource, metadata.username, metadata.eventId, ...resourceNames]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** CloudTrail answers a missing trail with TrailNotFoundException and status 400. */
function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'TrailNotFoundException' || value.$metadata?.httpStatusCode === 404
}
