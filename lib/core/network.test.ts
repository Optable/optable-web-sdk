import type { ResolvedConfig } from "../config";
import { fetch as sdkFetch } from "./network";

test("uses the HTTP status when a failed request has no error message", async () => {
  const config = { host: "example.test", cookies: true, consent: { deviceAccess: true } } as ResolvedConfig;
  const spy = jest.spyOn(globalThis, "fetch");
  try {
    spy.mockResolvedValueOnce(new Response("Unavailable", { status: 503 }));
    await expect(sdkFetch("/profile", config)).rejects.toThrow("HTTP 503");

    spy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Invalid traits" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })
    );
    await expect(sdkFetch("/profile", config)).rejects.toThrow("Invalid traits");
  } finally {
    spy.mockRestore();
  }
});
