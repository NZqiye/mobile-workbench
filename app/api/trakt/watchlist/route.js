import { traktWatchlistAdd } from "../../../../lib/trakt-server";

export const runtime = "nodejs";

export async function POST(request) {
  return traktWatchlistAdd(request);
}
