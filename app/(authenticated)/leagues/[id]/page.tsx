import { leagueData } from "@/lib/neon/page-reads"
import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { createClientWithUser } from "@/lib/supabase/server"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Plus, Trophy, Settings, Sparkles } from "lucide-react"
import { cn } from "@/lib/utils"
import { getOptimizedAvatarUrl } from "@/lib/avatar"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { LeagueMemberAdd } from "@/components/league-member-add"
import { BackButton } from "@/components/back-button"
import { LeagueDetailChart } from "@/components/league-detail-chart"
import { formatYakumanDate, groupYakuman } from "@/lib/yakuman"

function isValidUUID(str: string): boolean {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  return uuidRegex.test(str)
}

const EPSILON = 1e-6

function addRankLabels<T>(items: T[], getValue: (item: T) => number, epsilon = EPSILON): Array<T & { rankLabel: number }> {
  let lastValue: number | null = null
  let lastRank = 0
  let position = 0

  return items.map((item) => {
    position += 1
    const value = getValue(item)
    const isTie = lastValue !== null && Math.abs(value - lastValue) < epsilon

    if (!isTie) {
      lastRank = position
      lastValue = value
    }

    return { ...item, rankLabel: lastRank }
  })
}

export default async function LeagueDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id: leagueId } = await params

  if (!isValidUUID(leagueId)) {
    notFound()
  }

  const { supabase, user } = await createClientWithUser()

  if (!user) redirect("/auth/login")

  const snapshot = process.env.NEXT_PUBLIC_BACKEND === "neon" ? await leagueData(user.id, leagueId) : null

  // Round 1: 互いに依存しないクエリを並列実行
  const [leagueRes, membersRes, gamesRes, rollupsRes] = snapshot ? [
    { data: snapshot.league, error: null }, { data: snapshot.members, error: null },
    { data: snapshot.games, error: null }, { data: snapshot.rollups, error: null },
  ] as const : await Promise.all([
    supabase.from("leagues").select("id, name, description, game_type, owner_id").eq("id", leagueId).single(),
    supabase.from("league_members").select("user_id, profiles(id, display_name, friend_code)").eq("league_id", leagueId),
    supabase
      .from("games")
      .select("id, game_type, played_at, created_at")
      .eq("league_id", leagueId)
      .order("played_at", { ascending: false }),
    supabase.from("league_user_game_rollups").select("*").eq("league_id", leagueId),
  ])

  if (leagueRes.error || !leagueRes.data) notFound()
  if (membersRes.error) throw membersRes.error
  if (gamesRes.error) throw gamesRes.error

  const league = leagueRes.data
  const members = membersRes.data || []
  const games = gamesRes.data || []
  const leagueRollups = rollupsRes.data || []

  const memberIds = members.map((m: any) => m.user_id).filter(Boolean)
  const gameIds = games.map((g: any) => g.id).filter(Boolean)
  const ownerInMembers = memberIds.includes(league.owner_id)

  // Round 2: game_results と (必要なら) オーナープロフィールを並列実行
  const gameResultsPromise =
    snapshot ? Promise.resolve({ data: snapshot.results, error: null }) : gameIds.length > 0
      ? supabase
          .from("game_results")
          .select(
            `id, game_id, seat_index, user_id, player_name, rank,
            raw_score, point, bonus_points, yakuman, created_at, profiles(display_name)`,
          )
          .in("game_id", gameIds)
      : Promise.resolve({ data: [] as any[], error: null })

  const ownerProfilePromise = snapshot || ownerInMembers
    ? Promise.resolve({ data: null, error: null })
    : supabase.from("profiles").select("id, display_name").eq("id", league.owner_id).maybeSingle()

  const [gameResultsRes, ownerProfileRes] = await Promise.all([gameResultsPromise, ownerProfilePromise])
  if (gameResultsRes.error) throw gameResultsRes.error

  const ownerProfile = ownerInMembers ? null : (ownerProfileRes.data || null)

  const gameResultsByGameId = new Map<string, any[]>()
  const resultUserIds = new Set<string>()
  ;(gameResultsRes.data || []).forEach((row: any) => {
    if (row.user_id) resultUserIds.add(row.user_id)
    const list = gameResultsByGameId.get(row.game_id) || []
    list.push(row)
    gameResultsByGameId.set(row.game_id, list)
  })

  const rollupUserIds = leagueRollups.map((r: any) => r.user_id).filter(Boolean)
  const seedIds = Array.from(new Set([...memberIds, league.owner_id, ...rollupUserIds, ...resultUserIds]))

  // Round 3: display_name と avatar_url を1クエリで取得
  const avatarMap: Record<string, string | null> = {}
  const extraProfiles: Array<{ id: string; display_name: string | null }> = []
  if (seedIds.length > 0) {
    const { data: profilesData, error: profilesError } = snapshot ? { data: snapshot.profiles, error: null } : await supabase
      .from("profiles")
      .select("id, display_name, avatar_url")
      .in("id", seedIds)
    if (!profilesError) {
      ;(profilesData || []).forEach((row: any) => {
        avatarMap[row.id] = row.avatar_url || null
        extraProfiles.push({ id: row.id, display_name: row.display_name })
      })
    }
  }

  const gamesWithResults = games.map((game: any) => ({
    ...game,
    game_results: gameResultsByGameId.get(game.id) || [],
  }))

  // --- データ計算 ---
  const rankLabels = league.game_type === "four_player" ? ["1位", "2位", "3位", "4位"] : ["1位", "2位", "3位"]

  const profileMap = new Map<string, { name: string; avatarUrl?: string | null }>()
  extraProfiles.forEach((p: any) => {
    if (!p?.id) return
    profileMap.set(p.id, { name: p.display_name || "ユーザー", avatarUrl: avatarMap?.[p.id] || null })
  })

  const playerStats: Record<
    string,
    {
      odIndex: string
      name: string
      avatarUrl?: string | null
      totalPoints: number
      gameCount: number
      rankSum: number
      rankCounts: [number, number, number, number]
      bestScore: number | null
    }
  > = {}

  gamesWithResults.forEach((game: any) => {
    game.game_results?.forEach((result: any) => {
      if (!result.user_id) return
      const odIndex = result.user_id
      const fallbackProfile = profileMap.get(odIndex)
      const name = result.profiles?.display_name || result.player_name || fallbackProfile?.name || "Unknown"
      const avatarUrl = fallbackProfile?.avatarUrl

      if (!playerStats[odIndex]) {
        playerStats[odIndex] = {
          odIndex,
          name,
          avatarUrl,
          totalPoints: 0,
          gameCount: 0,
          rankSum: 0,
          rankCounts: [0, 0, 0, 0],
          bestScore: null,
        }
      }

      playerStats[odIndex].totalPoints += Number(result.point)
      playerStats[odIndex].gameCount += 1
      playerStats[odIndex].rankSum += Number(result.rank)
      if (result.rank >= 1 && result.rank <= 4) {
        playerStats[odIndex].rankCounts[result.rank - 1] += 1
      }
      const rawScoreNum = Number((result.raw_score ?? "").toString().replace(/,/g, ""))
      if (Number.isFinite(rawScoreNum)) {
        const currentBest = playerStats[odIndex].bestScore
        playerStats[odIndex].bestScore =
          currentBest === null || currentBest === undefined ? rawScoreNum : Math.max(currentBest as number, rawScoreNum)
      }
    })
  })

  ;(leagueRollups || []).forEach((row: any) => {
    const userId = row.user_id as string | null
    if (!userId) return

    if (!playerStats[userId]) {
      const fallback = profileMap.get(userId)
      playerStats[userId] = {
        odIndex: userId,
        name: fallback?.name || "Unknown",
        avatarUrl: fallback?.avatarUrl || null,
        totalPoints: 0,
        gameCount: 0,
        rankSum: 0,
        rankCounts: [0, 0, 0, 0],
        bestScore: null,
      }
    }

    const rolledGameCount = Number(row.rolled_game_count ?? 0)
    const rolledTotalPoints = Number(row.rolled_total_points ?? 0)
    const rolledRankCounts = [
      Number(row.rolled_rank1_count ?? 0),
      Number(row.rolled_rank2_count ?? 0),
      Number(row.rolled_rank3_count ?? 0),
      Number(row.rolled_rank4_count ?? 0),
    ]
    const rolledRankSum =
      rolledRankCounts[0] * 1 + rolledRankCounts[1] * 2 + rolledRankCounts[2] * 3 + rolledRankCounts[3] * 4
    const rolledBest = row.rolled_best_raw_score ?? null

    playerStats[userId].gameCount += rolledGameCount
    playerStats[userId].totalPoints += rolledTotalPoints
    playerStats[userId].rankSum += rolledRankSum
    playerStats[userId].rankCounts[0] += rolledRankCounts[0]
    playerStats[userId].rankCounts[1] += rolledRankCounts[1]
    playerStats[userId].rankCounts[2] += rolledRankCounts[2]
    playerStats[userId].rankCounts[3] += rolledRankCounts[3]
    playerStats[userId].bestScore =
      playerStats[userId].bestScore === null
        ? rolledBest
        : rolledBest === null
          ? playerStats[userId].bestScore
          : Math.max(playerStats[userId].bestScore as number, rolledBest as number)
  })

  const seedPlayers: Array<{ id: string; name: string; avatarUrl?: string | null }> = []
  members?.forEach((member: any) => {
    seedPlayers.push({
      id: member.user_id,
      name: (member.profiles as any)?.display_name || profileMap.get(member.user_id)?.name || "メンバー",
      avatarUrl: profileMap.get(member.user_id)?.avatarUrl,
    })
  })
  if (!members?.some((m: any) => m.user_id === league.owner_id)) {
    seedPlayers.push({
      id: league.owner_id,
      name: (ownerProfile as any)?.display_name || profileMap.get(league.owner_id)?.name || "オーナー",
      avatarUrl: profileMap.get(league.owner_id)?.avatarUrl || null,
    })
  }

  seedPlayers.forEach((p) => {
    if (!playerStats[p.id]) {
      playerStats[p.id] = {
        odIndex: p.id,
        name: p.name,
        avatarUrl: p.avatarUrl,
        totalPoints: 0,
        gameCount: 0,
        rankSum: 0,
        rankCounts: [0, 0, 0, 0],
        bestScore: null,
      }
    } else {
      playerStats[p.id].name = playerStats[p.id].name === "Unknown" ? p.name : playerStats[p.id].name
      playerStats[p.id].avatarUrl = playerStats[p.id].avatarUrl ?? p.avatarUrl
    }
  })

  const rankingAll = Object.values(playerStats)
  const rankingPlayed = rankingAll.filter((p) => p.gameCount > 0).sort((a, b) => b.totalPoints - a.totalPoints)
  const rankingUnplayed = rankingAll
    .filter((p) => p.gameCount === 0)
    .sort((a, b) => a.name.localeCompare(b.name))

  const rankedWithLabels = addRankLabels(rankingPlayed, (player) => player.totalPoints)
  const fullRanking = [
    ...rankedWithLabels,
    ...rankingUnplayed.map((player) => ({ ...player, rankLabel: "—" as const })),
  ]
  const avoidTargetRank = league.game_type === "four_player" ? 4 : 3
  const bestScoreCandidates = Object.values(playerStats)
    .filter((p) => p.gameCount > 0 && Number.isFinite(p.bestScore))
    .sort((a, b) => (b.bestScore ?? -Infinity) - (a.bestScore ?? -Infinity))
  const bestScoreRanking = addRankLabels(bestScoreCandidates, (player) => player.bestScore ?? -Infinity).filter(
    (player) => player.rankLabel <= 3,
  )
  const avoidCandidates = Object.values(playerStats)
    .filter((p) => p.gameCount > 0)
    .map((p) => ({
      ...p,
      avoidRate: p.gameCount > 0 ? 1 - p.rankCounts[avoidTargetRank - 1] / p.gameCount : null,
    }))
    .filter((p) => Number.isFinite(p.avoidRate))
    .sort((a, b) => (b.avoidRate as number) - (a.avoidRate as number))
  const avoidRanking = addRankLabels(avoidCandidates, (player) => player.avoidRate as number).filter(
    (player) => player.rankLabel <= 3,
  )

  const rollupTotalsMap = new Map<string, number>()
  ;(leagueRollups || []).forEach((row: any) => {
    if (!row.user_id) return
    rollupTotalsMap.set(row.user_id as string, Number(row.rolled_total_points ?? 0))
  })

  const chartPlayers = Object.values(playerStats)
    .filter((p) => p.gameCount > 0)
    .sort((a, b) => b.totalPoints - a.totalPoints)

  const gamesSorted = [...(gamesWithResults || [])].sort((a: any, b: any) => {
    const aTime = new Date(a.played_at || a.created_at).getTime()
    const bTime = new Date(b.played_at || b.created_at).getTime()
    return aTime - bTime
  })

  const perPlayerSeries = new Map<string, number[]>()
  const runningTotals = new Map<string, number>()
  for (const player of chartPlayers) {
    perPlayerSeries.set(player.odIndex, [])
    runningTotals.set(player.odIndex, rollupTotalsMap.get(player.odIndex) ?? 0)
  }
  // Match the previous first-result-per-player behavior for shared seats.
  for (const game of gamesSorted) {
    const seen = new Set<string>()
    for (const result of game.game_results || []) {
      const id = result.user_id
      const series = perPlayerSeries.get(id)
      if (!series || seen.has(id)) continue
      seen.add(id)
      const total = (runningTotals.get(id) ?? 0) + Number(result.point)
      runningTotals.set(id, total)
      series.push(Number(total.toFixed(2)))
    }
  }

  const maxSeriesLength = Math.max(0, ...Array.from(perPlayerSeries.values()).map((series) => series.length))
  const pointsTimeline = Array.from({ length: maxSeriesLength }, (_, index) => {
    const entry: Record<string, number> = { game: index + 1 }
    perPlayerSeries.forEach((series, playerId) => {
      if (index < series.length) {
        entry[playerId] = series[index]
      }
    })
    return entry
  })

  // 役満データを収集
  const yakumanRecords: Array<{ playerName: string; playerId: string | null; yakumanName: string; playedAt: string; avatarUrl?: string | null }> = []
  gamesWithResults.forEach((game: any) => {
    game.game_results?.forEach((result: any) => {
      if (result.yakuman && Array.isArray(result.yakuman) && result.yakuman.length > 0) {
        const name = result.profiles?.display_name || result.player_name || profileMap.get(result.user_id)?.name || "Unknown"
        const avatar = result.user_id ? (profileMap.get(result.user_id)?.avatarUrl || null) : null
        result.yakuman.forEach((y: string) => {
          yakumanRecords.push({
            playerName: name,
            playerId: result.user_id || null,
            yakumanName: y,
            playedAt: game.played_at || game.created_at,
            avatarUrl: avatar,
          })
        })
      }
    })
  })
  yakumanRecords.sort((a, b) => new Date(b.playedAt).getTime() - new Date(a.playedAt).getTime())

  // プレイヤー単位にまとめ、同じ役満は回数でまとめる
  const yakumanByPlayer = Array.from(
    yakumanRecords
      .reduce((map, record) => {
        const key = record.playerId || `name:${record.playerName}`
        const entry = map.get(key) || {
          key,
          playerName: record.playerName,
          playerId: record.playerId,
          avatarUrl: record.avatarUrl ?? null,
          total: 0,
          latestAt: record.playedAt,
          entries: [] as Array<{ name: string; playedAt: string | null }>,
        }
        entry.total += 1
        entry.entries.push({ name: record.yakumanName, playedAt: record.playedAt })
        if (new Date(record.playedAt).getTime() > new Date(entry.latestAt).getTime()) entry.latestAt = record.playedAt
        map.set(key, entry)
        return map
      }, new Map<string, { key: string; playerName: string; playerId: string | null; avatarUrl: string | null; total: number; latestAt: string; entries: Array<{ name: string; playedAt: string | null }> }>())
      .values(),
  )
    .map((entry) => ({ ...entry, groups: groupYakuman(entry.entries) }))
    .sort((a, b) => {
      if (b.total !== a.total) return b.total - a.total
      return new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime()
    })

  const existingMemberIds = Array.from(new Set([...memberIds, league.owner_id]))
  const isOwner = league.owner_id === user.id

  return (
    <div className="space-y-6 pb-20 md:pb-0">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <BackButton fallbackPath="/leagues" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-foreground break-words">{league.name}</h1>
              <span className="text-xs px-2 py-1 rounded bg-secondary text-secondary-foreground">
                {league.game_type === "four_player" ? "四麻" : "三麻"}
              </span>
            </div>
            {league.description && <p className="text-muted-foreground text-sm mt-1">{league.description}</p>}
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 md:w-auto md:justify-end">
          {isOwner && (
            <Link prefetch={false} href={`/leagues/${leagueId}/settings`}>
              <Button variant="outline" size="icon">
                <Settings className="h-4 w-4" />
              </Button>
            </Link>
          )}
          {isOwner && (
            <LeagueMemberAdd leagueId={leagueId} userId={user.id} existingMemberIds={existingMemberIds} />
          )}
          <Link prefetch={false} href={`/games/new?league=${leagueId}`}>
            <Button size="sm" className="gap-2 w-full sm:w-auto">
              <Plus className="h-4 w-4" />
              対局を記録
            </Button>
          </Link>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Trophy className="h-5 w-5 text-accent" />
            ランキング
          </CardTitle>
        </CardHeader>
        <CardContent>
          {fullRanking.length > 0 ? (
            <div className="space-y-3">
              {fullRanking.map((player) => {
                const rankLabel = (player as any).rankLabel
                const rankNumber = typeof rankLabel === "number" ? rankLabel : null
                const avgRank = player.gameCount > 0 ? player.rankSum / player.gameCount : null
                return (
                  <div
                    key={player.odIndex}
                    className={cn(
                      "flex items-center justify-between p-3 rounded-lg group",
                      rankNumber === 1 && "bg-accent/20",
                      rankNumber === 2 && "bg-secondary/50",
                      rankNumber === 3 && "bg-muted/50",
                      (rankNumber === null || rankNumber > 3) && "border border-border",
                    )}
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0 pr-3">
                      <div className="flex items-center gap-2">
                        <div
                          className={cn(
                            "w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold",
                            rankNumber === 1 && "bg-accent text-accent-foreground",
                            rankNumber === 2 && "bg-secondary text-secondary-foreground",
                            rankNumber === 3 && "bg-muted text-muted-foreground",
                            (rankNumber === null || rankNumber > 3) &&
                              "bg-background text-foreground border border-border",
                          )}
                        >
                          {rankLabel}
                        </div>
                        <Link prefetch={false}
                          href={`/users/${player.odIndex}`}
                          className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Avatar className="h-9 w-9">
                            <AvatarImage src={getOptimizedAvatarUrl(player.avatarUrl, { size: 72, quality: 50 })} />
                            <AvatarFallback>{player.name.charAt(0).toUpperCase()}</AvatarFallback>
                          </Avatar>
                        </Link>
                      </div>
                      <div className="min-w-0">
                        <Link prefetch={false}
                          href={`/users/${player.odIndex}`}
                          className="font-semibold truncate block hover:underline"
                          title={player.name}
                        >
                          {player.name}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {player.gameCount}戦 / 平均{avgRank !== null ? `${avgRank.toFixed(2)}位` : "-"}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p
                        className={cn(
                          "font-bold text-lg",
                          player.totalPoints >= 0 ? "text-chart-1" : "text-destructive",
                        )}
                      >
                        {player.totalPoints >= 0 ? "+" : ""}
                        {player.totalPoints.toFixed(1)}
                      </p>
                      <p className="text-xs text-muted-foreground">pt</p>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-muted-foreground text-center py-4">まだ対局がありません</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">順位回数</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {fullRanking.length > 0 ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-foreground border-b">
                  <th className="text-left py-2 font-medium">プレイヤー</th>
                  {rankLabels.map((label) => (
                    <th key={label} className="text-center py-2 font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fullRanking.map((player) => (
                  <tr key={player.odIndex} className="border-b last:border-0">
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <Link prefetch={false}
                          href={`/users/${player.odIndex}`}
                          className="flex items-center gap-2 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Avatar className="h-7 w-7">
                            <AvatarImage src={getOptimizedAvatarUrl(player.avatarUrl, { size: 56, quality: 50 })} />
                            <AvatarFallback>{player.name.charAt(0).toUpperCase()}</AvatarFallback>
                          </Avatar>
                          <span
                            className="font-semibold inline-block max-w-[180px] truncate align-middle"
                            title={player.name}
                          >
                            {player.name}
                          </span>
                        </Link>
                      </div>
                    </td>
                    {rankLabels.map((_, index) => (
                      <td key={`${player.odIndex}-rank-${index}`} className="text-center tabular-nums">
                        {player.rankCounts[index]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted-foreground text-center py-4">まだ対局がありません</p>
          )}
        </CardContent>
      </Card>

      <LeagueDetailChart
        chartPlayers={chartPlayers.map((p) => ({ odIndex: p.odIndex, name: p.name }))}
        pointsTimeline={pointsTimeline}
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">最高スコア TOP3</CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-2">
            {bestScoreRanking.length > 0 ? (
              bestScoreRanking.map((player) => (
                <div
                  key={player.odIndex}
                  className="flex items-center justify-between rounded-lg border border-border/70 px-3 py-2"
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0 pr-3">
                    <span className="text-sm font-semibold text-muted-foreground">#{player.rankLabel}</span>
                    <Link prefetch={false}
                      href={`/users/${player.odIndex}`}
                      className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Avatar className="h-8 w-8">
                        <AvatarImage src={getOptimizedAvatarUrl(player.avatarUrl, { size: 64, quality: 50 })} />
                        <AvatarFallback>{player.name.charAt(0).toUpperCase()}</AvatarFallback>
                      </Avatar>
                    </Link>
                    <div className="min-w-0">
                      <Link prefetch={false}
                        href={`/users/${player.odIndex}`}
                        className="font-semibold text-sm truncate block hover:underline"
                        title={player.name}
                      >
                        {player.name}
                      </Link>
                      <p className="text-xs text-muted-foreground">{player.gameCount}戦</p>
                    </div>
                  </div>
                  <p className="text-base font-bold text-emerald-600">
                    {Number.isFinite(player.bestScore) ? `${(player.bestScore as number).toLocaleString()}点` : "-"}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">まだスコアがありません</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">{avoidTargetRank}着回避率 TOP3</CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-2">
            {avoidRanking.length > 0 ? (
              avoidRanking.map((player) => (
                <div
                  key={player.odIndex}
                  className="flex items-center justify-between rounded-lg border border-border/70 px-3 py-2"
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0 pr-3">
                    <span className="text-sm font-semibold text-muted-foreground">#{player.rankLabel}</span>
                    <Link prefetch={false}
                      href={`/users/${player.odIndex}`}
                      className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Avatar className="h-8 w-8">
                        <AvatarImage src={getOptimizedAvatarUrl(player.avatarUrl, { size: 64, quality: 50 })} />
                        <AvatarFallback>{player.name.charAt(0).toUpperCase()}</AvatarFallback>
                      </Avatar>
                    </Link>
                    <div className="min-w-0">
                      <Link prefetch={false}
                        href={`/users/${player.odIndex}`}
                        className="font-semibold text-sm truncate block hover:underline"
                        title={player.name}
                      >
                        {player.name}
                      </Link>
                      <p className="text-xs text-muted-foreground">{player.gameCount}戦</p>
                    </div>
                  </div>
                  <p className="text-base font-bold text-blue-600">
                    {Number.isFinite(player.avoidRate)
                      ? `${((player.avoidRate as number) * 100).toFixed(1)}%`
                      : "-"}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">まだ対局がありません</p>
            )}
          </CardContent>
        </Card>
      </div>

      {yakumanByPlayer.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/30">
          <CardHeader className="pb-2">
            <CardTitle className="text-lg flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-amber-500" />
              役満
              <span className="ml-auto text-sm font-semibold text-amber-700">計{yakumanRecords.length}回</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-2">
            {yakumanByPlayer.map((player) => (
              <div key={player.key} className="rounded-lg border border-amber-200/70 bg-white px-3 py-2">
                <div className="flex items-center gap-2">
                  {player.playerId ? (
                    <Link prefetch={false}
                      href={`/users/${player.playerId}`}
                      className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Avatar className="h-7 w-7">
                        <AvatarImage src={getOptimizedAvatarUrl(player.avatarUrl, { size: 56, quality: 50 })} />
                        <AvatarFallback>{player.playerName.charAt(0).toUpperCase()}</AvatarFallback>
                      </Avatar>
                    </Link>
                  ) : (
                    <Avatar className="h-7 w-7">
                      <AvatarFallback>{player.playerName.charAt(0).toUpperCase()}</AvatarFallback>
                    </Avatar>
                  )}
                  <span className="font-semibold text-sm truncate">{player.playerName}</span>
                  {player.total > 1 && (
                    <span className="ml-auto shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
                      計{player.total}回
                    </span>
                  )}
                </div>
                <div className="mt-1.5 space-y-1 pl-9">
                  {player.groups.map((group) => (
                    <div key={group.name} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-bold text-amber-800 text-sm truncate">{group.name}</span>
                        {group.count > 1 && (
                          <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
                            ×{group.count}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap justify-end gap-x-1.5 text-xs text-muted-foreground">
                        {group.dates.map((date, index) => (
                          <span key={`${date}-${index}`} className="whitespace-nowrap">
                            {formatYakumanDate(date)}
                            {index < group.dates.length - 1 && "、"}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

    </div>
  )
}
