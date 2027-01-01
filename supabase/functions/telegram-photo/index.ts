Deno.serve(async (request: Request) => {
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  }
  const fileId = new URL(request.url).searchParams.get("file_id")?.trim() ?? "";
  if (!fileId || fileId.length > 1024) return new Response("Missing or invalid file_id", { status: 400 });
  const env = Deno.env.toObject();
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
    if (!infoResponse.ok || !info?.ok) {
      const details = (info as { description?: unknown } | null)?.description;
      console.error("telegram-photo getFile failed", typeof details === "string" ? details : `http_${infoResponse.status}`);
      return new Response("Telegram could not resolve this photo", { status: 502 });
    }
    // Telegram may use different directories for profile and chat photos.
    // Accept safe relative paths instead of assuming every file lives in photos/.
    if (
      typeof filePath !== "string" ||
      !filePath ||
      filePath.startsWith("/") ||
      filePath.split("/").some((part) => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.-]+$/.test(part))
    ) {
      console.error("telegram-photo returned an invalid file path");
      return new Response("Telegram returned an invalid photo path", { status: 502 });
    }
    const imageResponse = await fetch(`https://api.telegram.org/file/bot${token}/${filePath.split("/").map(encodeURIComponent).join("/")}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!imageResponse.ok) {
      console.error("telegram-photo download failed", `http_${imageResponse.status}`);
      return new Response("Unable to load Telegram photo", { status: 502 });
    }
    const upstreamType = imageResponse.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const extension = filePath.split(".").pop()?.toLowerCase() ?? "";
    const inferredType: Record<string, string> = {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      gif: "image/gif",
    };
    const contentType = upstreamType.startsWith("image/") ? upstreamType : inferredType[extension];
    if (!contentType) {
      console.error("telegram-photo returned an unsupported image type");
      return new Response("Invalid Telegram photo type", { status: 502 });
    }
    return new Response(imageResponse.body, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch {
    return new Response("Unable to load Telegram photo", { status: 502 });
  }
});
