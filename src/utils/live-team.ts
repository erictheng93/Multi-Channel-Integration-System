/** Whether a team exists and is not deleted: a conversation assigned to any other team is visible to admins only. */
export async function isLiveTeam(db: D1Database, teamId: unknown): Promise<boolean> {
  return await db.prepare('SELECT id FROM teams WHERE id = ? AND deleted_at IS NULL').bind(Number(teamId)).first() !== null
}
