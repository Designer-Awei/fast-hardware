import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

/** @type {Record<string, string>} */
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

/**
 * 从请求头取出 publishable / anon / service role key。
 * @param {Request} req
 * @returns {string}
 */
function readIncomingApiKey(req: Request): string {
  const apikey = req.headers.get("apikey")?.trim() ?? "";
  if (apikey) {
    return apikey;
  }
  return (req.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const incomingKey = readIncomingApiKey(req);
  if (!supabaseUrl || !incomingKey) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  const supabase = createClient(supabaseUrl, incomingKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await supabase.rpc("keep_alive_ping", {
    p_source: "edge",
  });

  if (error) {
    const status = /jwt|api key|unauthorized|permission/i.test(error.message)
      ? 401
      : 500;
    return json({ ok: false, error: error.message }, status);
  }

  return json({ ok: true, ping: data }, 200);
});

/**
 * JSON 响应。
 * @param {Record<string, unknown>} body
 * @param {number} status
 * @returns {Response}
 */
function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
