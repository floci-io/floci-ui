import {describe, expect, test} from 'bun:test'
import {GetTableCommand, GetTablesCommand, GlueClient} from '@aws-sdk/client-glue'
import {readingOverpreciseEpochs, truncateEpochPrecision} from './epochPrecision'

function glueAnswering(body: string, contentType = 'application/x-amz-json-1.1'): GlueClient {
    return new GlueClient({
        region: 'us-east-1',
        endpoint: 'http://glue.test',
        credentials: {accessKeyId: 'test', secretAccessKey: 'test'},
        requestHandler: {
            handle: async () => ({response: {statusCode: 200, headers: {'content-type': contentType}, body: new Response(body).body}}),
        } as never,
    })
}

/** What Floci core sends for a table: nanosecond precision, which the SDK refuses. */
const NANOSECONDS = '{"TableList":[{"Name":"t1","DatabaseName":"db","CreateTime":1797044051.838072718,"UpdateTime":null}]}'

describe('truncateEpochPrecision', () => {
    test('cuts a timestamp back to milliseconds and leaves the rest of the body alone', () => {
        expect(truncateEpochPrecision(NANOSECONDS)).toBe(
            '{"TableList":[{"Name":"t1","DatabaseName":"db","CreateTime":1797044051.838,"UpdateTime":null}]}',
        )
        expect(truncateEpochPrecision('{"CreateTime":1797044051.838,"LastAccessTime":1797044051}')).toBe(
            '{"CreateTime":1797044051.838,"LastAccessTime":1797044051}',
        )
    })

    test('touches only keys that name a time, never a string value or another number', () => {
        const body = '{"Ratio":0.123456789,"Description":"\\"CreateTime\\":1.123456789","Name":"CreateTime: 1.123456789"}'
        expect(truncateEpochPrecision(body)).toBe(body)
    })
})

describe('readingOverpreciseEpochs', () => {
    test('the SDK alone refuses a nanosecond timestamp', async () => {
        await expect(glueAnswering(NANOSECONDS).send(new GetTablesCommand({DatabaseName: 'db'}))).rejects.toThrow(
            'Epoch timestamps must be expressed as floating point numbers',
        )
    })

    test('lets the SDK read the table, with the time kept to the millisecond', async () => {
        const glue = readingOverpreciseEpochs(glueAnswering(NANOSECONDS))

        const result = await glue.send(new GetTablesCommand({DatabaseName: 'db'}))

        expect(result.TableList?.map((table) => table.Name)).toEqual(['t1'])
        expect(result.TableList?.[0].CreateTime?.toISOString()).toBe('2026-12-12T02:54:11.838Z')
    })

    test('reads a single table and a body that needs no change', async () => {
        const table = await readingOverpreciseEpochs(
            glueAnswering('{"Table":{"Name":"t1","DatabaseName":"db","CreateTime":1797044051.838072718}}'),
        ).send(new GetTableCommand({DatabaseName: 'db', Name: 't1'}))
        expect(table.Table?.Name).toBe('t1')

        const plain = await readingOverpreciseEpochs(
            glueAnswering('{"TableList":[{"Name":"t2","CreateTime":1797044051.838}]}'),
        ).send(new GetTablesCommand({DatabaseName: 'db'}))
        expect(plain.TableList?.[0].Name).toBe('t2')
    })
})
