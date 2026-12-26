import { pool } from "./database"

type Row = Record<string, unknown>

const gameColumns = [
  "game_type", "league_id", "created_by", "played_at", "applied_rule_id", "applied_rule_name",
  "applied_starting_points", "applied_return_points", "applied_uma_first", "applied_uma_second",
  "applied_uma_third", "applied_uma_fourth",
]
const resultColumns = [
  "game_id", "user_id", "player_name", "seat_index", "rank", "raw_score", "point", "bonus_points", "yakuman",
]

// Only server-defined column names enter SQL. Keep pg's native array binding for yakuman.
function placeholders(columns: string[], rows: Row[]) {
  const values: unknown[] = []
  const sql = rows.map(row =>
    "(" + columns.map(column => "$" + values.push(row[column] ?? null)).join(", ") + ")"
  ).join(", ")
  return { sql, values }
}

export async function saveGame(userId: string, game: Row, results: Row[]) {
  if (!game || game.created_by !== userId || !Array.isArray(results) || !results.length) {
    throw new Error("Invalid game submission")
  }
  const client = await pool.connect()
  try {
    await client.query("BEGIN; SET LOCAL statement_timeout='15000'; SET LOCAL ROLE authenticated")
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [userId])
    const header = placeholders(gameColumns, [game])
    const { rows: [saved] } = await client.query(
      `INSERT INTO public.games (${gameColumns.join(", ")}) VALUES ${header.sql} RETURNING id`,
      header.values,
    )
    const scores = placeholders(resultColumns, results.map(row => ({ ...row, game_id: saved.id })))
    await client.query(
      `INSERT INTO public.game_results (${resultColumns.join(", ")}) VALUES ${scores.sql}`,
      scores.values,
    )

    if (game.league_id) {
      const ids = [...new Set(results.map(row => row.user_id).filter(Boolean))]
      if (ids.length) {
        const members = placeholders(["league_id", "user_id"], ids.map(user_id => ({ league_id: game.league_id, user_id })))
        await client.query(
          `INSERT INTO public.league_members (league_id, user_id) VALUES ${members.sql}
           ON CONFLICT (league_id, user_id) DO NOTHING`,
          members.values,
        )
      }
    }
    await client.query("COMMIT")
    return saved.id
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}
