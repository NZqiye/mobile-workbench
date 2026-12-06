import { traktStatus } from "../../../../lib/trakt-server";

export const runtime = "nodejs";

export async function GET(request) {
  return traktStatus(request);
}
