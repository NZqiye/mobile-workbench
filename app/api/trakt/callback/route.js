import { traktCallback } from "../../../../lib/trakt-server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request) {
  return traktCallback(request);
}
