import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, prefer",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

export async function userClient(req: Request): Promise<{ sb: SupabaseClient; userId: string; workspaceId: string }> {
  const auth = req.headers.get("authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) throw new Error("Anmeldung fehlt");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data, error } = await sb.auth.getUser();
  if (error || !data.user) throw new Error("Anmeldung fehlt");
  const profile = await sb.from("profiles").select("workspace_id").eq("id", data.user.id).maybeSingle();
  if (profile.error) throw new Error(profile.error.message || "Kein Workspace");
  const workspaceId = profile.data?.workspace_id || "";
  if (!workspaceId) throw new Error("Kein Workspace");
  return { sb, userId: data.user.id, workspaceId };
}
