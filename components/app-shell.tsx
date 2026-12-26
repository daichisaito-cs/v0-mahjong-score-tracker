"use client"

import type React from "react"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { createClient } from "@/lib/supabase/client"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Home, List, Trophy, User, LogOut, Plus, Settings } from "lucide-react"
import { cn } from "@/lib/utils"
import { getOptimizedAvatarUrl } from "@/lib/avatar"
import { useEffect, useState } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { BrandLogo } from "@/components/brand-logo"
import { useQueryClient } from "@tanstack/react-query"

const navigation = [
  { name: "ホーム", href: "/dashboard", icon: Home },
  { name: "対局一覧", href: "/games", icon: List },
  { name: "リーグ", href: "/leagues", icon: Trophy },
  { name: "ルール", href: "/rules", icon: Settings },
  { name: "マイページ", href: "/mypage", icon: User },
]

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [pendingCount, setPendingCount] = useState(0)
  const [profile, setProfile] = useState<{ display_name: string; avatar_url: string | null } | null>(null)

  useEffect(() => {
    const supabase = createClient()
    let active = true
    let revision = 0
    let authEventReceived = false

    const fetchPendingRequests = async (id: string, version: number) => {
      const { data, error } = await supabase
        .from("friendships")
        .select("id")
        .eq("addressee_id", id)
        .eq("status", "pending")
      if (active && version === revision && !error && data) setPendingCount(data.length)
    }

    let currentId: string | undefined
    const syncUser = (user: import("@supabase/supabase-js").User | null) => {
      if (!active) return
      queryClient.setQueryData(["authUser"], user)
      if (currentId === user?.id) return
      currentId = user?.id
      const version = ++revision
      setProfile(null)
      setPendingCount(0)
      if (!user) return

      // Leave the auth callback before starting the two independent reads.
      void Promise.resolve().then(async () => {
        if (!active || version !== revision) return
        void fetchPendingRequests(user.id, version)
        const { data } = await supabase
          .from("profiles")
          .select("display_name, avatar_url")
          .eq("id", user.id)
          .single()
        if (active && version === revision && data) setProfile(data)
      })
    }

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      authEventReceived = true
      syncUser(session?.user ?? null)
    })
    void supabase.auth.getSession().then(({ data }) => {
      if (!authEventReceived) syncUser(data.session?.user ?? null)
    })

    const handleProfileUpdate = (event: CustomEvent) => setProfile(event.detail)
    const refreshPending = () => {
      if (currentId) void fetchPendingRequests(currentId, revision)
    }
    window.addEventListener("profile-updated", handleProfileUpdate as EventListener)
    window.addEventListener("friend-requests-updated", refreshPending)
    const channel = supabase
      .channel("friend-requests")
      .on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, refreshPending)
      .subscribe()

    return () => {
      active = false
      listener.subscription.unsubscribe()
      window.removeEventListener("profile-updated", handleProfileUpdate as EventListener)
      window.removeEventListener("friend-requests-updated", refreshPending)
      supabase.removeChannel(channel)
    }
  }, [queryClient])

  // Only warm a destination when there is navigation intent.
  const warmRoute = (href: string) => {
    const conn = (navigator as any).connection
    if (href !== pathname && !conn?.saveData && !["slow-2g", "2g"].includes(conn?.effectiveType)) {
      router.prefetch(href)
    }
  }

  const handleSignOut = async () => {
    const supabase = createClient()
    await supabase.auth.signOut()
    queryClient.clear()
    router.push("/")
  }

  return (
    <div className="min-h-screen flex flex-col bg-background">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b border-border bg-card">
        <div className="container mx-auto px-4 h-14 flex items-center justify-between">
          <Link prefetch={false} href="/dashboard" className="flex items-center" aria-label="Janki">
            <BrandLogo className="h-7 w-auto" />
          </Link>

          {/* Desktop Navigation */}
          <div className="flex items-center gap-2">
            <Link prefetch={false} href="/games/new">
              <Button size="sm" className="gap-2">
                <Plus className="h-4 w-4" />
                対局を記録
              </Button>
            </Link>

            {/* Desktop Profile Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="rounded-full relative">
                  <Avatar className="h-8 w-8">
                    <AvatarImage src={getOptimizedAvatarUrl(profile?.avatar_url, { size: 64, quality: 50 })} />
                    <AvatarFallback>{profile?.display_name?.charAt(0).toUpperCase() || "U"}</AvatarFallback>
                  </Avatar>
                  {pendingCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 h-4 w-4 rounded-full bg-destructive text-white text-[10px] flex items-center justify-center">
                      {pendingCount}
                    </span>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {navigation.map((item) => {
                  const showBadge = item.href === "/mypage" && pendingCount > 0
                  return (
                    <DropdownMenuItem key={item.name} asChild>
                      <Link prefetch={false} href={item.href} onMouseEnter={() => warmRoute(item.href)} onTouchStart={() => warmRoute(item.href)} className="flex items-center gap-2">
                        <item.icon className="h-4 w-4" />
                        {item.name}
                        {showBadge && (
                          <span className="ml-auto h-5 w-5 rounded-full bg-destructive text-white text-xs flex items-center justify-center">
                            {pendingCount}
                          </span>
                        )}
                      </Link>
                    </DropdownMenuItem>
                  )
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut} className="text-destructive">
                  <LogOut className="h-4 w-4 mr-2" />
                  ログアウト
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 container mx-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-6">{children}</main>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-around h-16">
          {navigation.map((item) => {
            const isActive = pathname.startsWith(item.href)
            const showBadge = item.href === "/mypage" && pendingCount > 0
            return (
              <Link
                prefetch={false}
                key={item.name}
                href={item.href} onMouseEnter={() => warmRoute(item.href)} onTouchStart={() => warmRoute(item.href)}
                className={cn(
                  "flex flex-col items-center gap-1 px-3 py-2 text-xs relative",
                  isActive ? "text-primary" : "text-muted-foreground",
                )}
              >
                <item.icon className="h-5 w-5" />
                {item.name}
                {showBadge && (
                  <span className="absolute top-1 right-1 h-4 w-4 rounded-full bg-destructive text-white text-[10px] flex items-center justify-center">
                    {pendingCount}
                  </span>
                )}
              </Link>
            )
          })}
        </div>
      </nav>
    </div>
  )
}
