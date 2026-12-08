/**
 * What the detail panel leaves out for Jenkins, which often does not have what GitHub and GitLab
 * always do: a freestyle job has no stages or branch, a queued build no number or commit.
 * Pure and import-free, so Node tests it directly.
 */

const isJenkins = (dataSource: string) => dataSource === 'jenkins'

/** Said instead of an empty stage list. A queued build is not expected to have stages yet. */
export function stageNote(dataSource: string, stageCount: number, runState?: string): string | null {
  if (!isJenkins(dataSource) || stageCount > 0 || runState === 'queued') return null
  return "No build, test or deploy stages to show for this build; the status above is the whole build's."
}

/** Should the row for this value be left out? */
export function isBlankForJenkins(dataSource: string, value: string | number | null | undefined): boolean {
  return isJenkins(dataSource) && (value === null || value === undefined || value === '')
}

export function showsCommit(dataSource: string, commit: { hash: string; message: string; author: string }): boolean {
  return !isJenkins(dataSource) || Boolean(commit.hash || commit.message || commit.author)
}
