import {describe, expect, test} from 'bun:test'
import {
    CloudTrailServiceException,
    CreateTrailCommand,
    DeleteTrailCommand,
    DescribeTrailsCommand,
    GetEventSelectorsCommand,
    GetTrailCommand,
    GetTrailStatusCommand,
    LookupEventsCommand,
    TrailAlreadyExistsException,
    TrailNotFoundException,
    type CloudTrailClient,
    type Event,
} from '@aws-sdk/client-cloudtrail'
import {AwsCloudTrailAdapter} from './AwsCloudTrailAdapter'
import {mapAwsSdkError} from './awsErrors'
import {awsCloudTrailSchema} from '../cloud-spi/cloudtrailSchema'
import {NotSupportedError, RuntimeError, ValidationError, toHttpError} from '../cloud-spi/errors'
import {awsStorageSchema} from '../cloud-spi/storageSchema'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsCloudTrailAdapter({send} as unknown as CloudTrailClient, 'us-east-1')
}

/** Records every command the adapter sends, answering each with the handler. */
function recording(handler: SendHandler = async () => ({})) {
    const sent: unknown[] = []
    const adapter = createAdapter(async (command) => {
        sent.push(command)
        return handler(command)
    })
    return {adapter, sent}
}

/** Floci answers a missing trail with TrailNotFoundException and status 400. */
function trailNotFound(name: string) {
    return new TrailNotFoundException({message: `Unknown trail: ${name}`, $metadata: {httpStatusCode: 400}})
}

/** Floci's IAM enforcement denies a JSON 1.1 request with 403 AccessDeniedException, which the model does not declare. */
function denied(action: string) {
    return new CloudTrailServiceException({
        name: 'AccessDeniedException',
        $fault: 'client',
        $metadata: {httpStatusCode: 403},
        message: `User: arn:aws:iam::000000000000:user/reader is not authorized to perform: cloudtrail:${action}`,
    })
}

const TRAIL_ARN = 'arn:aws:cloudtrail:us-east-1:000000000000:trail/audit-trail'
const OTHER_ARN = 'arn:aws:cloudtrail:us-east-1:000000000000:trail/second-trail'

/** A trail as Floci's DescribeTrails answers for it. */
const TRAIL = {
    Name: 'audit-trail',
    TrailARN: TRAIL_ARN,
    S3BucketName: 'audit-logs',
    IncludeGlobalServiceEvents: true,
    IsMultiRegionTrail: false,
    HomeRegion: 'us-east-1',
    LogFileValidationEnabled: false,
    HasCustomEventSelectors: false,
    HasInsightSelectors: false,
    IsOrganizationTrail: false,
}

function event(id: string, name: string, overrides: Partial<Event> = {}): Event {
    return {
        EventId: id,
        EventName: name,
        ReadOnly: 'false',
        AccessKeyId: 'test',
        EventTime: new Date('2026-12-30T16:00:00Z'),
        EventSource: 's3.amazonaws.com',
        Username: '',
        Resources: [],
        CloudTrailEvent: JSON.stringify({eventID: id, eventName: name, eventSource: 's3.amazonaws.com'}),
        ...overrides,
    }
}

const BUCKET_EVENT = event('4d0b4a3c-0000-4000-8000-000000000001', 'CreateBucket', {
    EventTime: new Date('2026-12-30T16:05:00Z'),
})
const IAM_EVENT = event('4d0b4a3c-0000-4000-8000-000000000002', 'CreateUser', {
    EventTime: new Date('2026-12-30T16:04:00Z'),
    EventSource: 'iam.amazonaws.com',
    Username: 'Admin',
})

/** Answers every command of a list with one trail logging and two events. */
const listHandler: SendHandler = async (command) => {
    if (command instanceof DescribeTrailsCommand) return {trailList: [TRAIL]}
    if (command instanceof GetTrailStatusCommand) return {IsLogging: true, StartLoggingTime: new Date('2026-12-30T15:00:00Z')}
    if (command instanceof LookupEventsCommand) return {Events: [BUCKET_EVENT, IAM_EVENT]}
    return {}
}

describe('AwsCloudTrailAdapter list', () => {
    test('is empty when there are no trails and no recorded events', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
    })

    test('lists the trails of the Region without shadow trails, each with its logging status', async () => {
        const {adapter, sent} = recording(async (command) => {
            if (command instanceof DescribeTrailsCommand) return {trailList: [TRAIL, {...TRAIL, Name: 'second-trail', TrailARN: OTHER_ARN}]}
            if (command instanceof GetTrailStatusCommand) {
                return command.input.Name === TRAIL_ARN
                    ? {IsLogging: true, StartLoggingTime: new Date('2026-12-30T15:00:00Z')}
                    : {IsLogging: false}
            }
            return {}
        })

        const resources = await adapter.list({filters: {kind: 'trails'}})

        const describe = sent.find((command) => command instanceof DescribeTrailsCommand) as DescribeTrailsCommand
        expect(describe.input).toEqual({includeShadowTrails: false})
        const statusReads = sent.filter((command) => command instanceof GetTrailStatusCommand) as GetTrailStatusCommand[]
        expect(statusReads.map((command) => command.input.Name)).toEqual([TRAIL_ARN, OTHER_ARN])
        expect(resources.map(({id, name, type, status, region}) => ({id, name, type, status, region}))).toEqual([
            {id: TRAIL_ARN, name: 'audit-trail', type: 'trail', status: 'Logging', region: 'us-east-1'},
            {id: OTHER_ARN, name: 'second-trail', type: 'trail', status: 'Not logging', region: 'us-east-1'},
        ])
        expect(resources[0]!.metadata).toMatchObject({
            arn: TRAIL_ARN,
            s3BucketName: 'audit-logs',
            homeRegion: 'us-east-1',
            isMultiRegionTrail: false,
            isLogging: true,
            startLoggingTime: '2026-12-30T15:00:00.000Z',
        })
        expect(resources[0]!.unavailableActions).toBeUndefined()
    })

    test('leaves out a trail deleted between DescribeTrails and GetTrailStatus', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeTrailsCommand) return {trailList: [TRAIL, {...TRAIL, Name: 'second-trail', TrailARN: OTHER_ARN}]}
            if (command instanceof GetTrailStatusCommand) {
                if (command.input.Name === OTHER_ARN) throw trailNotFound(OTHER_ARN)
                return {IsLogging: false}
            }
            return {}
        })

        expect((await adapter.list({filters: {kind: 'trails'}})).map((resource) => resource.id)).toEqual([TRAIL_ARN])
    })

    test('fails the list when a status read is denied, rather than showing a trail with no status', async () => {
        const denial = denied('GetTrailStatus')
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeTrailsCommand) return {trailList: [TRAIL]}
            if (command instanceof GetTrailStatusCommand) throw denial
            return {}
        })

        const failure = await adapter.list().catch((error: unknown) => error)

        expect(failure).toBe(denial)
        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({status: 403, body: {code: 'access_denied'}})
    })

    test('lists the recorded events newest first as read-only rows after the trails', async () => {
        const resources = await createAdapter(listHandler).list()

        expect(resources.map(({id, name, type}) => ({id, name, type}))).toEqual([
            {id: TRAIL_ARN, name: 'audit-trail', type: 'trail'},
            {id: `event:${BUCKET_EVENT.EventId}`, name: 'CreateBucket', type: 'event'},
            {id: `event:${IAM_EVENT.EventId}`, name: 'CreateUser', type: 'event'},
        ])
        const [, bucket, user] = resources
        expect(bucket).toMatchObject({
            region: 'us-east-1',
            createdAt: '2026-12-30T16:05:00.000Z',
            status: null,
            unavailableActions: {delete: 'Events are a record of past calls: they cannot be deleted.'},
            metadata: {
                eventId: BUCKET_EVENT.EventId,
                eventSource: 's3.amazonaws.com',
                username: null,
                accessKeyId: 'test',
                readOnly: false,
                resources: [],
            },
        })
        expect(bucket!.metadata.record).toBeUndefined()
        expect(bucket!.incompleteListing).toBeUndefined()
        expect(user!.metadata).toMatchObject({eventSource: 'iam.amazonaws.com', username: 'Admin'})
    })

    test('reads the event history in pages of 50 and stops at the page without a token', async () => {
        const {adapter, sent} = recording(async (command) => {
            if (!(command instanceof LookupEventsCommand)) return {}
            if (!command.input.NextToken) return {Events: [BUCKET_EVENT], NextToken: 'page-2'}
            return {Events: [IAM_EVENT]}
        })

        const resources = await adapter.list({filters: {kind: 'events'}})

        const lookups = sent.filter((command) => command instanceof LookupEventsCommand) as LookupEventsCommand[]
        expect(lookups.map((command) => command.input)).toEqual([
            {MaxResults: 50, NextToken: undefined},
            {MaxResults: 50, NextToken: 'page-2'},
        ])
        expect(resources.map((resource) => resource.name)).toEqual(['CreateBucket', 'CreateUser'])
        expect(resources.every((resource) => resource.incompleteListing === undefined)).toBe(true)
    })

    test('lists at most the newest 200 events and marks no row incomplete, for a history of 0, 200 or 201 events', async () => {
        // The 200-event window is chosen, not a read that failed, so no row carries incompleteListing.
        const cases = [
            {count: 0, tokens: [undefined], rows: 0},
            {count: 200, tokens: [undefined, '50', '100', '150'], rows: 200},
            {count: 201, tokens: [undefined, '50', '100', '150'], rows: 200},
        ]
        for (const {count, tokens, rows} of cases) {
            // Newest first, 50 a page, and a token while events remain, as Floci pages the history.
            const history = Array.from({length: count}, (_, index) => event(`id-${index}`, 'ListBuckets'))
            const {adapter, sent} = recording(async (command) => {
                if (!(command instanceof LookupEventsCommand)) return {}
                const start = Number(command.input.NextToken ?? 0)
                const end = start + 50
                return {Events: history.slice(start, end), ...(end < count ? {NextToken: String(end)} : {})}
            })

            const resources = await adapter.list({filters: {kind: 'events'}})

            const lookups = sent.filter((command) => command instanceof LookupEventsCommand) as LookupEventsCommand[]
            expect({count, tokens: lookups.map((command) => command.input.NextToken)}).toEqual({count, tokens})
            expect({count, ids: resources.map((resource) => resource.id)}).toEqual({
                count,
                ids: Array.from({length: rows}, (_, index) => `event:id-${index}`),
            })
            expect({count, marked: resources.filter((resource) => 'incompleteListing' in resource).length}).toEqual({count, marked: 0})
        }
    })

    test('the trails kind reads no event history, and the events kind reads no trails', async () => {
        const trailsOnly = recording(listHandler)
        expect((await trailsOnly.adapter.list({filters: {kind: 'trails'}})).map((resource) => resource.type)).toEqual(['trail'])
        expect(trailsOnly.sent.some((command) => command instanceof LookupEventsCommand)).toBe(false)

        const eventsOnly = recording(listHandler)
        expect((await eventsOnly.adapter.list({filters: {kind: 'events'}})).map((resource) => resource.type)).toEqual(['event', 'event'])
        expect(eventsOnly.sent.some((command) => command instanceof DescribeTrailsCommand)).toBe(false)
        expect(eventsOnly.sent.some((command) => command instanceof GetTrailStatusCommand)).toBe(false)
    })

    test('refuses an unknown kind before any request', async () => {
        const {adapter, sent} = recording(listHandler)

        await expect(adapter.list({filters: {kind: 'insights'}})).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toEqual([])
    })

    test('search matches part of a trail or event field in any case, over the events read', async () => {
        const adapter = createAdapter(listHandler)

        expect((await adapter.list({search: 'AUDIT-LOGS'})).map((resource) => resource.name)).toEqual(['audit-trail'])
        expect((await adapter.list({search: 'bucket'})).map((resource) => resource.name)).toEqual(['CreateBucket'])
        expect((await adapter.list({search: 'IAM.amazonaws'})).map((resource) => resource.name)).toEqual(['CreateUser'])
        expect((await adapter.list({search: 'admin'})).map((resource) => resource.name)).toEqual(['CreateUser'])
        expect((await adapter.list({search: '000000000002'})).map((resource) => resource.name)).toEqual(['CreateUser'])
        expect((await adapter.list({search: 'trail/audit'})).map((resource) => resource.name)).toEqual(['audit-trail'])
        expect(await adapter.list({search: 'nothing-like-it'})).toEqual([])
    })

    test('search also matches the names of the resources an event names', async () => {
        const policy = event('4d0b4a3c-0000-4000-8000-000000000003', 'PutBucketPolicy', {
            Resources: [{ResourceType: 'AWS::S3::Bucket', ResourceName: 'Audit-Source'}],
        })
        const adapter = createAdapter(async (command) => {
            if (command instanceof LookupEventsCommand) return {Events: [policy, BUCKET_EVENT]}
            return {}
        })

        const resources = await adapter.list({search: 'audit-source', filters: {kind: 'events'}})

        expect(resources.map((resource) => resource.name)).toEqual(['PutBucketPolicy'])
        expect(resources[0]!.metadata.resources).toEqual([{type: 'AWS::S3::Bucket', name: 'Audit-Source'}])
    })

    test('search sends no lookup attribute: it filters the window it read', async () => {
        const {adapter, sent} = recording(listHandler)

        await adapter.list({search: 'CreateBucket', filters: {kind: 'events'}})

        const lookups = sent.filter((command) => command instanceof LookupEventsCommand) as LookupEventsCommand[]
        expect(lookups.map((command) => command.input.LookupAttributes)).toEqual([undefined])
    })
})

describe('AwsCloudTrailAdapter get', () => {
    test('inspects a trail with its logging status and event selectors', async () => {
        const {adapter, sent} = recording(async (command) => {
            if (command instanceof GetTrailCommand) return {Trail: {...TRAIL, HasCustomEventSelectors: true}}
            if (command instanceof GetTrailStatusCommand) {
                return {
                    IsLogging: true,
                    StartLoggingTime: new Date('2026-12-30T15:00:00Z'),
                    LatestDeliveryTime: new Date('2026-12-30T15:01:00Z'),
                }
            }
            if (command instanceof GetEventSelectorsCommand) {
                return {
                    TrailARN: TRAIL_ARN,
                    EventSelectors: [{
                        ReadWriteType: 'All',
                        IncludeManagementEvents: true,
                        DataResources: [{Type: 'AWS::S3::Object', Values: ['arn:aws:s3:::audit-source/']}],
                    }],
                }
            }
            return {}
        })

        const trail = await adapter.get(TRAIL_ARN)

        expect((sent[0] as GetTrailCommand).input).toEqual({Name: TRAIL_ARN})
        expect((sent.find((command) => command instanceof GetTrailStatusCommand) as GetTrailStatusCommand).input).toEqual({Name: TRAIL_ARN})
        expect((sent.find((command) => command instanceof GetEventSelectorsCommand) as GetEventSelectorsCommand).input).toEqual({TrailName: TRAIL_ARN})
        expect(trail).toMatchObject({
            id: TRAIL_ARN,
            name: 'audit-trail',
            type: 'trail',
            status: 'Logging',
            metadata: {
                isLogging: true,
                startLoggingTime: '2026-12-30T15:00:00.000Z',
                latestDeliveryTime: '2026-12-30T15:01:00.000Z',
                latestDeliveryError: null,
                hasCustomEventSelectors: true,
                eventSelectors: [{
                    readWriteType: 'All',
                    includeManagementEvents: true,
                    excludeManagementEventSources: [],
                    dataResources: [{type: 'AWS::S3::Object', values: ['arn:aws:s3:::audit-source/']}],
                }],
                advancedEventSelectors: [],
            },
        })
    })

    test('inspects a trail with advanced event selectors and one that is not logging', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetTrailCommand) return {Trail: TRAIL}
            if (command instanceof GetTrailStatusCommand) return {IsLogging: false, StopLoggingTime: new Date('2026-12-30T15:30:00Z')}
            if (command instanceof GetEventSelectorsCommand) {
                // Floci sends every operator of a field selector, the ones it does not set as empty lists.
                const unset = {Equals: [], StartsWith: [], EndsWith: [], NotEquals: [], NotStartsWith: [], NotEndsWith: []}
                return {
                    AdvancedEventSelectors: [{
                        Name: 'S3 writes',
                        FieldSelectors: [
                            {...unset, Field: 'eventCategory', Equals: ['Data']},
                            {...unset, Field: 'resources.ARN', StartsWith: ['arn:aws:s3:::audit-source/'], NotEndsWith: ['.tmp']},
                            {Field: 'readOnly', Equals: ['false']},
                        ],
                    }],
                }
            }
            return {}
        })

        const trail = await adapter.get(TRAIL_ARN)

        expect(trail?.status).toBe('Not logging')
        expect(trail?.metadata).toMatchObject({
            isLogging: false,
            stopLoggingTime: '2026-12-30T15:30:00.000Z',
            eventSelectors: [],
            advancedEventSelectors: [{
                name: 'S3 writes',
                fieldSelectors: [
                    {field: 'eventCategory', equals: ['Data']},
                    {field: 'resources.ARN', startsWith: ['arn:aws:s3:::audit-source/'], notEndsWith: ['.tmp']},
                    {field: 'readOnly', equals: ['false']},
                ],
            }],
        })
        // Only the operators a field selector sets are shown.
        expect(trail?.metadata.advancedEventSelectors).toEqual([{
            name: 'S3 writes',
            fieldSelectors: [
                {field: 'eventCategory', equals: ['Data']},
                {field: 'resources.ARN', startsWith: ['arn:aws:s3:::audit-source/'], notEndsWith: ['.tmp']},
                {field: 'readOnly', equals: ['false']},
            ],
        }])
    })

    test('a missing trail is none, whether it answers TrailNotFoundException or an untyped 404', async () => {
        const typed = recording(async () => {
            throw trailNotFound(TRAIL_ARN)
        })
        expect(await typed.adapter.get(TRAIL_ARN)).toBeNull()
        expect(typed.sent).toHaveLength(1)

        const untyped = createAdapter(async () => {
            throw new CloudTrailServiceException({name: 'UnknownError', $fault: 'client', $metadata: {httpStatusCode: 404}, message: 'gone'})
        })
        expect(await untyped.get(TRAIL_ARN)).toBeNull()
    })

    test('a denied trail read fails the inspect', async () => {
        const denial = denied('GetEventSelectors')
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetTrailCommand) return {Trail: TRAIL}
            if (command instanceof GetTrailStatusCommand) return {IsLogging: true}
            if (command instanceof GetEventSelectorsCommand) throw denial
            return {}
        })

        await expect(adapter.get(TRAIL_ARN)).rejects.toBe(denial)
    })

    test('an answer without a trail is none', async () => {
        expect(await createAdapter(async () => ({})).get(TRAIL_ARN)).toBeNull()
    })

    test('inspects an event by its id with its full record', async () => {
        const {adapter, sent} = recording(async (command) => {
            if (command instanceof LookupEventsCommand) return {Events: [BUCKET_EVENT]}
            return {}
        })

        const resource = await adapter.get(`event:${BUCKET_EVENT.EventId}`)

        expect(sent).toHaveLength(1)
        expect((sent[0] as LookupEventsCommand).input).toEqual({
            LookupAttributes: [{AttributeKey: 'EventId', AttributeValue: BUCKET_EVENT.EventId}],
            MaxResults: 1,
        })
        expect(resource).toMatchObject({
            id: `event:${BUCKET_EVENT.EventId}`,
            name: 'CreateBucket',
            type: 'event',
            unavailableActions: {delete: 'Events are a record of past calls: they cannot be deleted.'},
            metadata: {record: {eventID: BUCKET_EVENT.EventId, eventName: 'CreateBucket', eventSource: 's3.amazonaws.com'}},
        })
        expect(resource?.incompleteListing).toBeUndefined()
    })

    test('an event record that does not parse is shown as sent', async () => {
        const adapter = createAdapter(async () => ({Events: [{...BUCKET_EVENT, CloudTrailEvent: 'not json'}]}))

        expect((await adapter.get(`event:${BUCKET_EVENT.EventId}`))?.metadata.record).toBe('not json')
    })

    test('an event that is no longer in the history is none, and an empty event id sends no request', async () => {
        expect(await createAdapter(async () => ({Events: []})).get('event:4d0b4a3c-0000-4000-8000-00000000ffff')).toBeNull()

        const {adapter, sent} = recording()
        expect(await adapter.get('event:')).toBeNull()
        expect(sent).toEqual([])
    })
})

describe('AwsCloudTrailAdapter create', () => {
    test('creates a trail from a trimmed name and bucket', async () => {
        const {adapter, sent} = recording(async (command) => {
            if (command instanceof CreateTrailCommand) {
                return {
                    Name: 'audit-trail',
                    S3BucketName: 'audit-logs',
                    TrailARN: TRAIL_ARN,
                    IsMultiRegionTrail: false,
                    IncludeGlobalServiceEvents: true,
                }
            }
            return {}
        })

        const created = await adapter.create({values: {name: '  audit-trail ', s3BucketName: ' audit-logs '}})

        expect(sent).toHaveLength(1)
        expect((sent[0] as CreateTrailCommand).input).toEqual({Name: 'audit-trail', S3BucketName: 'audit-logs'})
        expect(created).toMatchObject({
            id: TRAIL_ARN,
            name: 'audit-trail',
            type: 'trail',
            region: 'us-east-1',
            status: null,
            metadata: {arn: TRAIL_ARN, s3BucketName: 'audit-logs', homeRegion: 'us-east-1', isLogging: null},
        })
    })

    test('keeps the requested name and bucket when the answer leaves them out', async () => {
        const adapter = createAdapter(async () => ({TrailARN: TRAIL_ARN}))

        expect(await adapter.create({values: {name: 'audit-trail', s3BucketName: 'audit-logs'}})).toMatchObject({
            name: 'audit-trail',
            metadata: {s3BucketName: 'audit-logs'},
        })
    })

    test('an answer without a trail ARN is a runtime error', async () => {
        const adapter = createAdapter(async () => ({Name: 'audit-trail'}))

        await expect(adapter.create({values: {name: 'audit-trail', s3BucketName: 'audit-logs'}})).rejects.toBeInstanceOf(RuntimeError)
    })

    const refusedNames = [
        '', '   ', 'ab', 'a'.repeat(129), '-trail', 'trail-', '.trail', 'trail_', 'my--trail', 'my-_trail', 'my..trail',
        'my trail', 'träil', 'trail/one', '192.168.5.4',
    ]
    const acceptedNames = ['abc', 'a'.repeat(128), 'my.trail_1-a', 'Audit2026', '1.2.3', '192.168.5.4a', '10.0.0']

    test('refuses an invalid trail name before any request', async () => {
        for (const name of refusedNames) {
            const {adapter, sent} = recording()
            await expect(adapter.create({values: {name, s3BucketName: 'audit-logs'}})).rejects.toBeInstanceOf(ValidationError)
            expect({name, sent}).toEqual({name, sent: []})
        }
    })

    test('accepts the trail names CreateTrail allows', async () => {
        for (const name of acceptedNames) {
            const {adapter, sent} = recording(async () => ({TrailARN: `arn:aws:cloudtrail:us-east-1:000000000000:trail/${name}`}))
            await adapter.create({values: {name, s3BucketName: 'audit-logs'}})
            expect((sent[0] as CreateTrailCommand).input.Name).toBe(name)
        }
    })

    test('refuses an invalid bucket name before any request', async () => {
        for (const s3BucketName of ['', 'ab', 'Audit-Logs', 'audit_logs', '-audit', 'audit-', 'a'.repeat(64), 'a..b', '192.168.1.1', 'a.-b', 'a-.b', 'bucket--x-s3', 'bucket-s3alias']) {
            const {adapter, sent} = recording()
            await expect(adapter.create({values: {name: 'audit-trail', s3BucketName}})).rejects.toBeInstanceOf(ValidationError)
            expect({s3BucketName, sent}).toEqual({s3BucketName, sent: []})
        }
    })

    test('refuses a name or bucket that is not a string, naming the field', async () => {
        for (const value of [['audit-trail'], 42, true, {name: 'audit-trail'}]) {
            const {adapter, sent} = recording()
            await expect(adapter.create({values: {name: value, s3BucketName: 'audit-logs'}})).rejects.toThrow('name must be a string')
            await expect(adapter.create({values: {name: 'audit-trail', s3BucketName: value}})).rejects.toThrow('s3BucketName must be a string')
            expect(sent).toEqual([])
        }
        await expect(createAdapter().create({values: {name: null, s3BucketName: 'audit-logs'}})).rejects.toThrow('name is required')
    })

    test('the form patterns, compiled as a browser compiles <input pattern>, agree with the adapter', () => {
        const fields = awsCloudTrailSchema().fields
        const asHtml = (name: string) => {
            const validation = fields.find((field) => field.name === name)!.validation!
            const pattern = new RegExp(`^(?:${validation.pattern})$`, 'v')
            return (value: string) => value.length >= validation.minLength! && value.length <= validation.maxLength! && pattern.test(value)
        }
        const nameOk = asHtml('name')
        for (const name of refusedNames.filter((name) => name.trim())) expect({name, ok: nameOk(name)}).toEqual({name, ok: false})
        for (const name of acceptedNames) expect({name, ok: nameOk(name)}).toEqual({name, ok: true})

        const bucketOk = asHtml('s3BucketName')
        expect(bucketOk('audit-logs')).toBe(true)
        expect(bucketOk('audit.logs-2026')).toBe(true)
        expect(bucketOk('Audit-Logs')).toBe(false)
        expect(bucketOk('a'.repeat(64))).toBe(false)
        expect(bucketOk('a..b')).toBe(false)
        expect(bucketOk('192.168.1.1')).toBe(false)
        expect(bucketOk('a.-b')).toBe(false)
        expect(bucketOk('a-.b')).toBe(false)
        expect(bucketOk('bucket--x-s3')).toBe(false)
        expect(bucketOk('bucket-s3alias')).toBe(false)
        expect(bucketOk('a.b')).toBe(true)
        expect(bucketOk('192.168.1.1a')).toBe(true)

        // The bucket rule is the one the console's own S3 create form uses.
        const s3Form = awsStorageSchema().fields.find((field) => field.name === 'bucketName')!
        expect(fields.find((field) => field.name === 's3BucketName')!.validation!.pattern).toBe(s3Form.validation!.pattern)
    })

    test('a taken name reaches the console as a 409 with the runtime message', async () => {
        const taken = new TrailAlreadyExistsException({message: 'Trail audit-trail already exists.', $metadata: {httpStatusCode: 400}})
        const adapter = createAdapter(async () => {
            throw taken
        })

        const failure = await adapter.create({values: {name: 'audit-trail', s3BucketName: 'audit-logs'}}).catch((error: unknown) => error)

        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({status: 409, body: {code: 'resource_conflict', detail: 'Trail audit-trail already exists.'}})
    })
})

describe('AwsCloudTrailAdapter delete', () => {
    test('deletes a trail by its ARN', async () => {
        const {adapter, sent} = recording()

        await adapter.delete(TRAIL_ARN)

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(DeleteTrailCommand)
        expect((sent[0] as DeleteTrailCommand).input).toEqual({Name: TRAIL_ARN})
    })

    test('refuses to delete an event before any request', async () => {
        const {adapter, sent} = recording()

        const failure = await adapter.delete(`event:${BUCKET_EVENT.EventId}`).catch((error: unknown) => error)

        expect(failure).toBeInstanceOf(NotSupportedError)
        expect((failure as Error).message).toBe('Events are a record of past calls: they cannot be deleted.')
        expect(sent).toEqual([])
    })

    test('a missing trail reaches the console as a 404, as TrailNotFoundException maps', async () => {
        const missing = trailNotFound(TRAIL_ARN)
        const adapter = createAdapter(async () => {
            throw missing
        })

        const failure = await adapter.delete(TRAIL_ARN).catch((error: unknown) => error)

        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({
            status: 404,
            body: {code: 'resource_not_found', detail: `Unknown trail: ${TRAIL_ARN}`},
        })
    })
})

describe('AwsCloudTrailAdapter health', () => {
    test('reads the trails of the Region once', async () => {
        const {adapter, sent} = recording()

        await adapter.health()

        expect(sent).toHaveLength(1)
        expect((sent[0] as DescribeTrailsCommand).input).toEqual({includeShadowTrails: false})
    })
})
