import {
    CreateDatabaseCommand,
    DeleteDatabaseCommand,
    DeleteTableCommand,
    GetDatabaseCommand,
    GetDatabasesCommand,
    GetTableCommand,
    GetTablesCommand,
    type Column,
    type Database,
    type GetTablesCommandOutput,
    type GlueClient,
    type Table,
} from '@aws-sdk/client-glue'
import {AWS_GLUE_NAME_MESSAGE, AWS_GLUE_NAME_PATTERN, awsGlueSchema} from '../cloud-spi/dataCatalogSchema'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {mapWithLimit} from '../concurrency'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * The Glue Data Catalog through Floci core, which serves the JSON 1.1 `AWSGlue`
 * target. Verified against `floci/floci:latest-compat`:
 *
 *   GetDatabases, GetDatabase, CreateDatabase, DeleteDatabase
 *   GetTables, GetTable, DeleteTable
 *
 * A missing database or table answers `EntityNotFoundException` with HTTP 400, and
 * `GetTables` on a missing database answers an empty list rather than an error.
 * As on Glue, deleting a database deletes the tables in it. Names are stored in
 * lower case. Partitions, table versions and table creation are not part of this
 * adapter.
 *
 * IDs encode names independently of their resource kind. Table IDs retain the
 * database ID prefix so the shared bulk-delete planner removes children first.
 */

const NAME_PATTERN = new RegExp(AWS_GLUE_NAME_PATTERN)
/** Bound on `NextToken` hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
const LIST_CONCURRENCY = 8

export class AwsGlueAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'datacatalog' as const

    constructor(private readonly glue: GlueClient) {}

    schema(): ServiceSchema {
        return awsGlueSchema()
    }

    descriptorOverride(): {displayName: string} {
        return {displayName: 'Glue'}
    }

    /**
     * A failure on any database fails the whole list: a partial list would read as
     * missing tables. The one exception is a database whose tables Glue did return
     * but the SDK could not read. That database is still listed, with the tables
     * read before the unreadable page, and says so, since hiding the whole catalog
     * would leave it unreachable from the console.
     */
    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const databases = await this.listDatabases()
        const tablesByDatabase = await mapWithLimit(databases, LIST_CONCURRENCY, (database) =>
            this.readTables(database.Name ?? ''),
        )
        const resources = [
            ...databases.map((database, index) => databaseResource(database, false, tablesByDatabase[index].unreadable)),
            ...tablesByDatabase.flatMap((result) => result.tables).map((table) => tableResource(table)),
        ]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const resource = parseResourceId(id)
        if (resource.kind === 'database') {
            const database = await this.loadDatabase(resource.database)
            if (!database) return null
            // Read again so the detail says the same about the tables as the listed row.
            return databaseResource(database, true, (await this.readTables(resource.database)).unreadable)
        }
        const table = await this.loadTable(resource.database, resource.table)
        return table ? tableResource(table, true) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = glueName(input.values.name, 'name')
        const description = stringValue(input.values.description)
        const locationUri = stringValue(input.values.locationUri)

        await this.glue.send(new CreateDatabaseCommand({
            DatabaseInput: {Name: name, Description: description || undefined, LocationUri: locationUri || undefined},
        }))
        const created = await this.loadDatabase(name.toLowerCase())
        if (!created) throw new RuntimeError('Glue did not return the created database')
        return databaseResource(created, true)
    }

    async delete(id: string): Promise<void> {
        const resource = parseResourceId(id)
        if (resource.kind === 'database') {
            await this.glue.send(new DeleteDatabaseCommand({Name: resource.database}))
            return
        }
        await this.glue.send(new DeleteTableCommand({DatabaseName: resource.database, Name: resource.table}))
    }

    async health(): Promise<void> {
        await this.glue.send(new GetDatabasesCommand({MaxResults: 1}))
    }

    private async listDatabases(): Promise<Database[]> {
        const databases: Database[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.glue.send(new GetDatabasesCommand({NextToken: nextToken}))
            databases.push(...(response.DatabaseList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return databases
        }
        throw new RuntimeError(`Glue kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    /**
     * Stops at the first page the SDK cannot read and keeps the pages before it,
     * so tables Glue did return stay listed and searchable.
     */
    private async readTables(database: string): Promise<{tables: Table[]; unreadable?: UnreadableTables}> {
        const tables: Table[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            let response: GetTablesCommandOutput
            try {
                response = await this.glue.send(new GetTablesCommand({DatabaseName: database, NextToken: nextToken}))
            } catch (error) {
                if (!isUnreadableResponse(error)) throw error
                return {tables, unreadable: {reason: error.message.split('\n')[0], incomplete: tables.length > 0}}
            }
            tables.push(...(response.TableList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return {tables}
        }
        throw new RuntimeError(`Glue kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async loadDatabase(name: string): Promise<Database | null> {
        try {
            return (await this.glue.send(new GetDatabaseCommand({Name: glueName(name, 'database')}))).Database ?? null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }

    private async loadTable(database: string, name: string): Promise<Table | null> {
        try {
            const response = await this.glue.send(new GetTableCommand({
                DatabaseName: glueName(database, 'database'),
                Name: glueName(name, 'table'),
            }))
            return response.Table ?? null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }
}

/** Why a database's tables are not all listed, and whether some were read before the failure. */
interface UnreadableTables {
    reason: string
    incomplete: boolean
}

function databaseResource(database: Database, includeDetails = false, tablesUnreadable?: UnreadableTables): CloudResource {
    const name = database.Name ?? ''
    return {
        id: databaseId(name),
        name,
        cloud: 'aws',
        service: 'datacatalog',
        type: 'glue-database',
        region: null,
        createdAt: database.CreateTime?.toISOString() ?? null,
        status: null,
        ...(tablesUnreadable ? {incompleteListing: 'Some tables of this database could not be read.'} : {}),
        metadata: {
            provider: 'aws',
            catalogId: database.CatalogId,
            deleteWarning: 'Deleting this database also deletes all tables in it.',
            description: database.Description,
            location: database.LocationUri,
            ...(includeDetails ? {parameters: database.Parameters ?? {}} : {}),
            ...(tablesUnreadable ? {
                tablesState: tablesUnreadable.incomplete ? 'Incomplete' : 'Could not be read',
                tablesUnavailableReason: tablesUnreadable.incomplete
                    ? `Glue returned some of this database's tables in a form the console could not read, so the list is incomplete: ${tablesUnreadable.reason}`
                    : `Glue returned this database's tables in a form the console could not read: ${tablesUnreadable.reason}`,
            } : {}),
        },
    }
}

function tableResource(table: Table, includeDetails = false): CloudResource {
    const database = table.DatabaseName ?? ''
    const name = table.Name ?? ''
    const descriptor = table.StorageDescriptor
    return {
        id: `${databaseId(database)}/table/${encodeName(name)}`,
        name,
        cloud: 'aws',
        service: 'datacatalog',
        type: 'glue-table',
        region: null,
        createdAt: table.CreateTime?.toISOString() ?? null,
        status: null,
        metadata: {
            provider: 'aws',
            catalogId: table.CatalogId,
            database,
            parentId: databaseId(database),
            description: table.Description,
            tableType: table.TableType,
            location: descriptor?.Location,
            dataFormat: dataFormat(table),
            columnCount: descriptor?.Columns?.length ?? 0,
            partitionKeyCount: table.PartitionKeys?.length ?? 0,
            ...(includeDetails ? {
                columns: (descriptor?.Columns ?? []).map(columnView),
                partitionKeys: (table.PartitionKeys ?? []).map(columnView),
                inputFormat: descriptor?.InputFormat,
                outputFormat: descriptor?.OutputFormat,
                serializationLibrary: descriptor?.SerdeInfo?.SerializationLibrary,
                compressed: descriptor?.Compressed,
                owner: table.Owner,
                retention: table.Retention,
                versionId: table.VersionId,
                updatedAt: table.UpdateTime?.toISOString(),
                parameters: table.Parameters ?? {},
            } : {}),
        },
    }
}

function columnView(column: Column): {name: string; type: string | null; comment: string | null} {
    return {name: column.Name ?? '', type: column.Type ?? null, comment: column.Comment ?? null}
}

/** The `classification` table parameter, which Glue crawlers and Athena DDL both set, else what the serde names. */
function dataFormat(table: Table): string | undefined {
    const classification = table.Parameters?.classification
    if (classification) return classification
    const serde = table.StorageDescriptor?.SerdeInfo?.SerializationLibrary?.toLowerCase() ?? ''
    if (serde.includes('parquet')) return 'parquet'
    if (serde.includes('orc')) return 'orc'
    if (serde.includes('json')) return 'json'
    if (serde.includes('avro')) return 'avro'
    if (serde.includes('csv') || serde.includes('lazysimple')) return 'csv'
    return undefined
}

function matches(resource: CloudResource, search: string): boolean {
    const metadata = resource.metadata
    return [resource.id, resource.name, resource.type, metadata.database, metadata.description, metadata.location, metadata.dataFormat]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

function glueName(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.length) throw new ValidationError(`${field} is required`)
    if (!NAME_PATTERN.test(value)) throw new ValidationError(`${field}: ${AWS_GLUE_NAME_MESSAGE}`)
    return value
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

/**
 * A successful response the SDK could not deserialize. The SDK marks it with the
 * raw response and a hint in the message; a service error carries neither.
 */
function isUnreadableResponse(error: unknown): error is Error {
    if (!(error instanceof Error) || !error.message.includes('Deserialization error')) return false
    const status = (error as {$response?: {statusCode?: number}}).$response?.statusCode
    return typeof status === 'number' && status >= 200 && status < 300
}

function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'EntityNotFoundException' || value.$metadata?.httpStatusCode === 404
}

function encodeName(name: string): string { return Buffer.from(name, 'utf8').toString('base64url') }
function databaseId(name: string): string { return `database/${encodeName(name)}` }
function parseResourceId(id: string): {kind: 'database'; database: string} | {kind: 'table'; database: string; table: string} {
    const parts = id.split('/')
    if (parts[0] !== 'database' || (parts.length !== 2 && (parts.length !== 4 || parts[2] !== 'table'))) throw new ValidationError('Invalid Glue resource id; refresh the catalog')
    const decode = (token: string): string => {
        const name = Buffer.from(token, 'base64url').toString('utf8')
        if (encodeName(name) !== token) throw new ValidationError('Invalid Glue resource id')
        return glueName(name, 'name')
    }
    const database = decode(parts[1])
    return parts.length === 2 ? {kind: 'database', database} : {kind: 'table', database, table: decode(parts[3])}
}
