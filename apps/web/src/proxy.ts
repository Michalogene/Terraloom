import type { NextRequest } from "next/server";
import { refreshSupabaseSession } from "@/lib/supabase/session";

/** Rafraîchit la session Supabase avant les pages qui la lisent côté serveur. */
export function proxy(request: NextRequest) {
  return refreshSupabaseSession(request);
}

export const config = { matcher: ["/maps/:path*"] };
