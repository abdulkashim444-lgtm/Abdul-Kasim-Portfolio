import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

// Let's Connect form -> direct delivery, no email app opening.
// Delivery order (first success wins, each with a short timeout):
// 1. Web3Forms   — if WEB3FORMS_ACCESS_KEY is set in Cloudflare env
// 2. Resend      — if RESEND_API_KEY is set in Cloudflare env
// 3. FormSubmit  — no-signup; needs one-time activation click in inbox
// The visitor always gets a fast, clear success/error answer.

const DESTINATION = "abdulkashim444@gmail.com";

const contactSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().email().max(200),
    message: z.string().trim().min(10).max(2000),
  })
  .strict();

function jsonResponse(data: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// Best-effort per-worker rate limit: 5 messages / minute / IP.
const hits = new Map<string, number[]>();
function rateLimit(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 5) return false;
  recent.push(now);
  hits.set(ip, recent);
  return true;
}

type Contact = z.infer<typeof contactSchema>;

async function viaWeb3Forms(c: Contact): Promise<boolean> {
  const key = process.env.WEB3FORMS_ACCESS_KEY;
  if (!key) return false;
  const res = await fetch("https://api.web3forms.com/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      access_key: key,
      name: c.name,
      email: c.email,
      message: c.message,
      subject: `New portfolio message from ${c.name}`,
      from_name: "Abdul Kasim Portfolio",
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
  return res.ok && data?.success === true;
}

async function viaResend(c: Contact): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      from: "Portfolio <onboarding@resend.dev>",
      to: [DESTINATION],
      reply_to: c.email,
      subject: `New portfolio message from ${c.name}`,
      text: `${c.message}\n\n— ${c.name} (${c.email})`,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  return res.ok;
}

async function viaFormSubmit(c: Contact, request: Request): Promise<boolean> {
  const res = await fetch(`https://formsubmit.co/ajax/${DESTINATION}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://abdul-kasim-portfolio.pages.dev",
      Referer: request.headers.get("referer") ?? "https://abdul-kasim-portfolio.pages.dev/",
    },
    body: JSON.stringify({
      name: c.name,
      email: c.email,
      message: c.message,
      _subject: `New portfolio message from ${c.name}`,
      _template: "table",
      _captcha: "false",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => null)) as {
    success?: string | boolean;
    message?: string;
  } | null;
  if (res.ok && String(data?.success) === "true") return true;
  // Not activated yet: FormSubmit holds the message and emails an
  // "Activate Form" link to the destination inbox.
  console.error("FormSubmit did not accept:", res.status, data?.message ?? "");
  return false;
}

export const Route = createFileRoute("/api/contact")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
        if (!rateLimit(ip)) {
          return jsonResponse(
            { error: "Too many messages. Please wait a minute and try again." },
            429,
          );
        }

        let json: unknown;
        try {
          json = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid request." }, 400);
        }

        const parsed = contactSchema.safeParse(json);
        if (!parsed.success) {
          return jsonResponse({ error: "Please check the form fields." }, 400);
        }
        const contact = parsed.data;

        const attempts: Array<[string, () => Promise<boolean>]> = [
          ["web3forms", () => viaWeb3Forms(contact)],
          ["resend", () => viaResend(contact)],
          ["formsubmit", () => viaFormSubmit(contact, request)],
        ];

        for (const [name, attempt] of attempts) {
          try {
            if (await attempt()) {
              return jsonResponse({ ok: true, via: name });
            }
          } catch (error) {
            console.error(
              "Contact delivery failed:",
              name,
              error instanceof Error ? error.message : "Unknown error",
            );
          }
        }

        return jsonResponse(
          {
            error:
              "Message could not be delivered right now. Please email abdulkashim444@gmail.com directly.",
          },
          502,
        );
      },
    },
  },
});
