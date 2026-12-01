import { isAuthorized, isSameOrigin, readJson, requestSessionToken, unauthorizedResponse } from "../../../lib/access-auth";
import { ZLibraryError, loginZLibrary, searchZLibrary, openZLibrarySession, sealZLibrarySession, zLibraryBinding, zLibraryCookie } from "../../../lib/zlibrary";

export const runtime = "nodejs";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store" };
const cookie = (value, age) => `${zLibraryCookie}=${value}; Path=/api/zlibrary; HttpOnly; SameSite=Strict; Max-Age=${age}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
export async function POST(request) {
  if (!isSameOrigin(request)) return Response.json({ error: "来源不受信任" }, { status:403, headers });
  if (!isAuthorized(request)) return unauthorizedResponse();
  let input;
  try { input = await readJson(request, 4096); } catch { return Response.json({error:"请求格式无效"},{status:400,headers}); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({error:"请求格式无效"},{status:400,headers});
  const binding = zLibraryBinding(requestSessionToken(request)), secret = process.env.WORKBENCH_SESSION_SECRET;
  const value = (request.headers.get("cookie") || "").split(";").map(s=>s.trim()).find(s=>s.startsWith(zLibraryCookie+"="))?.slice(zLibraryCookie.length+1);
  const session = openZLibrarySession(value, binding, secret);
  try {
    if (input.action === "logout") return Response.json({ loggedIn:false }, { headers:{...headers,"Set-Cookie":cookie("",0)} });
    if (input.action === "status") return Response.json({ loggedIn:!!session, email:session?.email || "" }, {headers});
    if (input.action === "login") {
      const next = await loginZLibrary(input.email, input.password);
      return Response.json({loggedIn:true,email:next.email},{headers:{...headers,"Set-Cookie":cookie(sealZLibrarySession(next,binding,secret),30*86400)}});
    }
    if (input.action !== "search") return Response.json({error:"不支持的操作"},{status:400,headers});
    if (!session) return Response.json({error:"请先登录 Z-Library。",code:"SESSION_EXPIRED"},{status:401,headers});
    return Response.json(await searchZLibrary(input.keyword,input.page ?? 1,session),{headers});
  } catch (error) {
    const status = error instanceof ZLibraryError ? error.status : 502;
    return Response.json({error:error instanceof ZLibraryError ? error.message : "Z-Library 暂不可用，请重试。", ...(status===401&&input.action==="search"?{code:"SESSION_EXPIRED"}:{})},{status,headers});
  }
}
