import type {CloudResource} from '@/types/resource'
export function deleteWarning(resources: CloudResource[]): string {
    return [...new Set(resources.map(row => row.metadata.deleteWarning).filter((warning): warning is string => typeof warning === 'string' && Boolean(warning)))].join(' ')
}
