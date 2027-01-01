import type { Env } from "../_shared/http.ts";

Deno.serve(async (request: Request) => {
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  }
  const fileId = new URL(request.url).searchParams.get("file_id")?.trim() ?? "";
  if (!fileId || fileId.length > 1024) return new Response("Missing or invalid file_id", { status: 400 });
  const env = Deno.env.toObject() as Env;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return new Response("Telegram bot is not configured", { status: 503 });

  try {
    const infoResponse = await fetch(`https://api.telegram.org/bot${token}/getFile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_id: fileId }),
      signal: AbortSignal.timeout(7000),
    });
    const info = await infoResponse.json().catch(() => null) as
      | { ok?: boolean; result?: { file_path?: string } }
      | null;
    const filePath = info?.result?.file_path;
    if (!infoResponse.ok || !info?.ok || typeof filePath !== "string" || !filePath.startsWith("photos/")) {
      return new Response("Telegram photo not found", { status: 404 });
    }
    const imageResponse = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!imageResponse.ok) return new Response("Unable to load Telegram photo", { status: 502 });
    const contentType = imageResponse.headers.get("content-type") ?? "image/jpeg";
    if (!contentType.startsWith("image/")) return new Response("Invalid image response", { status: 502 });
    return new Response(imageResponse.body, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Unable to load Telegram photo", { status: 502 });
  }
});
