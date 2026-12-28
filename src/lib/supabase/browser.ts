"use client";
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { getSupabaseConfig } from "./config";
let client: SupabaseClient<Database> | undefined;
export function getBrowserClient() {
  const config = getSupabaseConfig();
  if (!config) throw new Error("NOT_CONFIGURED");
  return client ??= createBrowserClient<Database>(config.url, config.key);
}
let pendingSession: Promise<string> | null = null;
export async function ensureGuest(): Promise<string> {
  async function restore() {
    const supabase = getBrowserClient();
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (data.session) return data.session.user.id;
    const result = await supabase.auth.signInAnonymously();
    if (result.error) throw result.error;
    if (!result.data.user) throw new Error("AUTH_REQUIRED");
    return result.data.user.id;
  }
  // Serialize sign-in across tabs as well as concurrent components.
  pendingSession ??= (async () => typeof navigator !== "undefined" && navigator.locks
    ? await navigator.locks.request("brza-guest-session", restore) : await restore())().finally(() => { pendingSession = null; });
  return pendingSession;
}
