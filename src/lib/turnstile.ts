const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

type SiteverifyResponse = {
  success: boolean;
  hostname?: string;
  "error-codes"?: string[];
};

/** Verify a Turnstile token on the server before doing any protected write. */
export async function verifyTurnstileToken(token: unknown, remoteip?: string | null) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || typeof token !== "string" || !token.trim()) return false;

  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteip) body.set("remoteip", remoteip);

    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return false;

    const result = (await response.json()) as SiteverifyResponse;
    if (!result.success) return false;

    const expectedHostname = process.env.TURNSTILE_EXPECTED_HOSTNAME?.trim();
    return !expectedHostname || result.hostname === expectedHostname;
  } catch {
    // Fail closed when Cloudflare is unavailable or returns malformed data.
    return false;
  }
}

export function getClientIp(request: Request) {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}
