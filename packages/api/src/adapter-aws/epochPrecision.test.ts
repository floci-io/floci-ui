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

    test('reads a timestamp whatever the spacing around the colon', () => {
        expect(truncateEpochPrecision('{\n  "CreateTime" : 1797044051.838072718\n}')).toBe('{\n  "CreateTime" : 1797044051.838\n}')
        expect(truncateEpochPrecision('{"CreateTime"\t:\n1797044051.838072718}')).toBe('{"CreateTime"\t:\n1797044051.838}')
    })

    test('cuts the value, not the digits, of a timestamp written with an exponent', () => {
        expect(truncateEpochPrecision('{"CreateTime":1.797044051838072718E9}')).toBe('{"CreateTime":1797044051.838}')
        expect(truncateEpochPrecision('{"CreateTime":1.797044051838072718e+9,"UpdateTime":17970440518380.72718e-4}')).toBe(
            '{"CreateTime":1797044051.838,"UpdateTime":1797044051.838}',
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

    test('reads a pretty-printed body and a timestamp written with an exponent', async () => {
        const pretty = await readingOverpreciseEpochs(
            glueAnswering('{\n  "TableList" : [ {\n    "Name" : "t1",\n    "CreateTime" : 1797044051.838072718\n  } ]\n}'),
        ).send(new GetTablesCommand({DatabaseName: 'db'}))
        expect(pretty.TableList?.[0].CreateTime?.toISOString()).toBe('2026-12-12T02:54:11.838Z')

        const exponent = await readingOverpreciseEpochs(
            glueAnswering('{"TableList":[{"Name":"t1","CreateTime":1.797044051838072718E9}]}'),
        ).send(new GetTablesCommand({DatabaseName: 'db'}))
        expect(exponent.TableList?.[0].CreateTime?.toISOString()).toBe('2026-12-12T02:54:11.838Z')
    })

    test('a body cut off after a 2xx header fails the way it does without the middleware', async () => {
        const cutOff = () => new GlueClient({
            region: 'us-east-1',
            endpoint: 'http://glue.test',
            credentials: {accessKeyId: 'test', secretAccessKey: 'test'},
            maxAttempts: 1,
            requestHandler: {
                handle: async () => ({response: {
                    statusCode: 200,
                    headers: {'content-type': 'application/x-amz-json-1.1'},
                    body: new ReadableStream({
                        pull: (controller) => controller.error(new Error('socket hang up')),
                    }),
                }}),
            } as never,
        })
        const failure = (glue: GlueClient) => glue.send(new GetTablesCommand({DatabaseName: 'db'})).then(
            () => { throw new Error('expected the read to fail') },
            (error: Error & {$response?: {statusCode?: number}}) => ({message: error.message, status: error.$response?.statusCode}),
        )

        const plain = await failure(cutOff())
        const wrapped = await failure(readingOverpreciseEpochs(cutOff()))

        expect(plain.status).toBe(200)
        expect(plain.message).toContain('Deserialization error')
        expect(wrapped).toEqual(plain)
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
