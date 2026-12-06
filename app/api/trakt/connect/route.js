import { traktConnect } from "../../../../lib/trakt-server";

export const runtime = "nodejs";

export async function POST(request) {
  return traktConnect(request);
}
