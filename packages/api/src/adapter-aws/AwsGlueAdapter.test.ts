import {describe, expect, test} from 'bun:test'
import {
    CreateDatabaseCommand,
    DeleteDatabaseCommand,
    DeleteTableCommand,
    GetDatabaseCommand,
    GetDatabasesCommand,
    GetTableCommand,
    GetTablesCommand,
    type Database,
    GlueClient,
    type Table,
} from '@aws-sdk/client-glue'
import {AwsGlueAdapter} from './AwsGlueAdapter'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsGlueAdapter({send} as unknown as GlueClient)
}

function entityNotFound(message: string): Error {
    return Object.assign(new Error(message), {name: 'EntityNotFoundException', $metadata: {httpStatusCode: 400}})
}

const SALES: Database = {
    Name: 'sales_db',
    Description: 'demo',
    LocationUri: 's3://lake/sales',
    CatalogId: '000000000000',
    CreateTime: new Date('2026-12-01T00:00:00Z'),
}

const ORDERS: Table = {
    Name: 'orders',
    DatabaseName: 'sales_db',
    TableType: 'EXTERNAL_TABLE',
    CreateTime: new Date('2026-12-02T00:00:00Z'),
    Parameters: {classification: 'parquet'},
    PartitionKeys: [{Name: 'dt', Type: 'string'}],
    VersionId: '0',
    StorageDescriptor: {
        Columns: [{Name: 'id', Type: 'bigint'}, {Name: 'item', Type: 'string', Comment: 'sku'}],
        Location: 's3://lake/sales/orders/',
        InputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat',
        SerdeInfo: {SerializationLibrary: 'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe'},
    },
}

const EVENTS: Table = {
    Name: 'events',
    DatabaseName: 'logs_db',
    StorageDescriptor: {
        Columns: [{Name: 'line', Type: 'string'}],
        SerdeInfo: {SerializationLibrary: 'org.openx.data.jsonserde.JsonSerDe'},
    },
}

/**
 * The real client and deserializer over a transport that answers canned bodies:
 * `GetTables` by database name and then by `NextToken`, anything else by target.
 */
function glueOver(bodies: Record<string, string>): GlueClient {
    return new GlueClient({
        region: 'us-east-1',
        endpoint: 'http://glue.test',
        credentials: {accessKeyId: 'test', secretAccessKey: 'test'},
        requestHandler: {
            handle: async (request: {headers: Record<string, string>; body: string | Uint8Array}) => {
                const target = request.headers['x-amz-target']
                const sent = JSON.parse(typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body))
                const key = target === 'AWSGlue.GetTables' ? [sent.DatabaseName, sent.NextToken].filter(Boolean).join('@') : target
                return {response: {statusCode: 200, headers: {'content-type': 'application/x-amz-json-1.1'}, body: new Response(bodies[key]).body}}
            },
        } as never,
    })
}

/** What Floci core sends: a table CreateTime with nanosecond precision, which the SDK refuses. */
const UNREADABLE_TABLES = '{"TableList":[{"Name":"t1","DatabaseName":"bad","CreateTime":1797044051.838072718}]}'

function runtime(): SendHandler {
    return async (command) => {
        if (command instanceof GetDatabasesCommand) {
            return {DatabaseList: [SALES, {Name: 'logs_db', CreateTime: new Date('2026-12-03T00:00:00Z')}]}
        }
        if (command instanceof GetTablesCommand) {
            if (command.input.DatabaseName === 'sales_db') return {TableList: [ORDERS]}
            if (command.input.DatabaseName === 'logs_db') return {TableList: [EVENTS]}
            return {TableList: []}
        }
        if (command instanceof GetDatabaseCommand) {
            if (command.input.Name === 'sales_db') return {Database: SALES}
            throw entityNotFound(`Database not found: ${command.input.Name}`)
        }
        if (command instanceof GetTableCommand) {
            if (command.input.DatabaseName === 'sales_db' && command.input.Name === 'orders') return {Table: ORDERS}
            throw entityNotFound(`Table not found: ${command.input.DatabaseName}.${command.input.Name}`)
        }
        return {}
    }
}

describe('AwsGlueAdapter schema', () => {
    test('is the Glue flavour of the data catalog and offers no table creation', () => {
        const schema = createAdapter().schema()

        expect(schema.service).toBe('datacatalog')
        expect(schema.displayName).toBe('Glue')
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.fields.map((field) => field.name)).toEqual(['name', 'description', 'locationUri'])
    })
})

describe('AwsGlueAdapter list', () => {
    test('is an empty list when the catalog holds nothing', async () => {
        expect(await createAdapter(async () => ({DatabaseList: []})).list()).toEqual([])
    })

    test('lists every database followed by its tables, a table keyed by database and name', async () => {
        const resources = await createAdapter(runtime()).list()

        expect(resources.map((resource) => [resource.id, resource.type])).toEqual([
            ['database/c2FsZXNfZGI', 'glue-database'],
            ['database/bG9nc19kYg', 'glue-database'],
            ['database/c2FsZXNfZGI/table/b3JkZXJz', 'glue-table'],
            ['database/bG9nc19kYg/table/ZXZlbnRz', 'glue-table'],
        ])
        const orders = resources.find((resource) => resource.id === 'database/c2FsZXNfZGI/table/b3JkZXJz')!
        expect(orders.metadata).toMatchObject({
            database: 'sales_db',
            tableType: 'EXTERNAL_TABLE',
            location: 's3://lake/sales/orders/',
            dataFormat: 'parquet',
            columnCount: 2,
            partitionKeyCount: 1,
        })
        expect(orders.createdAt).toBe('2026-12-02T00:00:00.000Z')
    })

    test('names the format from the serde when the table sets no classification', async () => {
        const resources = await createAdapter(runtime()).list()

        expect(resources.find((resource) => resource.id === 'database/bG9nc19kYg/table/ZXZlbnRz')?.metadata.dataFormat).toBe('json')
    })

    test('follows NextToken for databases and for the tables of a database', async () => {
        const databasePages: Array<string | undefined> = []
        const tablePages: Array<string | undefined> = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetDatabasesCommand) {
                databasePages.push(command.input.NextToken)
                return command.input.NextToken
                    ? {DatabaseList: [{Name: 'two'}]}
                    : {DatabaseList: [{Name: 'one'}], NextToken: 'page-2'}
            }
            if (command instanceof GetTablesCommand) {
                tablePages.push(command.input.NextToken)
                if (command.input.DatabaseName !== 'one') return {TableList: []}
                return command.input.NextToken
                    ? {TableList: [{Name: 't2', DatabaseName: 'one'}]}
                    : {TableList: [{Name: 't1', DatabaseName: 'one'}], NextToken: 'tables-2'}
            }
            return {}
        })

        const resources = await adapter.list()

        expect(resources.map((resource) => resource.id)).toEqual(['database/b25l', 'database/dHdv', 'database/b25l/table/dDE', 'database/b25l/table/dDI'])
        expect(databasePages).toEqual([undefined, 'page-2'])
        expect(tablePages).toContain('tables-2')
    })

    test('refuses a runtime that never stops paging rather than returning a partial list', async () => {
        const adapter = createAdapter(async () => ({DatabaseList: [{Name: 'x'}], NextToken: 'again'}))

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })

    test('lets a failure on one database fail the list', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetDatabasesCommand) return {DatabaseList: [{Name: 'a'}, {Name: 'b'}]}
            if (command instanceof GetTablesCommand && command.input.DatabaseName === 'b') throw new Error('boom')
            return {TableList: []}
        })

        await expect(adapter.list()).rejects.toThrow('boom')
    })

    test('keeps a database listed when the SDK cannot read the tables Glue returned for it', async () => {
        const glue = glueOver({
            'AWSGlue.GetDatabases': '{"DatabaseList":[{"Name":"good"},{"Name":"bad"}]}',
            good: '{"TableList":[{"Name":"orders","DatabaseName":"good","CreateTime":1797042445.234}]}',
            bad: UNREADABLE_TABLES,
        })

        const resources = await new AwsGlueAdapter(glue).list()

        expect(resources.map((resource) => resource.name)).toEqual(['good', 'bad', 'orders'])
        expect(resources[0].metadata.tablesState).toBeUndefined()
        expect(resources[0].incompleteListing).toBeUndefined()
        expect(resources[1].metadata.tablesState).toBe('Could not be read')
        expect(resources[1].incompleteListing).toBe('Some tables of this database could not be read.')
        expect(String(resources[1].metadata.tablesUnavailableReason)).toContain('Epoch timestamps')
    })

    test('keeps the tables read before a page the SDK cannot read, and says the list is incomplete', async () => {
        const glue = glueOver({
            'AWSGlue.GetDatabases': '{"DatabaseList":[{"Name":"bad"}]}',
            bad: '{"TableList":[{"Name":"early","DatabaseName":"bad","CreateTime":1797042445.234}],"NextToken":"page-2"}',
            'bad@page-2': UNREADABLE_TABLES,
        })
        const adapter = new AwsGlueAdapter(glue)

        const resources = await adapter.list()

        expect(resources.map((resource) => resource.name)).toEqual(['bad', 'early'])
        expect(resources[0].metadata.tablesState).toBe('Incomplete')
        expect(String(resources[0].metadata.tablesUnavailableReason)).toContain('the list is incomplete')
        expect(String(resources[0].metadata.tablesUnavailableReason)).toContain('Epoch timestamps')
        expect((await adapter.list({search: 'early'})).map((resource) => resource.name)).toEqual(['early'])
    })

    test('does not treat a service error or a failed request as unreadable tables', async () => {
        const throttled = Object.assign(new Error('Rate exceeded'), {name: 'ThrottlingException', $metadata: {httpStatusCode: 400}})
        for (const failure of [throttled, new Error('socket hang up')]) {
            const adapter = createAdapter(async (command) => {
                if (command instanceof GetDatabasesCommand) return {DatabaseList: [{Name: 'a'}]}
                throw failure
            })
            await expect(adapter.list()).rejects.toBe(failure)
        }
    })

    test('searches by name, database, location and format, case-insensitively', async () => {
        const adapter = createAdapter(runtime())

        expect((await adapter.list({search: 'ORDERS'})).map((resource) => resource.id)).toEqual(['database/c2FsZXNfZGI/table/b3JkZXJz'])
        expect((await adapter.list({search: 'lake/sales'})).map((resource) => resource.id)).toEqual(['database/c2FsZXNfZGI', 'database/c2FsZXNfZGI/table/b3JkZXJz'])
        expect((await adapter.list({search: 'json'})).map((resource) => resource.id)).toEqual(['database/bG9nc19kYg/table/ZXZlbnRz'])
        expect(await adapter.list({search: 'nothing-matches'})).toEqual([])
    })
})

describe('AwsGlueAdapter get', () => {
    test('inspects a database', async () => {
        const database = await createAdapter(runtime()).get('database/c2FsZXNfZGI')

        expect(database).toMatchObject({id: 'database/c2FsZXNfZGI', type: 'glue-database'})
        expect(database?.metadata).toMatchObject({description: 'demo', location: 's3://lake/sales', catalogId: '000000000000'})
    })

    test('says nothing about the tables of a database whose tables can be read', async () => {
        const database = await createAdapter(runtime()).get('database/c2FsZXNfZGI')

        expect(database?.metadata.tablesState).toBeUndefined()
        expect(database?.metadata.tablesUnavailableReason).toBeUndefined()
    })

    test('says the same about unreadable tables as the listed row', async () => {
        const adapter = new AwsGlueAdapter(glueOver({
            'AWSGlue.GetDatabases': '{"DatabaseList":[{"Name":"bad"}]}',
            'AWSGlue.GetDatabase': '{"Database":{"Name":"bad","Parameters":{"owner":"etl"}}}',
            bad: UNREADABLE_TABLES,
        }))

        const [listed] = await adapter.list()
        const detail = await adapter.get(listed.id)

        expect(detail?.metadata.tablesState).toBe('Could not be read')
        expect(detail?.metadata.tablesState).toBe(listed.metadata.tablesState)
        expect(detail?.metadata.tablesUnavailableReason).toBe(listed.metadata.tablesUnavailableReason)
        expect(detail?.metadata.parameters).toEqual({owner: 'etl'})
    })

    test('does not read tables for a database that is missing', async () => {
        const sent: unknown[] = []
        const inner = runtime()
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return inner(command)
        })

        expect(await adapter.get('database/bm9wZQ')).toBeNull()
        expect(sent.some((command) => command instanceof GetTablesCommand)).toBe(false)
    })

    test('inspects a table with its columns, partition keys, location and format', async () => {
        const table = await createAdapter(runtime()).get('database/c2FsZXNfZGI/table/b3JkZXJz')

        expect(table?.metadata.columns).toEqual([
            {name: 'id', type: 'bigint', comment: null},
            {name: 'item', type: 'string', comment: 'sku'},
        ])
        expect(table?.metadata.partitionKeys).toEqual([{name: 'dt', type: 'string', comment: null}])
        expect(table?.metadata).toMatchObject({
            location: 's3://lake/sales/orders/',
            dataFormat: 'parquet',
            inputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat',
            serializationLibrary: 'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe',
            versionId: '0',
        })
    })

    test('is null for a missing database or table, which Glue answers with a 400', async () => {
        const adapter = createAdapter(runtime())

        expect(await adapter.get('database/bm9wZQ')).toBeNull()
        expect(await adapter.get('database/c2FsZXNfZGI/table/bm9wZQ')).toBeNull()
        await expect(adapter.get('a/b/c')).rejects.toBeInstanceOf(ValidationError)
    })

    test('does not hide a failure that is not a missing entity', async () => {
        const adapter = createAdapter(async () => {
            throw Object.assign(new Error('denied'), {name: 'AccessDeniedException'})
        })

        await expect(adapter.get('database/c2FsZXNfZGI')).rejects.toThrow('denied')
    })

    test('refuses an id that is not a Glue name before calling the runtime', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await expect(adapter.get('../x')).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toEqual([])
    })
})

describe('AwsGlueAdapter create', () => {
    test('creates a database and returns the stored one, whose name Glue lower-cases', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof GetDatabaseCommand) return {Database: {Name: 'sales_db', Description: 'demo'}}
            return {}
        })

        const created = await adapter.create({values: {name: 'Sales_DB', description: ' demo ', locationUri: 's3://lake/sales'}})

        const create = sent.find((command) => command instanceof CreateDatabaseCommand) as CreateDatabaseCommand
        expect(create.input.DatabaseInput).toEqual({Name: 'Sales_DB', Description: 'demo', LocationUri: 's3://lake/sales'})
        expect((sent.find((command) => command instanceof GetDatabaseCommand) as GetDatabaseCommand).input.Name).toBe('sales_db')
        expect(created.id).toBe('database/c2FsZXNfZGI')
    })

    test('leaves out a description and a location that were not given', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return command instanceof GetDatabaseCommand ? {Database: {Name: 'plain'}} : {}
        })

        await adapter.create({values: {name: 'plain'}})

        const create = sent.find((command) => command instanceof CreateDatabaseCommand) as CreateDatabaseCommand
        expect(create.input.DatabaseInput).toEqual({Name: 'plain', Description: undefined, LocationUri: undefined})
    })

    test('rejects missing names and provider-invalid control characters', async () => {
        const adapter = createAdapter()

        await expect(adapter.create({values: {}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {name: 'has\nnewline'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {name: 'bad\u0000name'}})).rejects.toBeInstanceOf(ValidationError)
    })
})

describe('AwsGlueAdapter delete', () => {
    test('deletes a database by name and a table by database and name', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete('database/c2FsZXNfZGI')
        await adapter.delete('database/c2FsZXNfZGI/table/b3JkZXJz')

        expect((sent[0] as DeleteDatabaseCommand).input).toEqual({Name: 'sales_db'})
        expect((sent[1] as DeleteTableCommand).input).toEqual({DatabaseName: 'sales_db', Name: 'orders'})
    })

    test('refuses an id that names neither a database nor a table', async () => {
        await expect(createAdapter().delete('a/b/c')).rejects.toBeInstanceOf(ValidationError)
    })
})

describe('AwsGlueAdapter health', () => {
    test('asks for one database', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {}
        }).health()

        expect((sent[0] as GetDatabasesCommand).input).toEqual({MaxResults: 1})
    })
})

describe('Glue provider names and unambiguous identity', () => {
    test('round trips colliding database and table names without deleting the other resource', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async command => {
            sent.push(command)
            if (command instanceof GetDatabasesCommand) return {DatabaseList: [{Name: 'a/b'}, {Name: 'a'}, {Name: ' café '}]}
            if (command instanceof GetTablesCommand) return {TableList: command.input.DatabaseName === 'a' ? [{Name: 'b', DatabaseName: 'a'}] : []}
            if (command instanceof GetDatabaseCommand) return {Database: {Name: command.input.Name}}
            if (command instanceof GetTableCommand) return {Table: {Name: command.input.Name, DatabaseName: command.input.DatabaseName}}
            return {}
        })
        const rows = await adapter.list()
        const slash = rows.find(row => row.name === 'a/b')!
        const table = rows.find(row => row.type === 'glue-table')!
        const unicode = rows.find(row => row.name === ' café ')!
        expect(slash.id).not.toBe(table.id)
        expect((await adapter.get(unicode.id))?.name).toBe(' café ')
        await adapter.delete(slash.id)
        expect((sent.at(-1) as DeleteDatabaseCommand).input).toEqual({Name: 'a/b'})
        await adapter.delete(table.id)
        expect((sent.at(-1) as DeleteTableCommand).input).toEqual({DatabaseName: 'a', Name: 'b'})
        await expect(adapter.delete('a/b')).rejects.toBeInstanceOf(ValidationError)
    })
    test('accepts provider-valid Unicode, spaces and slash at creation without trimming names', async () => {
        let name = ''
        const adapter = createAdapter(async command => {
            if (command instanceof CreateDatabaseCommand) name = command.input.DatabaseInput!.Name!
            return command instanceof GetDatabaseCommand ? {Database: {Name: name}} : {}
        })
        expect((await adapter.create({values: {name: ' café/a '}})).name).toBe(' café/a ')
        expect(name).toBe(' café/a ')
    })
})
