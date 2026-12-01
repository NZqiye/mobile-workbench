// Old clients may still send requests until their cached page updates. Expire their saved session.
export async function POST() {
  return Response.json({ error: "此搜索功能已移除，请更新页面。" }, {
    status: 410,
    headers: { "Cache-Control": "private, no-store", "Set-Cookie": `workbench_zlibrary=; Path=/api/zlibrary; HttpOnly; SameSite=Strict; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}` },
  });
}
