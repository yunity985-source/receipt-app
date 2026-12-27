// レシート画像の読み取りと、家計見直し・献立の相談を Claude に送るサーバー関数。
// Claude API キーはここ（Supabase の Secrets: ANTHROPIC_API_KEY）にだけ置く。
// 読み取りの指示（system）と出力の形（schema）はアプリから受け取るので、分類を変えても再デプロイ不要。
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = "claude-opus-5-5";
const PUBLISHABLE_KEY = "sb_publishable_za5kXDHDIAbripRhAXjuuw_KOMOxQ_u"; // 公開前提のキー

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  // ログインしていて、家計簿のメンバーである人だけ使える
  const authHeader = req.headers.get("Authorization") ?? "";
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, PUBLISHABLE_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData } = await supabase.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
  if (!userData?.user) return json({ error: "ログインが必要です" }, 401);
  const { data: member } = await supabase.from("members").select("household_id").eq("user_id", userData.user.id).maybeSingle();
  if (!member) return json({ error: "家計簿のメンバーではありません" }, 403);

  type Img = { media_type?: unknown; data?: unknown };
  let body: { system?: unknown; schema?: unknown; image?: Img; images?: Img[]; prompt?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "リクエストの形式が正しくありません" }, 400);
  }
  const { system, schema, prompt } = body;
  // prompt があれば文章だけの相談（家計見直し・献立）。画像は使わない
  const isText = typeof prompt === "string" && prompt.length > 0;
  // 1枚なら image、複数枚（スクリーンショットを分けて撮ったもの）なら images で受け取る
  const images = isText ? [] : Array.isArray(body.images) ? body.images : body.image ? [body.image] : [];
  const okImage = (img: Img) =>
    typeof img?.data === "string" && img.data.length <= 8_000_000 &&
    ["image/jpeg", "image/png", "image/webp"].includes(String(img.media_type));
  if (
    typeof system !== "string" || system.length > 20000 ||
    typeof schema !== "object" || schema === null ||
    (isText ? (prompt as string).length > 40000 : images.length < 1) || images.length > 6 || !images.every(okImage) ||
    images.reduce((n, img) => n + String(img.data).length, 0) > 24_000_000
  ) {
    return json({ error: "リクエストの内容が正しくありません" }, 400);
  }

  const client = new Anthropic(); // ANTHROPIC_API_KEY を環境変数から読む
  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system,
      messages: [
        {
          role: "user",
          content: [
            ...images.map((img) => ({
              type: "image" as const,
              source: { type: "base64" as const, media_type: img.media_type as "image/jpeg", data: img.data as string },
            })),
            {
              type: "text" as const,
              text: isText
                ? (prompt as string)
                : images.length > 1
                ? `この${images.length}枚は、1つの注文（またはレシート）を上から順に分けて写したものです。まとめて1件として読み取ってください。`
                : "このレシートを読み取ってください。",
            },
          ],
        },
      ],
    } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
    const text = response.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    return json({ stop_reason: response.stop_reason, text, usage: response.usage });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return json({ error: "サーバーの Claude API キーが正しくありません。Supabase の Secrets を確認してください。" }, 500);
    } else if (err instanceof Anthropic.RateLimitError) {
      return json({ error: "利用上限に達しました。少し待ってから再度お試しください。" }, 429);
    } else if (err instanceof Anthropic.APIConnectionError) {
      return json({ error: "サーバーから Claude に接続できませんでした。" }, 502);
    } else if (err instanceof Anthropic.APIError) {
      return json({ error: `Claude の処理に失敗しました（${err.status}）: ${err.message}` }, 502);
    }
    console.error(err);
    return json({ error: "読み取り中にエラーが起きました。" }, 500);
  }
});
