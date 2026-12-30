import {
    CreatePerformanceAnalysisReportCommand,
    DescribeDimensionKeysCommand,
    GetDimensionKeyDetailsCommand,
    GetPerformanceAnalysisReportCommand,
    GetResourceMetadataCommand,
    GetResourceMetricsCommand,
    ListAvailableResourceDimensionsCommand,
    ListPerformanceAnalysisReportsCommand,
    type PIClient,
} from '@aws-sdk/client-pi'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'
import type {DatabaseInsightsRequest} from '../cloud-spi/databaseInsights'

const sqlId = 'db.sql.id'
const statement = 'db.sql.statement'
const waitName = 'db.wait_event.name'
const lockId = 'db.lock_snapshot.id'
const planId = 'db.execution_plan.id'
const metric = 'db.load.avg'
const advanced = {locks: 'db.lock_snapshot', plans: 'db.execution_plan'}
const groups = {
    sql: {Group: 'db.sql', Dimensions: [sqlId, statement]},
    waits: {Group: 'db.wait_event', Dimensions: [waitName]},
    locks: {Group: advanced.locks, Dimensions: [lockId], Limit: 25},
    plans: {Group: advanced.plans, Dimensions: [planId], Limit: 25},
}
const detailDimensions = {
    sql: statement,
    locks: 'db.lock_snapshot.lock_trees',
    plans: 'db.execution_plan.raw_plan',
}

export async function queryDatabaseInsights(
    client: PIClient, resourceId: string, request: DatabaseInsightsRequest, signal?: AbortSignal,
) {
    const resource = {ServiceType: 'RDS' as const, Identifier: resourceId}
    const options = {abortSignal: signal}
    try {
        switch (request.action) {
            case 'overview': {
                const times = timeWindow(request)
                const metadata = await client.send(new GetResourceMetadataCommand(resource), options)
                const scoped = {...resource, ...times, Metric: metric}
                const filter = piFilter(request.filter)
                const [load, sql, waits, dimensions] = await Promise.all([
                    client.send(new GetResourceMetricsCommand({
                        ...resource, ...times, PeriodAlignment: 'START_TIME',
                        MetricQueries: [{Metric: metric, Filter: filter}],
                    }), options),
                    client.send(new DescribeDimensionKeysCommand({
                        ...scoped, GroupBy: groups.sql, Filter: request.filter?.wait ? {[waitName]: request.filter.wait} : undefined,
                    }), options),
                    client.send(new DescribeDimensionKeysCommand({
                        ...scoped, GroupBy: groups.waits, Filter: request.filter?.sqlId ? {[sqlId]: request.filter.sqlId} : undefined,
                    }), options),
                    client.send(new ListAvailableResourceDimensionsCommand({ ...resource, Metrics: ['db.load'] }), options),
                ])
                const supported = new Set(dimensions.MetricDimensions?.flatMap(entry => entry.Groups?.map(group => group.Group) ?? []))
                return {
                    monitoring: metadata.Features?.PERFORMANCE_INSIGHTS?.Status ?? 'UNSUPPORTED',
                    points: load.MetricList?.[0]?.DataPoints ?? [],
                    period: times.PeriodInSeconds,
                    sql: sql.Keys ?? [],
                    waits: waits.Keys ?? [],
                    locks: supported.has(advanced.locks),
                    plans: supported.has(advanced.plans),
                }
            }
            case 'dimensions': {
                const result = await client.send(new DescribeDimensionKeysCommand({
                    ...resource, ...timeWindow(request), Metric: metric, GroupBy: groups[request.group],
                    Filter: piFilter(request.filter), MaxResults: 10, NextToken: request.nextToken,
                }), options)
                return {keys: result.Keys ?? [], nextToken: result.NextToken}
            }
            case 'detail': {
                const result = await client.send(new GetDimensionKeyDetailsCommand({
                    ...resource, Group: groups[request.group].Group, GroupIdentifier: request.key,
                    RequestedDimensions: [detailDimensions[request.group]],
                }), options)
                return result.Dimensions?.[0] ?? {}
            }
            case 'listReports': {
                const result = await client.send(new ListPerformanceAnalysisReportsCommand({
                    ...resource, NextToken: request.nextToken,
                }), options)
                return {reports: result.AnalysisReports ?? [], nextToken: result.NextToken}
            }
            case 'createReport': {
                const {StartTime, EndTime} = timeWindow(request)
                const result = await client.send(new CreatePerformanceAnalysisReportCommand({
                    ...resource, StartTime, EndTime,
                }), options)
                return {reportId: result.AnalysisReportId}
            }
            case 'getReport': {
                const result = await client.send(new GetPerformanceAnalysisReportCommand({
                    ...resource, AnalysisReportId: request.reportId,
                }), options)
                return result.AnalysisReport ?? {}
            }
        }
    } catch (error) {
        if (error instanceof Error && ['UnknownOperationException', 'NotImplementedException', 'UnsupportedOperationException'].includes(error.name)) {
            throw new NotSupportedError('This Floci runtime does not support this Database Insights operation.')
        }
        throw error
    }
}

function piFilter(filter?: {sqlId?: string; wait?: string}) {
    return {
        ...(filter?.sqlId ? {[sqlId]: filter.sqlId} : {}),
        ...(filter?.wait ? {[waitName]: filter.wait} : {}),
    }
}

function timeWindow({start, end}: {start: string; end: string}) {
    const StartTime = new Date(start)
    const EndTime = new Date(end)
    if (+StartTime >= +EndTime || +EndTime - +StartTime > 7 * 86_400_000) {
        throw new ValidationError('Select a valid time range of up to seven days.')
    }
    const span = +EndTime - +StartTime
    const PeriodInSeconds = span <= 120_000 ? 1 : span <= 7_200_000 ? 60 : span <= 86_400_000 ? 300 : 3600
    return {StartTime, EndTime, PeriodInSeconds}
}
