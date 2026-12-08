/** What to call a service's CI system on screen. Pure and import-free, so Node tests it directly. */
const LABELS = new Map<string, string>([
  ['github', 'GitHub'],
  ['gitlab', 'GitLab'],
  ['jenkins', 'Jenkins'],
  ['bitbucket', 'Bitbucket']
])

export function sourceLabel(dataSource: string): string {
  return LABELS.get(dataSource) ?? 'the CI system'
}
