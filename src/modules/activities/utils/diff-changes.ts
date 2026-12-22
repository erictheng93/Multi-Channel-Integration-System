export interface ActivityChange {
  field: string
  old?: string
  new?: string
}

const display = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/**
 * The `details.changes` rows the activity page renders as old -> new; equal fields are left out.
 * Values are stored as given, so never pass a credential.
 */
export function diffChanges(before: Record<string, unknown>, after: Record<string, unknown>): ActivityChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map(field => ({ field, old: display(before[field]), new: display(after[field]) }))
    .filter(change => change.old !== change.new)
}
