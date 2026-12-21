import { chatWithAI } from "@/ai/flows/chat-flow";
import { z } from "zod";
import { apiErrorResponse, requireActiveMember } from "@/lib/admin-api";

export const runtime = "nodejs";

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1, "Xabar matni majburiy.").max(2000, "Xabar juda uzun (2000 belgidan oshmasin)."),
  history: z.array(
    z.object({
      role: z.enum(["user", "model"]),
      content: z.string().max(4000),
    })
  ).max(40).optional(),
});

// Har bir foydalanuvchi uchun daqiqasiga ko'pi bilan 20 ta AI so'rov.
// Serverless instansiya darajasida ishlaydi (best-effort), AI hisobini suiiste'moldan himoya qiladi.
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const requestLog = new Map<string, number[]>();

function isRateLimited(uid: string) {
  const now = Date.now();
  const recent = (requestLog.get(uid) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    requestLog.set(uid, recent);
    return true;
  }
  recent.push(now);
  requestLog.set(uid, recent);
  if (requestLog.size > 5000) requestLog.clear();
  return false;
}

export async function POST(req: Request) {
  let member: Awaited<ReturnType<typeof requireActiveMember>>;
  try {
    member = await requireActiveMember(req);
  } catch (error) {
    return apiErrorResponse(error);
  }

  if (isRateLimited(member.uid)) {
    return Response.json(
      { error: "Juda ko'p so'rov. Bir daqiqadan so'ng qayta urinib ko'ring." },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { error: "So'rov JSON formatida bo'lishi kerak." },
      { status: 400 }
    );
  }

  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "So'rov ma'lumotlari noto'g'ri." },
      { status: 400 }
    );
  }

  if (!process.env.TOKENROUTER_API_KEY) {
    return Response.json(
      { error: "TokenRouter API kaliti sozlanmagan." },
      { status: 503 }
    );
  }

  try {
    return Response.json(await chatWithAI(parsed.data, member.companyId));
  } catch (error) {
    console.error("AI chat request failed:", error);
    const message = error instanceof Error ? error.message : "";
    if (/\b(401|403)\b/.test(message)) {
      return Response.json(
        { error: "TokenRouter API kaliti noto'g'ri yoki ruxsati yo'q." },
        { status: 502 }
      );
    }
    if (/\b404\b/.test(message)) {
      return Response.json(
        { error: "TokenRouter modeli topilmadi. TOKENROUTER_MODEL sozlamasini tekshiring." },
        { status: 502 }
      );
    }
    if (/\b429\b/.test(message)) {
      return Response.json(
        { error: "AI so'rovlar limiti tugadi. TokenRouter hisobini tekshiring." },
        { status: 502 }
      );
    }
    return Response.json(
      { error: "AI bilan bog'lanib bo'lmadi. Server ulanishi va TokenRouter sozlamalarini tekshiring." },
      { status: 502 }
    );
  }
}
