import {describe, expect, test} from 'bun:test'
import {Hono} from 'hono'
import {createApiApp} from './app'
import server from './index'

const KMS_ENCRYPT_URL = 'http://localhost/api/clouds/aws/services/kms/resources/key-1/encrypt'
const AZURE_KMS_DECRYPT_URL = 'http://localhost/api/clouds/azure/services/kms/resources/key-1/decrypt'
const OCI_KMS_SIGN_URL = 'http://localhost/api/clouds/oci/services/kms/resources/key-1/sign'
const OCI_KMS_VERIFY_URL = 'http://localhost/api/clouds/oci/services/kms/resources/key-1/verify'
const OCI_KMS_ROTATE_URL = 'http://localhost/api/clouds/oci/services/kms/resources/key-1/rotate'
const OCI_KMS_CANCEL_URL = 'http://localhost/api/clouds/oci/services/kms/resources/key-1/cancel-deletion'
const AZURE_KEY_RECOVER_URL = 'http://localhost/api/clouds/azure/services/kms/resources/app-key/recover'
const AZURE_KEY_PURGE_URL = 'http://localhost/api/clouds/azure/services/kms/resources/app-key/purge-deleted'
const AZURE_SECRET_RECOVER_URL = 'http://localhost/api/clouds/azure/services/secrets/resources/db-password/recover'
const AZURE_SECRET_PURGE_URL = 'http://localhost/api/clouds/azure/services/secrets/resources/db-password/purge-deleted'
const AZURE_CERTIFICATE_RECOVER_URL = 'http://localhost/api/clouds/azure/services/certificates/resources/app-tls/recover'
const AZURE_CERTIFICATE_PURGE_URL = 'http://localhost/api/clouds/azure/services/certificates/resources/app-tls/purge-deleted'
const AWS_SECRET_VALUE_URL = 'http://localhost/api/clouds/aws/services/secrets/resources/db-password/value'
const KMS_SCHEMA_URL = 'http://localhost/api/clouds/aws/services/kms/schema'
const PAYMENT_CRYPTOGRAPHY_EXPORT_URL =
    'http://localhost/api/clouds/aws/services/paymentcryptography/resources/key-1/export'
const TRUSTED_ORIGIN = 'http://localhost:4500'
const UNTRUSTED_ORIGIN = 'https://example.invalid'

describe('credentialed route CORS', () => {
    test('allows insights only from the console and trusted browser origins', async () => {
        const path = '/api/clouds/aws/services/database/resources/orders/insights'
        const url = 'http://console.local' + path
        const routes = new Hono()
        const handled: string[] = []
        routes.post('/:cloud/services/database/resources/:id/insights', async (c) => {
            const {action} = await c.req.json<{action: string}>()
            handled.push(action)
            return c.json({ok: true})
        })
        const app = createApiApp(routes)
        const post = (action: string, headers: Record<string, string> = {}) => app.fetch(new Request(url, {
            method: 'POST',
            headers: {'content-type': 'text/plain', ...headers},
            body: JSON.stringify({action}),
        }))

        for (const origin of [TRUSTED_ORIGIN, UNTRUSTED_ORIGIN, 'null']) {
            const preflight = await app.fetch(new Request(url, {
                method: 'OPTIONS',
                headers: {origin, 'access-control-request-method': 'POST'},
            }))
            expect(preflight.headers.get('access-control-allow-origin'))
                .toBe(origin === TRUSTED_ORIGIN ? TRUSTED_ORIGIN : null)
        }
        for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
            for (const action of ['detail', 'createReport']) {
                const response = await post(action, {origin})
                expect(response.status).toBe(403)
                expect(response.headers.get('access-control-allow-origin')).toBeNull()
            }
        }
        expect(handled).toEqual([])

        const trusted = await post('detail', {origin: TRUSTED_ORIGIN})
        expect(trusted.status).toBe(200)
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
        const proxied = await post('createReport', {origin: 'https://console.local', 'x-forwarded-proto': 'https'})
        expect(proxied.status).toBe(200)
        expect((await post('overview')).status).toBe(200)
        expect(handled).toEqual(['detail', 'createReport', 'overview'])
    })

    test('allows a trusted KMS crypto preflight', async () => {
        const res = await server.fetch(new Request(KMS_ENCRYPT_URL, {
            method: 'OPTIONS',
            headers: {
                origin: TRUSTED_ORIGIN,
                'access-control-request-method': 'POST',
                'access-control-request-headers': 'content-type',
            },
        }))

        expect(res.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
        expect(res.headers.get('access-control-allow-methods')).toContain('POST')
    })

    test('answers a secret value preflight only from a trusted origin', async () => {
        for (const method of ['GET', 'PUT']) {
            for (const origin of [TRUSTED_ORIGIN, UNTRUSTED_ORIGIN, 'null']) {
                const res = await server.fetch(new Request(AWS_SECRET_VALUE_URL, {
                    method: 'OPTIONS',
                    headers: {origin, 'access-control-request-method': method},
                }))
                expect(res.headers.get('access-control-allow-origin')).toBe(origin === TRUSTED_ORIGIN ? TRUSTED_ORIGIN : null)
            }
        }
    })

    test('does not allow an untrusted or null KMS crypto origin', async () => {
        for (const url of [KMS_ENCRYPT_URL, AZURE_KMS_DECRYPT_URL, OCI_KMS_SIGN_URL, OCI_KMS_VERIFY_URL]) {
            for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
                const res = await server.fetch(new Request(url, {
                    method: 'OPTIONS',
                    headers: {origin, 'access-control-request-method': 'POST'},
                }))
                expect(res.headers.get('access-control-allow-origin')).toBeNull()
            }
        }
    })

    test('restricts OCI signing and verification on real requests', async () => {
        for (const url of [OCI_KMS_SIGN_URL, OCI_KMS_VERIFY_URL]) {
            for (const origin of [TRUSTED_ORIGIN, UNTRUSTED_ORIGIN]) {
                const res = await server.fetch(new Request(url, {
                    method: 'POST',
                    headers: {origin, 'content-type': 'application/json'},
                    body: JSON.stringify({}),
                }))
                expect(res.headers.get('access-control-allow-origin')).toBe(
                    origin === TRUSTED_ORIGIN ? TRUSTED_ORIGIN : null,
                )
            }
        }
    })

    test('blocks untrusted browser origins before bodyless key mutations run', async () => {
        const routes = new Hono()
        let mutations = 0
        routes.post('/:cloud/services/kms/resources/:id/rotate', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/kms/resources/:id/cancel-deletion', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/kms/resources/:id/recover', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/kms/resources/:id/purge-deleted', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/secrets/resources/:id/recover', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/secrets/resources/:id/purge-deleted', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/certificates/resources/:id/recover', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/certificates/resources/:id/purge-deleted', (c) => {
            mutations += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        for (const url of [OCI_KMS_ROTATE_URL, OCI_KMS_CANCEL_URL, AZURE_KEY_RECOVER_URL, AZURE_KEY_PURGE_URL, AZURE_SECRET_RECOVER_URL, AZURE_SECRET_PURGE_URL, AZURE_CERTIFICATE_RECOVER_URL, AZURE_CERTIFICATE_PURGE_URL]) {
            const preflight = await app.fetch(new Request(url, {
                method: 'OPTIONS',
                headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'POST'},
            }))
            expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

            for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
                const response = await app.fetch(new Request(url, {method: 'POST', headers: {origin}}))
                expect(response.status).toBe(403)
            }
            const trusted = await app.fetch(new Request(url, {method: 'POST', headers: {origin: TRUSTED_ORIGIN}}))
            expect(trusted.status).toBe(200)
            expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
            const sameOrigin = await app.fetch(new Request(url, {method: 'POST', headers: {origin: 'http://localhost'}}))
            expect(sameOrigin.status).toBe(200)
        }
        expect(mutations).toBe(16)
    })

    test('applies the allow-list to a real KMS crypto request', async () => {
        const body = JSON.stringify({})
        const trusted = await server.fetch(new Request(KMS_ENCRYPT_URL, {
            method: 'POST',
            headers: {origin: TRUSTED_ORIGIN, 'content-type': 'application/json'},
            body,
        }))
        const untrusted = await server.fetch(new Request(KMS_ENCRYPT_URL, {
            method: 'POST',
            headers: {origin: UNTRUSTED_ORIGIN, 'content-type': 'application/json'},
            body,
        }))

        expect(trusted.status).toBe(400)
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
        expect(untrusted.status).toBe(400)
        expect(untrusted.headers.get('access-control-allow-origin')).toBeNull()
    })

    test('keeps same-origin requests usable and unrelated routes permissive', async () => {
        const sameOrigin = await server.fetch(new Request(KMS_ENCRYPT_URL, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({}),
        }))
        const unrelated = await server.fetch(new Request('http://localhost/api/clouds', {
            headers: {origin: UNTRUSTED_ORIGIN},
        }))

        expect(sameOrigin.status).toBe(400)
        expect(sameOrigin.headers.get('access-control-allow-origin')).toBeNull()
        expect(unrelated.status).toBe(200)
        expect(unrelated.headers.get('access-control-allow-origin')).toBe('*')
    })

    test('does not serve the payment cryptography export to another origin', async () => {
        // The route hands the key's material to the browser, so a page in the
        // user's browser must not be able to read it back.
        const preflight = await server.fetch(new Request(PAYMENT_CRYPTOGRAPHY_EXPORT_URL, {
            method: 'OPTIONS',
            headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'POST'},
        }))
        expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

        for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
            const response = await server.fetch(new Request(PAYMENT_CRYPTOGRAPHY_EXPORT_URL, {
                method: 'POST',
                headers: {origin, 'content-type': 'text/plain'},
                body: JSON.stringify({wrappingKeyArn: 'key/arn:aws:payment-cryptography:us-east-1:000000000000:key/1'}),
            }))
            expect(response.headers.get('access-control-allow-origin')).toBeNull()
        }

        const trusted = await server.fetch(new Request(PAYMENT_CRYPTOGRAPHY_EXPORT_URL, {
            method: 'POST',
            headers: {origin: TRUSTED_ORIGIN, 'content-type': 'application/json'},
            body: JSON.stringify({wrappingKeyArn: 'key/arn:aws:payment-cryptography:us-east-1:000000000000:key/1'}),
        }))
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
    })

    test('refuses a cross-origin write that changes who may use the key', async () => {
        const routes = new Hono()
        let writes = 0
        routes.post('/:cloud/services/paymentcryptography/resources/:id/policy', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/paymentcryptography/resources/:id/replication', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        for (const path of ['policy', 'replication']) {
            const url = `http://localhost/api/clouds/aws/services/paymentcryptography/resources/key-1/${path}`
            const preflight = await app.fetch(new Request(url, {
                method: 'OPTIONS',
                headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'POST'},
            }))
            expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

            for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
                const response = await app.fetch(new Request(url, {method: 'POST', headers: {origin}}))
                expect(response.status).toBe(403)
            }
            const trusted = await app.fetch(new Request(url, {method: 'POST', headers: {origin: TRUSTED_ORIGIN}}))
            expect(trusted.status).toBe(200)
        }
        expect(writes).toBe(2)
    })

    test('refuses a cross-origin write that makes a key, because a key may be made by importing a block', async () => {
        const routes = new Hono()
        let writes = 0
        routes.post('/:cloud/services/paymentcryptography/resources', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        routes.post('/:cloud/services/s3/resources', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources'
        const preflight = await app.fetch(new Request(url, {
            method: 'OPTIONS',
            headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'POST'},
        }))
        expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

        for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
            const response = await app.fetch(new Request(url, {method: 'POST', headers: {origin}}))
            expect(response.status).toBe(403)
        }
        const trusted = await app.fetch(new Request(url, {method: 'POST', headers: {origin: TRUSTED_ORIGIN}}))
        expect(trusted.status).toBe(200)

        // The refusal is about a payment cryptography key: another service's
        // create route is not a key and stays permissive.
        const other = await app.fetch(new Request(
            'http://localhost/api/clouds/aws/services/s3/resources',
            {method: 'POST', headers: {origin: UNTRUSTED_ORIGIN}},
        ))
        expect(other.status).toBe(200)
        expect(other.headers.get('access-control-allow-origin')).toBe('*')
        expect(writes).toBe(2)
    })

    test('refuses a cross-origin delete of a key, because it takes the key away', async () => {
        const routes = new Hono()
        let deletes = 0
        routes.delete('/:cloud/services/paymentcryptography/resources/:id', (c) => {
            deletes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        // The delete is a request without a body and without a header of its
        // own, so the browser sends it without asking first: the refusal is
        // what stops it.
        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources/key%2Fabc1234'
        const preflight = await app.fetch(new Request(url, {
            method: 'OPTIONS',
            headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'DELETE'},
        }))
        expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

        for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
            const response = await app.fetch(new Request(url, {method: 'DELETE', headers: {origin}}))
            expect(response.status).toBe(403)
        }
        const trusted = await app.fetch(new Request(url, {method: 'DELETE', headers: {origin: TRUSTED_ORIGIN}}))
        expect(trusted.status).toBe(200)
        expect(deletes).toBe(1)
    })

    test('refuses a cross-origin write of the tags of a key', async () => {
        const routes = new Hono()
        let writes = 0
        routes.patch('/:cloud/services/paymentcryptography/resources/:id/tags', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        // The tags are written on the key, and the write is on a row of the key,
        // so the row rule closes it with the row.
        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources/key%2Fabc1234/tags'
        const preflight = await app.fetch(new Request(url, {
            method: 'OPTIONS',
            headers: {origin: UNTRUSTED_ORIGIN, 'access-control-request-method': 'PATCH'},
        }))
        expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

        const trusted = await app.fetch(new Request(url, {
            method: 'OPTIONS',
            headers: {origin: TRUSTED_ORIGIN, 'access-control-request-method': 'PATCH'},
        }))
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
        expect(writes).toBe(0)
    })

    test('does not serve the list of the account keys to another origin', async () => {
        const routes = new Hono()
        routes.get('/:cloud/services/paymentcryptography/resources', (c) => c.json({items: []}))
        const app = createApiApp(routes)

        // The create route is the path of the collection, so the rule that
        // refuses the create refuses the read with it: a hostile page should
        // not learn which keys the account holds.
        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources'
        const response = await app.fetch(new Request(url, {headers: {origin: UNTRUSTED_ORIGIN}}))
        expect(response.headers.get('access-control-allow-origin')).toBeNull()

        const trusted = await app.fetch(new Request(url, {headers: {origin: TRUSTED_ORIGIN}}))
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
    })

    test('refuses a cross-origin export, so a request that does not ask first is refused too', async () => {
        const routes = new Hono()
        let exports = 0
        routes.post('/:cloud/services/paymentcryptography/resources/:id/export', (c) => {
            exports += 1
            return c.json({keyMaterial: 'D0112P0'})
        })
        const app = createApiApp(routes)

        // A request with a simple content type asks nothing first, so the
        // refusal is the only thing that stops it: the material of the key
        // would be read out of the account.
        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources/key%2Fabc1234/export'
        const response = await app.fetch(new Request(url, {
            method: 'POST',
            headers: {origin: UNTRUSTED_ORIGIN, 'content-type': 'text/plain'},
            body: '{}',
        }))
        expect(response.status).toBe(403)
        expect(exports).toBe(0)

        const trusted = await app.fetch(new Request(url, {
            method: 'POST',
            headers: {origin: TRUSTED_ORIGIN, 'content-type': 'application/json'},
            body: '{}',
        }))
        expect(trusted.status).toBe(200)
        expect(exports).toBe(1)
    })

    test('does not serve the list of the account KMS keys to another origin', async () => {
        const routes = new Hono()
        routes.get('/:cloud/services/kms/resources', (c) => c.json({items: []}))
        const app = createApiApp(routes)

        // The list says which keys the account holds, and a hostile page should
        // not learn that.
        const url = 'http://localhost/api/clouds/aws/services/kms/resources'
        const response = await app.fetch(new Request(url, {headers: {origin: UNTRUSTED_ORIGIN}}))
        expect(response.headers.get('access-control-allow-origin')).toBeNull()

        const trusted = await app.fetch(new Request(url, {headers: {origin: TRUSTED_ORIGIN}}))
        expect(trusted.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN)
    })

    test('refuses a cross-origin delete of a KMS key', async () => {
        const routes = new Hono()
        let deletes = 0
        routes.delete('/:cloud/services/kms/resources/:id', (c) => {
            deletes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        const url = 'http://localhost/api/clouds/aws/services/kms/resources/key-1'
        for (const origin of [UNTRUSTED_ORIGIN, 'null']) {
            const response = await app.fetch(new Request(url, {method: 'DELETE', headers: {origin}}))
            expect(response.status).toBe(403)
        }
        const trusted = await app.fetch(new Request(url, {method: 'DELETE', headers: {origin: TRUSTED_ORIGIN}}))
        expect(trusted.status).toBe(200)
        expect(deletes).toBe(1)
    })

    test('the console reached by the loopback address is trusted as well', async () => {
        const routes = new Hono()
        routes.get('/:cloud/services/paymentcryptography/resources', (c) => c.json({items: []}))
        const app = createApiApp(routes)

        // The dev server serves the console by the address as well as by the
        // name, so a console opened by the address is the console the operator
        // asked for.
        const url = 'http://localhost/api/clouds/aws/services/paymentcryptography/resources'
        const response = await app.fetch(new Request(url, {headers: {origin: 'http://127.0.0.1:4500'}}))
        expect(response.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:4500')
    })

    test('a console behind a proxy that ends the TLS may drive its own keys', async () => {
        const routes = new Hono()
        let writes = 0
        routes.post('/:cloud/services/paymentcryptography/resources/:id/usage', (c) => {
            writes += 1
            return c.json({ok: true})
        })
        const app = createApiApp(routes)

        // The browser reaches the console by https and the proxy forwards the
        // request over http, so the origin of the request is not the origin
        // the browser had. The proxy says which scheme it was.
        const response = await app.fetch(new Request(
            'http://console.example.invalid/api/clouds/aws/services/paymentcryptography/resources/key-1/usage',
            {
                method: 'POST',
                headers: {
                    origin: 'https://console.example.invalid',
                    host: 'console.example.invalid',
                    'x-forwarded-proto': 'https',
                },
            },
        ))
        expect(response.status).toBe(200)
        expect(writes).toBe(1)
    })

    test('a console behind a proxy that says nothing about the scheme is refused until it is allow-listed', async () => {
        const routes = new Hono()
        let writes = 0
        routes.post('/:cloud/services/paymentcryptography/resources/:id/usage', (c) => {
            writes += 1
            return c.json({ok: true})
        })

        // The proxy does not say which scheme it was, so the origin of the
        // request is the one the console is not reached by, and the console's
        // own origin is named in the allow-list.
        const url = 'http://console.example.invalid/api/clouds/aws/services/paymentcryptography/resources/key-1/usage'
        const headers = {origin: 'https://console.example.invalid', host: 'console.example.invalid'}
        const before = process.env.CORS_ALLOWED_ORIGINS
        process.env.CORS_ALLOWED_ORIGINS = 'https://console.example.invalid'
        try {
            const app = createApiApp(routes)
            const response = await app.fetch(new Request(url, {method: 'POST', headers}))
            expect(response.status).toBe(200)
            expect(writes).toBe(1)
        } finally {
            if (before === undefined) delete process.env.CORS_ALLOWED_ORIGINS
            else process.env.CORS_ALLOWED_ORIGINS = before
        }
    })

    test('keeps existing non-crypto KMS routes permissive', async () => {
        const schema = await server.fetch(new Request(KMS_SCHEMA_URL, {
            headers: {origin: UNTRUSTED_ORIGIN},
        }))

        expect(schema.status).toBe(200)
        expect(schema.headers.get('access-control-allow-origin')).toBe('*')
    })
})

describe('production server wiring', () => {
    test('hands the Bun server to routes that extend their request timeout', async () => {
        // A storage adapter without emptyBucket answers 501 once the route got its
        // server binding; without the binding the route refuses with a 500.
        const res = await server.fetch(
            new Request('http://localhost/api/clouds/azure/services/storage/resources/logs/empty', {method: 'POST'}),
            {timeout() {}},
        )

        expect(res.status).toBe(501)
    })
})
