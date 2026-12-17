import {z} from 'zod'

const range = {start: z.iso.datetime(), end: z.iso.datetime()}
const selection = z.object({sqlId: z.string().min(1).max(256).optional(), wait: z.string().min(1).max(256).optional()})
const token = z.string().min(1).max(8192)
const id = z.string().min(1).max(256)

export const databaseInsightsRequest = z.discriminatedUnion('action', [
    z.object({action: z.literal('overview'), ...range, filter: selection.optional()}),
    z.object({action: z.literal('dimensions'), ...range, group: z.enum(['locks', 'plans']), filter: selection.optional(), nextToken: token.optional()}),
    z.object({action: z.literal('detail'), group: z.enum(['sql', 'locks', 'plans']), key: id}),
    z.object({action: z.literal('listReports'), nextToken: token.optional()}),
    z.object({action: z.literal('createReport'), ...range}),
    z.object({action: z.literal('getReport'), reportId: id}),
])

export type DatabaseInsightsRequest = z.infer<typeof databaseInsightsRequest>
