import { escapeLiteral, type QueryResult } from "pg"
import { pool } from "./database"

// These server-only queries take UUIDs exclusively. No client SQL, column names or filters.
// Simple protocol lets the pool send the read-only transaction in one round trip.
function uuid(value: string) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new Error("Invalid ID")
  }
  return escapeLiteral(value)
}

async function read(userId: string, sql: string) {
  const client = await pool.connect()
  let discard = false
  try {
    const batch = await client.query(`
      BEGIN READ ONLY;
      SET LOCAL statement_timeout = '15000';
      SET LOCAL ROLE authenticated;
      SET LOCAL "request.jwt.claim.sub" = ${uuid(userId)};
      ${sql};
      COMMIT
    `) as unknown as QueryResult[]
    return batch.slice(4, -1).map(result => result.rows.map(row => row.item))
  } catch (error) {
    try { await client.query("ROLLBACK") } catch { discard = true }
    throw error
  } finally {
    client.release(discard)
  }
}

export async function recentGames(userId: string) {
  const id = uuid(userId)
  const [games] = await read(userId, `
    WITH recent AS (
      SELECT g.id, g.game_type, g.league_id, g.played_at, g.created_by
      FROM public.games g
      WHERE g.created_by = ${id} OR g.id IN (
        SELECT r.game_id FROM public.game_results r WHERE r.user_id = ${id}
      )
      ORDER BY g.played_at DESC, g.created_at DESC, g.id DESC LIMIT 50
    ), scores AS (
      SELECT r.game_id, json_agg(json_build_object(
        'id',r.id,'seat_index',r.seat_index,'user_id',r.user_id,'player_name',r.player_name,
        'rank',r.rank,'point',r.point,'bonus_points',r.bonus_points,
        'profiles', CASE WHEN p.id IS NOT NULL THEN json_build_object('display_name',p.display_name) END
      ) ORDER BY r.seat_index, r.created_at, r.id) AS players
      FROM public.game_results r JOIN recent g ON g.id = r.game_id
      LEFT JOIN public.profiles p ON p.id = r.user_id GROUP BY r.game_id
    )
    SELECT json_build_object('id',g.id,'game_type',g.game_type,'league_id',g.league_id,
      'played_at',g.played_at,'creator',json_build_object('display_name',p.display_name),
      'game_results',coalesce(s.players,'[]'::json)) AS item
    FROM recent g LEFT JOIN public.profiles p ON p.id = g.created_by
    LEFT JOIN scores s ON s.game_id = g.id ORDER BY g.played_at DESC, g.id DESC
  `)
  return games
}

export async function leagueCards(userId: string) {
  const id = uuid(userId)
  const [leagues] = await read(userId, `
    WITH visible AS (
      SELECT l.* FROM public.leagues l
      WHERE l.owner_id = ${id}
        OR l.id IN (SELECT league_id FROM public.league_members WHERE user_id = ${id})
        OR l.id IN (SELECT g.league_id FROM public.game_results r
          JOIN public.games g ON g.id = r.game_id WHERE r.user_id = ${id})
    ), stats AS (
      SELECT g.league_id, count(*) AS matches, min(g.played_at) AS first, max(g.played_at) AS last
      FROM public.games g JOIN visible l ON g.league_id = l.id GROUP BY g.league_id
    )
    SELECT json_build_object('id',l.id,'name',l.name,'description',l.description,'game_type',l.game_type,
      'rules',json_build_object('name',r.name),'matchCount',coalesce(s.matches,0),
      'periodStart',s.first,'periodEnd',s.last,'league_members',json_build_array(json_build_object(
        'count',(SELECT count(*) FROM public.league_members m WHERE m.league_id = l.id)))) AS item
    FROM visible l LEFT JOIN public.rules r ON r.id = l.rule_id
    LEFT JOIN stats s ON s.league_id = l.id ORDER BY l.created_at DESC
  `)
  return leagues
}

export async function leagueData(userId: string, leagueId: string) {
  const id = uuid(leagueId)
  const [leagues, members, games, rollups, results, profiles] = await read(userId, `
    SELECT row_to_json(l) AS item FROM public.leagues l WHERE l.id = ${id};
    SELECT json_build_object('user_id',m.user_id) AS item FROM public.league_members m WHERE m.league_id = ${id};
    SELECT json_build_object('id',id,'played_at',played_at,'created_at',created_at,'game_type',game_type) AS item
      FROM public.games WHERE league_id = ${id} ORDER BY played_at DESC;
    SELECT row_to_json(r) AS item FROM public.league_user_game_rollups r WHERE league_id = ${id};
    SELECT json_build_object('game_id',r.game_id,'user_id',r.user_id,'player_name',r.player_name,
      'rank',r.rank,'point',r.point,'raw_score',r.raw_score,'yakuman',r.yakuman) AS item
      FROM public.game_results r JOIN public.games g ON r.game_id = g.id WHERE g.league_id = ${id};
    SELECT json_build_object('id',p.id,'display_name',p.display_name,'avatar_url',p.avatar_url) AS item
      FROM public.profiles p WHERE p.id IN (
        SELECT owner_id FROM public.leagues WHERE id = ${id}
        UNION SELECT user_id FROM public.league_members WHERE league_id = ${id}
        UNION SELECT user_id FROM public.league_user_game_rollups WHERE league_id = ${id}
        UNION SELECT r.user_id FROM public.game_results r JOIN public.games g ON r.game_id = g.id WHERE g.league_id = ${id}
      )
  `)
  const byId = new Map(profiles.map(p => [p.id, p]))
  for (const row of [...members, ...results]) row.profiles = byId.get(row.user_id)
  return { league: leagues[0], members, games, rollups, results, profiles }
}

export async function scoreHistory(viewer: string, target: string, dashboard: boolean) {
  const id = uuid(target)
  const [profiles, scores, rollups] = await read(viewer, `
    SELECT json_build_object('id',id,'display_name',display_name,'avatar_url',avatar_url) AS item
      FROM public.profiles WHERE id = ${id};
    SELECT json_build_object('id',r.id,'rank',r.rank,'raw_score',r.raw_score,'point',r.point,
      'created_at',r.created_at,'yakuman',r.yakuman,'games',CASE WHEN g.id IS NOT NULL THEN
      json_build_object('game_type',g.game_type,'played_at',g.played_at,'created_at',g.created_at) END) AS item
      FROM public.game_results r LEFT JOIN public.games g ON g.id = r.game_id
      WHERE r.user_id = ${id} ORDER BY r.created_at DESC LIMIT 10000;
    SELECT row_to_json(r) AS item FROM public.user_game_rollups r WHERE r.user_id = ${id}
  `)
  const yakuman = scores.filter(row => row.yakuman?.length)
  const results = scores.map(row => dashboard
    ? { rank: row.rank, raw_score: row.raw_score, point: row.point, created_at: row.created_at,
        games: row.games && { game_type: row.games.game_type, played_at: row.games.played_at } }
    : { id: row.id, rank: row.rank, raw_score: row.raw_score, point: row.point, created_at: row.created_at, games: row.games })
  return [
    { data: profiles[0], error: null }, { data: dashboard ? results.reverse() : results, error: null },
    { data: rollups, error: null }, { data: yakuman, error: null },
  ] as const
}

export async function friendTotals(userId: string, ids: string[]) {
  const list = ids.map(uuid).join(",")
  const [results, rollups] = await read(userId, `
    SELECT json_build_object('user_id',r.user_id,'games',json_build_object('game_type',g.game_type),
      'count',count(*),'point',sum(r.point)) AS item
      FROM public.game_results r JOIN public.games g ON g.id = r.game_id
      WHERE r.user_id IN (${list}) GROUP BY r.user_id,g.game_type;
    SELECT row_to_json(r) AS item FROM public.user_game_rollups r WHERE r.user_id IN (${list})
  `)
  return [results, { data: rollups }] as const
}

export async function ruleList(userId: string) {
  const [data] = await read(userId, "SELECT row_to_json(r) AS item FROM public.rules r ORDER BY created_at DESC")
  return { data, error: null }
}

export async function entryOptions(userId: string, carryIds: string[]) {
  const id = uuid(userId)
  const carry = carryIds.filter(value => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
  const included = carry.length ? "g.id IN (" + carry.map(uuid).join(",") + ")" : "false"
  const [profiles, friends, leagues, rules, games] = await read(userId, `
    SELECT json_build_object('display_name',display_name,'avatar_url',avatar_url) AS item
      FROM public.profiles WHERE id = ${id};
    SELECT json_build_object('id',p.id,'display_name',p.display_name,'avatar_url',p.avatar_url) AS item
      FROM public.profiles p WHERE p.id IN (
        SELECT CASE WHEN requester_id = ${id} THEN addressee_id ELSE requester_id END
        FROM public.friendships WHERE status = 'accepted' AND (requester_id = ${id} OR addressee_id = ${id})
      );
    SELECT row_to_json(l) AS item FROM public.leagues l
      WHERE l.owner_id = ${id} OR l.id IN (SELECT league_id FROM public.league_members WHERE user_id = ${id})
      ORDER BY (l.owner_id = ${id}) DESC;
    SELECT row_to_json(r) AS item FROM (
      SELECT id,name,game_type,starting_points,return_points,uma_first,uma_second,uma_third,uma_fourth
      FROM public.rules ORDER BY created_at DESC
    ) r;
    WITH recent AS (
      SELECT game_id FROM (SELECT game_id,created_at FROM public.game_results
        WHERE user_id = ${id} ORDER BY created_at DESC LIMIT 150) t
      GROUP BY game_id ORDER BY max(created_at) DESC LIMIT 30
    ), chosen AS (
      SELECT g.id,g.played_at,g.game_type,g.league_id,g.applied_rule_id,
        recent.game_id IS NOT NULL AS recent, ${included} AS carried
      FROM public.games g LEFT JOIN recent ON recent.game_id = g.id
      WHERE recent.game_id IS NOT NULL OR ${included}
    ), scores AS (
      SELECT r.game_id, json_agg(json_build_object('seat_index',r.seat_index,'user_id',r.user_id,
        'player_name',r.player_name,'rank',r.rank,'point',r.point,'profiles',
        CASE WHEN p.id IS NOT NULL THEN json_build_object('display_name',p.display_name,'avatar_url',p.avatar_url) END)
        ORDER BY r.seat_index, r.created_at, r.id) AS results
      FROM public.game_results r JOIN chosen c ON c.id = r.game_id
      LEFT JOIN public.profiles p ON c.carried AND p.id = r.user_id GROUP BY r.game_id
    )
    SELECT to_jsonb(c) || jsonb_build_object('results',coalesce(s.results,'[]'::json)) AS item
      FROM chosen c LEFT JOIN scores s ON c.id = s.game_id ORDER BY c.played_at DESC
  `)
  return [
    { data: profiles[0] }, friends, games.filter(g => g.recent), games.filter(g => g.carried),
    { data: leagues }, { data: [] as any[] }, { data: rules },
  ] as const
}
