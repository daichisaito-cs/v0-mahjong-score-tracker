import { scoreHistory } from "@/lib/neon/page-reads"
import { redirect } from "next/navigation"
import { createClientWithUser } from "@/lib/supabase/server"
import { DashboardContent } from "@/components/dashboard-content"

export default async function DashboardPage() {
  const { supabase, user } = await createClientWithUser()

  if (!user) redirect("/auth/login")

  const userId = user.id

  const [profileRes, resultsRes, rollupsRes, yakumanRes] = process.env.NEXT_PUBLIC_BACKEND === "neon"
    ? await scoreHistory(userId, userId, true)
    : await Promise.all([
        supabase.from("profiles").select("id, display_name").eq("id", userId).single(),
        supabase
          .from("game_results")
          .select("rank, raw_score, point, created_at, games(game_type, played_at)")
          .eq("user_id", userId)
          .order("created_at", { ascending: true }),
        supabase
          .from("user_game_rollups")
          .select(
            "game_type, rolled_game_count, rolled_total_points, rolled_rank1_count, rolled_rank2_count, rolled_rank3_count, rolled_rank4_count, rolled_best_raw_score, rolled_low_raw_score",
          )
          .eq("user_id", userId),
        supabase
          .from("game_results")
          .select("yakuman, games(played_at, game_type)")
          .eq("user_id", userId)
          .not("yakuman", "is", null)
          .order("created_at", { ascending: false }),
      ])

  if (profileRes.error) throw profileRes.error
  if (resultsRes.error) throw resultsRes.error

  const yakumanRecords = ((yakumanRes.data as any[]) || []).flatMap((r: any) =>
    (r.yakuman || []).map((y: string) => ({
      name: y,
      playedAt: r.games?.played_at,
      gameType: r.games?.game_type,
    }))
  )

  // Sort once on the server and only serialize the three numeric fields the chart uses.
  const scores: Record<"three_player" | "four_player", [number, number, number][]> = {
    four_player: [], three_player: [],
  }
  const rows = ((resultsRes.data as any[]) || []).map(row => ({
    row, time: new Date(row.games?.played_at || row.created_at).getTime(),
  }))
  for (const { row } of rows.sort((a, b) => a.time - b.time)) {
    const type = row.games?.game_type
    if (type === "four_player" || type === "three_player") {
      scores[type as keyof typeof scores].push([row.rank, row.raw_score, Number(row.point)])
    }
  }

  return (
    <DashboardContent
      displayName={profileRes.data?.display_name ?? null}
      results={scores}
      rollups={(rollupsRes.data as any[]) || []}
      yakumanRecords={yakumanRecords}
    />
  )
}
