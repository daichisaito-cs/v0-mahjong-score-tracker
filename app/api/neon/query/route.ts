import { after } from "next/server"
import { saveGame } from "@/lib/neon/save-game"
import { auth } from '@/lib/neon/auth'
import { executeQuery,executeRpc } from '@/lib/neon/database'
export const runtime='nodejs'
export async function POST(request:Request){
 const origin=request.headers.get('origin')
 if(origin&&origin!==new URL(request.url).origin)return Response.json({error:{message:'Invalid origin'}},{status:403})
 const session=await auth.api.getSession({headers:request.headers})
 if(!session)return Response.json({data:null,error:{message:'ログインが必要です'}},{status:401})
 const body=await request.json()
 if (body.action === "saveGame") {
   const userId = session.user.id
   try {
     const id = await saveGame(userId, body.game, body.results)
     after(async () => {
       const { error } = await executeRpc("rollup_and_prune_games_for_user", { p_keep: 5000 }, userId)
       if (error) console.warn("Game rollup failed", error.message)
     })
     return Response.json({ data: { id }, error: null })
   } catch (error) {
     console.error("Game save failed", (error as { code?: string })?.code)
     return Response.json({ error: { message: "対局を保存できませんでした" } }, { status: 500 })
   }
 }
 const result=body.rpc?await executeRpc(body.rpc,body.args,session.user.id):await executeQuery(body,session.user.id)
 return Response.json(result)
}
