import { traktSync } from "../../../../lib/trakt-server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request) {
  return traktSync(request);
}
