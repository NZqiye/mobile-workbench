import { traktDisconnect } from "../../../../lib/trakt-server";

export const runtime = "nodejs";

export async function POST(request) {
  return traktDisconnect(request);
}
