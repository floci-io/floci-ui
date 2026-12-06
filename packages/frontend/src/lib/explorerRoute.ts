/** The service an explorer route shows (`/cloud-explorer/aws/messaging` gives `messaging`). */
export function explorerServiceOf(pathname: string): string | undefined {
    return pathname.match(/^\/cloud-explorer\/[^/]+\/([^/?#]+)/)?.[1]
}
