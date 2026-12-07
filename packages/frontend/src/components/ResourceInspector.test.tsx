import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {ReactElement} from 'react'
import {beforeEach, describe, expect, test, vi} from 'vitest'
import {ResourceInspector} from './ResourceInspector'
import {COPY_REFUSED_MESSAGE} from '@/lib/useCopyToClipboard'
import type {CloudResource, LambdaTrigger, StorageObject} from '@/types/resource'

const {listLambdaTriggers, listCloudResources, createLambdaTrigger, deleteLambdaTrigger} = vi.hoisted(() => ({
    listLambdaTriggers: vi.fn(),
    listCloudResources: vi.fn(),
    createLambdaTrigger: vi.fn(),
    deleteLambdaTrigger: vi.fn(),
}))

vi.mock('@/api/cloudProxyClient', () => ({
    listLambdaTriggers,
    listCloudResources,
    createLambdaTrigger,
    deleteLambdaTrigger,
}))

function renderWithClient(ui: ReactElement) {
    const qc = new QueryClient({
        defaultOptions: {
            queries: {retry: false},
        },
    })
    return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

const longNamedLambda: CloudResource = {
    id: 'dynamo-mesh-serverless-local-eventCommitCoordinator',
    name: 'dynamo-mesh-serverless-local-eventCommitCoordinator',
    cloud: 'aws',
    service: 'serverless',
    type: 'lambda',
    region: 'us-east-1',
    createdAt: '2026-09-24T18:00:00.000Z',
    metadata: {
        arn: 'arn:aws:lambda:us-east-1:000000000000:function:dynamo-mesh-serverless-local-eventCommitCoordinator',
        runtime: 'nodejs20.x',
        handler: 'index.handler',
        memorySize: 256,
        timeout: 30,
    },
}

describe('ResourceInspector Lambda Header and Triggers', () => {
    beforeEach(() => {
        listLambdaTriggers.mockReset()
        listCloudResources.mockReset()
        createLambdaTrigger.mockReset()
        deleteLambdaTrigger.mockReset()

        listLambdaTriggers.mockResolvedValue([])
        listCloudResources.mockResolvedValue([])
    })

    test('renders long lambda function name with single-line button and accurate trigger count', async () => {
        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        const heading = screen.getByRole('heading', {
            name: 'dynamo-mesh-serverless-local-eventCommitCoordinator',
        })
        expect(heading).toBeInTheDocument()
        expect(heading).toHaveStyle({textOverflow: 'ellipsis', whiteSpace: 'nowrap'})

        const triggerButton = await screen.findByRole('button', {
            name: /Register Trigger \(0\)/i,
        })
        expect(triggerButton).toBeInTheDocument()
        expect(triggerButton).toHaveStyle({whiteSpace: 'nowrap', flexShrink: '0'})
    })

    test('updates count when triggers exist', async () => {
        const mockTriggers: LambdaTrigger[] = [
            {
                id: 's3-trig-1',
                type: 's3',
                sourceArn: 'arn:aws:s3:::my-test-bucket',
                sourceName: 'my-test-bucket',
                status: 'Enabled',
                createdAt: '2026-09-24T18:10:00.000Z',
                details: {events: ['s3:ObjectCreated:*']},
            },
            {
                id: 'esm-1234',
                type: 'dynamodb',
                sourceArn: 'arn:aws:dynamodb:us-east-1:000000000000:table/orders/stream/2026',
                sourceName: 'orders',
                status: 'Enabled',
                createdAt: '2026-09-24T18:15:00.000Z',
                details: {batchSize: 100, startingPosition: 'LATEST'},
            },
        ]
        listLambdaTriggers.mockResolvedValue(mockTriggers)

        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        const triggerButton = await screen.findByRole('button', {
            name: /Register Trigger \(2\)/i,
        })
        expect(triggerButton).toBeInTheDocument()
    })

    test('toggling Register Trigger button opens and closes trigger panel above inspector-grid', async () => {
        const user = userEvent.setup()
        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        const triggerButton = await screen.findByRole('button', {
            name: /Register Trigger \(0\)/i,
        })

        // Initially trigger panel is not visible
        expect(screen.queryByText(/Trigger Source/i)).not.toBeInTheDocument()

        // Click button to open trigger panel
        await user.click(triggerButton)

        await waitFor(() => {
            expect(screen.getByText(/Trigger Source/i)).toBeInTheDocument()
        })
        expect(screen.getByText(`Add Trigger to ${longNamedLambda.name}`)).toBeInTheDocument()

        // Click again to collapse
        await user.click(triggerButton)

        await waitFor(() => {
            expect(screen.queryByText(/Trigger Source/i)).not.toBeInTheDocument()
        })
    })

    test('does not show Register Trigger button for non-AWS clouds or non-lambda services', () => {
        const gcpLambda: CloudResource = {
            ...longNamedLambda,
            cloud: 'gcp',
        }

        renderWithClient(
            <ResourceInspector
                resource={gcpLambda}
                cloud="gcp"
                runtimeReachable={true}
            />,
        )

        expect(screen.queryByRole('button', {name: /Register Trigger/i})).not.toBeInTheDocument()
    })

    test('Table tab names keys in sentence case and shows readable values', async () => {
        const user = userEvent.setup()
        renderWithClient(
            <ResourceInspector
                resource={{
                    id: 'orders',
                    name: 'orders',
                    cloud: 'aws',
                    service: 'messaging',
                    type: 'queue',
                    region: 'us-east-1',
                    createdAt: null,
                    metadata: {
                        tagsUnavailable: false,
                        securityGroupIds: [],
                        subnetIds: ['subnet-a', 'subnet-b'],
                        attributes: {},
                        redrivePolicy: {maxReceiveCount: 3},
                        KMSKeyId: 'alias/aws/sqs',
                        VPCId: 'vpc-1',
                        DBInstanceIdentifier: 'db-1',
                        aliases: [null, 'orders-alias'],
                    },
                }}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        await user.click(screen.getByRole('tab', {name: 'Table'}))
        const panel = within(screen.getByRole('tabpanel', {name: 'Table'}))
        const valueOf = (label: string) => panel.getByText(label).nextElementSibling?.textContent

        expect(valueOf('Tags unavailable')).toBe('No')
        expect(valueOf('Security group IDs')).toBe('None')
        expect(valueOf('Subnet IDs')).toBe('subnet-a, subnet-b')
        expect(valueOf('Attributes')).toBe('None')
        expect(valueOf('Redrive policy')).toBe('{"maxReceiveCount":3}')
        expect(valueOf('KMS key ID')).toBe('alias/aws/sqs')
        expect(valueOf('VPC ID')).toBe('vpc-1')
        expect(valueOf('DB instance identifier')).toBe('db-1')
        expect(valueOf('Aliases')).toBe('null, orders-alias')
    })

    test('switches between Plain Text, JSON, and Table tabs', async () => {
        const user = userEvent.setup()
        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        // Default tab is Plain Text
        const plainTab = screen.getByRole('tab', {name: 'Plain Text'})
        expect(plainTab).toHaveClass('active')
        expect(plainTab).toHaveAttribute('aria-selected', 'true')
        expect(plainTab).toHaveAttribute('aria-controls', 'inspector-tabpanel-plain')
        expect(screen.getByRole('tabpanel', {name: 'Plain Text'})).toBeInTheDocument()
        expect(screen.getByText('Lambda Details')).toBeInTheDocument()
        expect(screen.getByText('Cloud')).toBeInTheDocument()

        // Switch to JSON tab
        const jsonTab = screen.getByRole('tab', {name: 'JSON'})
        expect(jsonTab).toHaveAttribute('aria-selected', 'false')
        await user.click(jsonTab)
        expect(jsonTab).toHaveClass('active')
        expect(jsonTab).toHaveAttribute('aria-selected', 'true')
        expect(screen.getByRole('tabpanel', {name: 'JSON'})).toBeInTheDocument()
        expect(screen.queryByText('Lambda Details')).not.toBeInTheDocument()
        expect(screen.getByText(new RegExp(longNamedLambda.metadata.arn as string))).toBeInTheDocument()

        // Switch to Table tab
        const tableTab = screen.getByRole('tab', {name: 'Table'})
        expect(tableTab).toHaveAttribute('aria-selected', 'false')
        await user.click(tableTab)
        expect(tableTab).toHaveClass('active')
        expect(tableTab).toHaveAttribute('aria-selected', 'true')
        expect(screen.getByRole('tabpanel', {name: 'Table'})).toBeInTheDocument()
        expect(screen.queryByText('Lambda Details')).not.toBeInTheDocument()
        expect(screen.getByText('ARN')).toBeInTheDocument()

        // Switch back to Plain Text tab
        await user.click(plainTab)
        expect(plainTab).toHaveClass('active')
        expect(plainTab).toHaveAttribute('aria-selected', 'true')
        expect(screen.getByText('Lambda Details')).toBeInTheDocument()
    })

    test('copies JSON data to clipboard when Copy button is clicked in JSON tab', async () => {
        const user = userEvent.setup()
        const writeTextMock = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText: writeTextMock,
            },
            configurable: true,
        })

        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        // Switch to JSON tab
        const jsonTab = screen.getByRole('tab', {name: 'JSON'})
        await user.click(jsonTab)

        const copyButton = screen.getByRole('button', {name: /Copy/i})
        expect(copyButton).toBeInTheDocument()

        await user.click(copyButton)
        expect(writeTextMock).toHaveBeenCalledWith(JSON.stringify(longNamedLambda.metadata, null, 2))
        expect(await screen.findByText('Copied')).toBeInTheDocument()
    })

    test('handles failed clipboard write gracefully without confirming copied', async () => {
        const user = userEvent.setup()
        const writeTextMock = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText: writeTextMock,
            },
            configurable: true,
        })

        renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        // Switch to JSON tab
        await user.click(screen.getByRole('tab', {name: 'JSON'}))

        const copyButton = screen.getByRole('button', {name: /Copy/i})
        await user.click(copyButton)

        expect(writeTextMock).toHaveBeenCalled()
        expect(await screen.findByRole('alert')).toHaveTextContent(COPY_REFUSED_MESSAGE)
        expect(screen.queryByText('Copied')).not.toBeInTheDocument()
        expect(screen.getByRole('button', {name: /Copy/i})).toBeInTheDocument()
    })

    test('says so when the clipboard refuses the JSON of a storage object', async () => {
        const user = userEvent.setup()
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))},
            configurable: true,
        })

        const bucket: CloudResource = {...longNamedLambda, id: 'bucket', name: 'bucket', service: 'storage'}
        const object: StorageObject = {
            name: 'first.txt', key: 'first.txt', type: 'object', size: 1,
            lastModified: null, metadata: {contentType: 'text/plain'},
        }
        renderWithClient(<ResourceInspector resource={bucket} object={object} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: 'Copy'}))

        expect(await screen.findByRole('alert')).toHaveTextContent(COPY_REFUSED_MESSAGE)
    })

    test('clears the refusal when another resource is selected', async () => {
        const user = userEvent.setup()
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))},
            configurable: true,
        })

        const {rerender} = renderWithClient(<ResourceInspector resource={longNamedLambda} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: 'Copy'}))
        expect(await screen.findByRole('alert')).toHaveTextContent(COPY_REFUSED_MESSAGE)

        rerender(
            <QueryClientProvider client={new QueryClient()}>
                <ResourceInspector resource={{...longNamedLambda, id: 'next-lambda', name: 'next-lambda'}} />
            </QueryClientProvider>,
        )

        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    test('clears the refusal when a later copy succeeds', async () => {
        const user = userEvent.setup()
        const writeTextMock = vi.fn()
            .mockRejectedValueOnce(new Error('Clipboard permission denied'))
            .mockResolvedValueOnce(undefined)
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: writeTextMock},
            configurable: true,
        })

        renderWithClient(<ResourceInspector resource={longNamedLambda} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: 'Copy'}))
        expect(await screen.findByRole('alert')).toHaveTextContent(COPY_REFUSED_MESSAGE)

        await user.click(screen.getByRole('button', {name: 'Copy'}))

        expect(await screen.findByText('Copied')).toBeInTheDocument()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    test('resets copied state when resource selection changes', async () => {
        const user = userEvent.setup()
        const writeTextMock = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText: writeTextMock,
            },
            configurable: true,
        })

        const {rerender} = renderWithClient(
            <ResourceInspector
                resource={longNamedLambda}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: /Copy/i}))
        expect(await screen.findByText('Copied')).toBeInTheDocument()

        const otherLambda: CloudResource = {
            ...longNamedLambda,
            id: 'other-lambda',
            name: 'other-lambda',
        }

        rerender(
            <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
                <ResourceInspector
                    resource={otherLambda}
                    cloud="aws"
                    runtimeReachable={true}
                />
            </QueryClientProvider>,
        )

        expect(screen.queryByText('Copied')).not.toBeInTheDocument()
        expect(screen.getByRole('button', {name: /Copy/i})).toBeInTheDocument()
    })

    test('does not confirm a pending copy after selecting another resource', async () => {
        const user = userEvent.setup()
        let resolveWrite!: () => void
        const writeTextMock = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
            resolveWrite = resolve
        }))
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: writeTextMock},
            configurable: true,
        })

        const {rerender} = renderWithClient(<ResourceInspector resource={longNamedLambda} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: 'Copy'}))
        expect(writeTextMock).toHaveBeenCalledWith(JSON.stringify(longNamedLambda.metadata, null, 2))

        const nextResource = {...longNamedLambda, id: 'next-lambda', name: 'next-lambda'}
        rerender(
            <QueryClientProvider client={new QueryClient()}>
                <ResourceInspector resource={nextResource} />
            </QueryClientProvider>,
        )
        await act(async () => resolveWrite())

        expect(screen.getByRole('button', {name: 'Copy'})).toBeInTheDocument()
        expect(screen.queryByText('Copied')).not.toBeInTheDocument()
    })

    test('does not confirm a pending copy after selecting another storage object', async () => {
        const user = userEvent.setup()
        let resolveWrite!: () => void
        const writeTextMock = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
            resolveWrite = resolve
        }))
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: writeTextMock},
            configurable: true,
        })

        const bucket: CloudResource = {...longNamedLambda, id: 'bucket', name: 'bucket', service: 'storage'}
        const firstObject: StorageObject = {
            name: 'first.txt', key: 'first.txt', type: 'object', size: 1,
            lastModified: null, metadata: {contentType: 'text/plain'},
        }
        const {rerender} = renderWithClient(<ResourceInspector resource={bucket} object={firstObject} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        await user.click(screen.getByRole('button', {name: 'Copy'}))

        rerender(
            <QueryClientProvider client={new QueryClient()}>
                <ResourceInspector resource={bucket} object={{...firstObject, key: 'second.txt', name: 'second.txt'}} />
            </QueryClientProvider>,
        )
        await act(async () => resolveWrite())

        expect(screen.getByRole('button', {name: 'Copy'})).toBeInTheDocument()
        expect(screen.queryByText('Copied')).not.toBeInTheDocument()
    })

    test('ignores an earlier clipboard write when a later copy is pending', async () => {
        const user = userEvent.setup()
        const resolveWrites: Array<() => void> = []
        const writeTextMock = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
            resolveWrites.push(resolve)
        }))
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: writeTextMock},
            configurable: true,
        })

        renderWithClient(<ResourceInspector resource={longNamedLambda} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        const copyButton = screen.getByRole('button', {name: 'Copy'})
        await user.click(copyButton)
        await user.click(copyButton)
        expect(writeTextMock).toHaveBeenCalledTimes(2)

        await act(async () => resolveWrites[0]())
        expect(screen.getByRole('button', {name: 'Copy'})).toBeInTheDocument()

        await act(async () => resolveWrites[1]())
        expect(screen.getByRole('button', {name: 'Copied'})).toBeInTheDocument()
    })

    test('keeps copied feedback for a full interval after the latest copy', async () => {
        const user = userEvent.setup()
        Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: vi.fn().mockResolvedValue(undefined)},
            configurable: true,
        })

        renderWithClient(<ResourceInspector resource={longNamedLambda} />)
        await user.click(screen.getByRole('tab', {name: 'JSON'}))

        vi.useFakeTimers()
        try {
            await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Copy'})) })
            expect(screen.getByRole('button', {name: 'Copied'})).toBeInTheDocument()
            act(() => vi.advanceTimersByTime(1000))

            await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Copied'})) })
            act(() => vi.advanceTimersByTime(500))
            expect(screen.getByRole('button', {name: 'Copied'})).toBeInTheDocument()
            act(() => vi.advanceTimersByTime(1000))
            expect(screen.getByRole('button', {name: 'Copy'})).toBeInTheDocument()
        } finally {
            vi.useRealTimers()
        }
    })

    test('keeps log inspection panels mounted across metadata tab switching for log groups', async () => {
        const user = userEvent.setup()
        const logGroupResource: CloudResource = {
            id: '/aws/lambda/test-function',
            name: '/aws/lambda/test-function',
            cloud: 'aws',
            service: 'logs',
            type: 'log-group',
            region: 'us-east-1',
            createdAt: '2026-09-30T00:00:00.000Z',
            metadata: {arn: 'arn:aws:logs:us-east-1:000000000000:log-group:/aws/lambda/test-function'},
        }

        renderWithClient(
            <ResourceInspector
                resource={logGroupResource}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        // Logs Query Panel and Streams Panel should be present (each loads as its own chunk)
        expect(await screen.findByText('Insights query')).toBeInTheDocument()
        expect(await screen.findByText('Streams & events')).toBeInTheDocument()

        // Switch to JSON tab
        await user.click(screen.getByRole('tab', {name: 'JSON'}))
        expect(screen.getByText('Insights query')).toBeInTheDocument()
        expect(screen.getByText('Streams & events')).toBeInTheDocument()

        // Switch to Table tab
        await user.click(screen.getByRole('tab', {name: 'Table'}))
        expect(screen.getByText('Insights query')).toBeInTheDocument()
        expect(screen.getByText('Streams & events')).toBeInTheDocument()
    })

    test('renders storage object inspector with tabs and accessible attributes', async () => {
        const user = userEvent.setup()
        const s3Bucket: CloudResource = {
            id: 'my-bucket',
            name: 'my-bucket',
            cloud: 'aws',
            service: 'storage',
            type: 's3',
            region: 'us-east-1',
            createdAt: '2026-09-30T00:00:00.000Z',
            metadata: {},
        }
        const storageObj: StorageObject = {
            name: 'sample.txt',
            key: 'folder/sample.txt',
            type: 'object',
            size: 1024,
            lastModified: '2026-09-30T10:00:00Z',
            metadata: {contentType: 'text/plain'},
        }

        renderWithClient(
            <ResourceInspector
                resource={s3Bucket}
                object={storageObj}
                cloud="aws"
                runtimeReachable={true}
            />,
        )

        const plainTab = screen.getByRole('tab', {name: 'Plain Text'})
        const jsonTab = screen.getByRole('tab', {name: 'JSON'})
        const tableTab = screen.getByRole('tab', {name: 'Table'})

        expect(plainTab).toHaveAttribute('aria-selected', 'true')
        expect(plainTab).toHaveAttribute('aria-controls', 'object-tabpanel-plain')
        expect(screen.getByRole('tabpanel', {name: 'Plain Text'})).toBeInTheDocument()
        expect(screen.getByText('folder/sample.txt')).toBeInTheDocument()

        // Switch to JSON tab
        await user.click(jsonTab)
        expect(jsonTab).toHaveAttribute('aria-selected', 'true')
        expect(jsonTab).toHaveAttribute('aria-controls', 'object-tabpanel-json')
        expect(screen.getByRole('tabpanel', {name: 'JSON'})).toBeInTheDocument()
        expect(screen.getByRole('button', {name: /Copy/i})).toBeInTheDocument()

        // Switch to Table tab
        await user.click(tableTab)
        expect(tableTab).toHaveAttribute('aria-selected', 'true')
        expect(tableTab).toHaveAttribute('aria-controls', 'object-tabpanel-table')
        expect(screen.getByRole('tabpanel', {name: 'Table'})).toBeInTheDocument()
    })
    test('cloud resource inspector tabs follow arrow key navigation', async () => {
        const user = userEvent.setup()
        renderWithClient(<ResourceInspector resource={longNamedLambda} cloud="aws" runtimeReachable={true}/>)

        screen.getByRole('tab', {name: 'Plain Text'}).focus()
        await user.keyboard('{ArrowRight}')

        expect(screen.getByRole('tab', {name: 'JSON'})).toHaveFocus()
        expect(screen.getByRole('tabpanel', {name: 'JSON'})).toBeInTheDocument()
    })

    test('renders SQS queue configuration details in plain text tab', () => {
        const sqsQueue: CloudResource = {
            id: 'orders-queue',
            name: 'orders-queue',
            cloud: 'aws',
            service: 'messaging',
            type: 'queue',
            region: null,
            createdAt: '2026-10-13T12:00:00.000Z',
            metadata: {
                arn: 'arn:aws:sqs:us-east-1:000000000000:orders-queue',
                visibilityTimeout: 45,
                messageRetentionPeriod: 86400,
                delaySeconds: 10,
                maximumMessageSize: 262144,
                receiveMessageWaitTimeSeconds: 20,
                messagesInFlight: 2,
                messagesDelayed: 0,
            },
        }

        renderWithClient(<ResourceInspector resource={sqsQueue} cloud="aws" runtimeReachable={true} />)

        expect(screen.getByText('Queue Details')).toBeInTheDocument()
        expect(screen.getByText('45s')).toBeInTheDocument()
        expect(screen.getByText('86400s')).toBeInTheDocument()
        expect(screen.getByText('10s')).toBeInTheDocument()
        expect(screen.getByText('20s')).toBeInTheDocument()
        expect(screen.getByText('256.0 KB')).toBeInTheDocument()
    })

    test('renders OCI Queue visibility, dead letter settings, and stats', () => {
        const ociQueue: CloudResource = {
            id: 'ocid1.queue.oc1.iad.aaaa',
            name: 'orders',
            cloud: 'oci',
            service: 'messaging',
            type: 'queue',
            region: 'us-ashburn-1',
            createdAt: null,
            metadata: {
                visibilityInSeconds: 45,
                retentionInSeconds: 3600,
                deadLetterQueueDeliveryCount: 3,
                approximateMessages: 2,
                messagesInFlight: 1,
                deadLetterMessages: 4,
            },
        }

        renderWithClient(<ResourceInspector resource={ociQueue} cloud="oci" runtimeReachable={true} />)

        expect(screen.getByText('Queue Details')).toBeInTheDocument()
        expect(screen.getByText('45s')).toBeInTheDocument()
        expect(screen.getByText('3600s')).toBeInTheDocument()
        expect(screen.getByText('Dead Letter Delivery Count')).toBeInTheDocument()
        expect(screen.getByText('Dead Letter Messages')).toBeInTheDocument()
        expect(screen.getByText('Visible Messages')).toBeInTheDocument()
    })
})

describe('ResourceInspector bucket versioning', () => {
    const bucket = (versioning: string): CloudResource => ({
        id: 'logs',
        name: 'logs',
        cloud: 'aws',
        service: 'storage',
        type: 'bucket',
        region: null,
        createdAt: null,
        metadata: {versioning},
    })

    for (const [state, shown] of [
        ['Enabled', 'Enabled'],
        ['Suspended', 'Suspended'],
        ['Disabled', 'Disabled'],
        ['Unknown', 'Unknown (could not be read)'],
    ]) {
        test(`shows ${state} versioning as ${shown}`, () => {
            renderWithClient(<ResourceInspector resource={bucket(state)} cloud="aws" runtimeReachable serviceName="S3 Storage"/>)

            const label = screen.getByText('Versioning')
            expect(label.parentElement).toHaveTextContent(shown)
            expect(screen.queryByText('Versioning Enabled')).not.toBeInTheDocument()
        })
    }
})

describe('ResourceInspector a field the schema withholds', () => {
    const reason = 'Parameter values are never returned to the console, so the inspector shows metadata only.'
    const parameter: CloudResource = {
        id: '/app/db/url',
        name: '/app/db/url',
        cloud: 'aws',
        service: 'parameters',
        type: 'parameter',
        region: null,
        createdAt: null,
        status: null,
        metadata: {parameterType: 'String', version: 1, valueWithheld: true},
    }

    test('says why the value is not shown on every tab', async () => {
        const user = userEvent.setup()
        renderWithClient(<ResourceInspector resource={parameter} cloud="aws" inspectNotice={reason} />)

        expect(screen.getByRole('note')).toHaveTextContent(reason)
        await user.click(screen.getByRole('tab', {name: /json/i}))
        expect(screen.getByRole('note')).toHaveTextContent(reason)
    })

    test('says nothing extra when the schema declares a full inspect', () => {
        renderWithClient(<ResourceInspector resource={parameter} cloud="aws" />)

        expect(screen.queryByRole('note')).not.toBeInTheDocument()
    })
})

describe('ResourceInspector tags the adapter refuses', () => {
    test('says why in place of the tag editor', () => {
        const managed: CloudResource = {
            id: 'aws/s3',
            name: 'aws/s3',
            cloud: 'aws',
            service: 'kms',
            type: 'key',
            region: 'us-east-1',
            createdAt: null,
            metadata: {keyManager: 'AWS'},
            unavailableActions: {updateTags: 'An AWS managed key cannot be tagged.'},
        }
        renderWithClient(<ResourceInspector resource={managed} cloud="aws" canEditTags={false} />)

        expect(screen.getByText('An AWS managed key cannot be tagged.')).toBeInTheDocument()
    })
})

describe('ResourceInspector tags', () => {
    test.each([
        [{tags: []}, 'No tags returned for this resource.'],
        [{tagsUnavailable: true}, 'Tags unavailable: the provider denied or failed the tag lookup.'],
    ])('shows the tags once, in their own section (%#)', (metadata, message) => {
        renderWithClient(<ResourceInspector resource={{...longNamedLambda, metadata: {...longNamedLambda.metadata, ...metadata}}} />)

        expect(screen.getAllByText('Tags', {selector: '.metric-label'})).toHaveLength(1)
        expect(screen.getByText(message)).toBeInTheDocument()
    })
})
