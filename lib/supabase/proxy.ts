import { auth } from "@/lib/neon/auth"
import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"

export async function updateSession(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_BACKEND === "neon") {
    const path = request.nextUrl.pathname
    const protectedPage = ["/dashboard", "/games", "/leagues", "/mypage", "/users", "/rules"]
      .some(prefix => path.startsWith(prefix))
    const authPage = path === "/auth/login" || path === "/auth/sign-up"
    // Only these routes use the session for redirects. API handlers check their own access.
    if (!protectedPage && !authPage) return NextResponse.next()
    const session = await auth.api.getSession({ headers: request.headers })
    if (protectedPage && !session) {
      return NextResponse.redirect(new URL("/auth/login", request.url))
    }
    if (session && authPage) return NextResponse.redirect(new URL("/dashboard", request.url))
    return NextResponse.next({ request })
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseAnonKey) {
    console.warn("[v0] Supabase environment variables not set, skipping auth check")
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({
    request,
  })

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        supabaseResponse = NextResponse.next({
          request,
        })
        cookiesToSet.forEach(({ name, value, options }) => supabaseResponse.cookies.set(name, value, options))
      },
    },
  })

  // getSession() はcookieから読むだけ（ネットワーク通信なし、トークン期限切れ時のみリフレッシュ）
  // getUser() は毎回Supabase Authへ通信するためmiddlewareでは使わない
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const user = session?.user ?? null

  const needsPassword = Boolean(user?.user_metadata?.needs_password)
  const isInviteCompletePath = request.nextUrl.pathname.startsWith("/auth/invite-complete")

  if (user && needsPassword && !isInviteCompletePath) {
    const url = request.nextUrl.clone()
    url.pathname = "/auth/invite-complete"
    return NextResponse.redirect(url)
  }

  // 認証が必要なページへのアクセス制御
  const protectedPaths = ["/dashboard", "/games", "/leagues", "/mypage", "/users"]
  const isProtectedPath = protectedPaths.some((path) => request.nextUrl.pathname.startsWith(path))

  if (isProtectedPath && !user) {
    const url = request.nextUrl.clone()
    url.pathname = "/auth/login"
    return NextResponse.redirect(url)
  }

  // ログイン済みユーザーが認証ページにアクセスした場合
  if (request.nextUrl.pathname.startsWith("/auth/") && user && !needsPassword) {
    const url = request.nextUrl.clone()
    url.pathname = "/dashboard"
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}
