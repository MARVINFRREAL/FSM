// Minimal Supabase RPC client for FSM. Set SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY in the server environment.
const URL = (process.env.SUPABASE_URL || "https://qifdmqlzxnipxrldutit.supabase.co").replace(/\/+$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export const supabaseReady = () => !!KEY;

export async function rpc(fn, body = {}) {
  if (!KEY) throw new Error("Supabase is not configured.");
  const response = await fetch(URL + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      apikey: KEY,
      Authorization: "Bearer " + KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Supabase error " + response.status);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
