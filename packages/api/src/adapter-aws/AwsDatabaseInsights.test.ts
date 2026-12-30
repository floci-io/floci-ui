import {expect, test} from 'bun:test'
import {DescribeDBInstancesCommand, type RDSClient} from '@aws-sdk/client-rds'
import {
    DescribeDimensionKeysCommand,
    GetDimensionKeyDetailsCommand,
    GetResourceMetadataCommand,
    GetResourceMetricsCommand,
    ListAvailableResourceDimensionsCommand,
    type PIClient,
} from '@aws-sdk/client-pi'
import {createRdsService} from '../services/rds'
import {AwsDatabaseAdapter} from './AwsDatabaseAdapter'

test('reads real PI dimensions under the Aurora instance resource ID and preserves the selected wait', async () => {
    const rds = {
        async send(command: DescribeDBInstancesCommand) {
            expect(command.input.DBInstanceIdentifier).toBe('aurora-writer')
            return {DBInstances: [{
                DBInstanceIdentifier: 'aurora-writer', Engine: 'aurora-postgresql', DbiResourceId: 'db-writer',
            }]}
        },
    } as unknown as RDSClient
    const start = '2026-12-17T12:00:00.000Z'
    const end = '2026-12-17T12:02:00.000Z'
    const pi = {
        async send(command: GetResourceMetadataCommand | GetResourceMetricsCommand | DescribeDimensionKeysCommand
            | GetDimensionKeyDetailsCommand | ListAvailableResourceDimensionsCommand) {
            expect(command.input.Identifier).toBe('db-writer')
            expect(command.input.ServiceType).toBe('RDS')
            if (command instanceof GetResourceMetadataCommand) {
                return {Features: {PERFORMANCE_INSIGHTS: {Status: 'ENABLED'}}}
            }
            if (command instanceof GetResourceMetricsCommand) {
                expect(command.input.StartTime).toEqual(new Date(start))
                expect(command.input.EndTime).toEqual(new Date(end))
                expect(command.input.MetricQueries?.[0].Filter).toEqual({'db.wait_event.name': 'Lock:advisory'})
                return {MetricList: [{DataPoints: [{Timestamp: new Date(start), Value: 1}]}]}
            }
            if (command instanceof DescribeDimensionKeysCommand) {
                if (command.input.GroupBy?.Group === 'db.lock_snapshot') {
                    expect(command.input.StartTime).toEqual(new Date(start))
                    expect(command.input.EndTime).toEqual(new Date(end))
                    expect(command.input.Filter).toEqual({'db.wait_event.name': 'Lock:advisory'})
                    expect(command.input.MaxResults).toBe(10)
                    expect(command.input.NextToken).toBe('first-page')
                    return {Keys: [{Dimensions: {'db.lock_snapshot.id': '1780000000'}}], NextToken: 'second-page'}
                }
                if (command.input.GroupBy?.Group === 'db.sql') {
                    expect(command.input.Filter).toEqual({'db.wait_event.name': 'Lock:advisory'})
                    return {Keys: [{Dimensions: {'db.sql.id': 'digest', 'db.sql.statement': 'SELECT 1'}, Total: 1}]}
                }
                return {Keys: [{Dimensions: {'db.wait_event.name': 'Lock:advisory'}, Total: 1}]}
            }
            if (command instanceof GetDimensionKeyDetailsCommand) {
                expect(command.input.Group).toBe('db.lock_snapshot')
                expect(command.input.RequestedDimensions).toEqual(['db.lock_snapshot.lock_trees'])
                return {Dimensions: [{Status: 'AVAILABLE', Value: '{"edges":[]}'}]}
            }
            return {MetricDimensions: [{Groups: [{Group: 'db.lock_snapshot'}]}]}
        },
    } as unknown as PIClient
    const adapter = new AwsDatabaseAdapter(createRdsService(rds), rds, pi)
    await expect(adapter.databaseInsights('aurora-writer', {
        action: 'overview', start, end, filter: {wait: 'Lock:advisory'},
    })).resolves.toMatchObject({
        monitoring: 'ENABLED', period: 1, locks: true, plans: false, points: [{Value: 1}],
        sql: [{Total: 1, Dimensions: {'db.sql.id': 'digest'}}],
    })
    await expect(adapter.databaseInsights('aurora-writer', {
        action: 'dimensions', group: 'locks', start, end, filter: {wait: 'Lock:advisory'}, nextToken: 'first-page',
    })).resolves.toEqual({
        keys: [{Dimensions: {'db.lock_snapshot.id': '1780000000'}}], nextToken: 'second-page',
    })
    await expect(adapter.databaseInsights('aurora-writer', {
        action: 'detail', group: 'locks', key: '1780000000',
    })).resolves.toEqual({Status: 'AVAILABLE', Value: '{"edges":[]}'})
})
