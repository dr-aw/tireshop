// The runner holds the API key. The networkless container has only a Unix
// socket for Responses requests. Never forward a caller's headers or URL.
const [, , mode, socket] = process.argv;
const provider = mode === "provider";
if (!socket || (provider ? !process.env.CODEX_API_KEY : mode !== "client"))
  throw new Error("Invalid relay configuration");

Bun.serve({
  ...(provider ? { unix: socket } : { hostname: "127.0.0.1", port: 18532 }),
  idleTimeout: 0,
  maxRequestBodySize: 16 * 1024 * 1024,
  async fetch(request) {
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== "/v1/responses"
    )
      return new Response(null, { status: 404 });
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    const body = await request.json();
    if (provider) {
      headers.Authorization = "Bearer " + process.env.CODEX_API_KEY;
      if (process.env.AGENT_MODEL && body.model !== process.env.AGENT_MODEL)
        return new Response(null, { status: 403 });
      body.store = false;
    }
    const response = await fetch(
      provider
        ? "https://api.openai.com/v1/responses"
        : "http://localhost/v1/responses",
      {
        ...(provider ? {} : { unix: socket }),
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: request.signal,
      },
    );
    if (!response.ok) {
      console.error("Model request failed with HTTP", response.status);
      return new Response(null, { status: response.status });
    }
    return new Response(response.body, {
      headers: { "Content-Type": "text/event-stream" },
    });
  },
  error() {
    return new Response(null, { status: 502 });
  },
});
