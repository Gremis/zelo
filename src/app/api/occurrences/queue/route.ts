import type { Json } from "@/lib/supabase/database.types";
import { NextResponse } from "next/server";
import { confirmedIdentity } from "@/server/auth/identity";
import {
  loadPortfolioQueue,
  QueueReadError,
} from "@/server/occurrences/queue.service";

export async function GET(request: Request) {
  const headers = new Headers({
    "Cache-Control": "private, no-store, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
  });
  const reply = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers });
  try {
    const identity = await confirmedIdentity(headers);
    if (!identity)
      return reply({ error: "Entre com uma conta confirmada." }, 401);
    const params = new URL(request.url).searchParams;
    const status = params.get("status");
    const rawCursor = params.get("cursor");
    let cursor: Json = null;
    if (
      [...params.keys()].some((key) => !["status", "cursor"].includes(key)) ||
      [...params.keys()].some((key) => params.getAll(key).length !== 1) ||
      (status !== null &&
        !["new", "in_progress", "delegated", "completed"].includes(status)) ||
      (rawCursor !== null && (!status || rawCursor.length > 1024))
    )
      return reply({ error: "Parâmetros de paginação inválidos." }, 400);
    if (rawCursor !== null) {
      try {
        cursor = JSON.parse(rawCursor);
        const value = cursor as Record<string, unknown>;
        if (
          !value ||
          Array.isArray(value) ||
          !Number.isInteger(value.rank) ||
          Number(value.rank) < 0 ||
          Number(value.rank) > 3 ||
          typeof value.time !== "number" ||
          !Number.isFinite(value.time) ||
          !Number.isSafeInteger(value.number) ||
          Number(value.number) < 1 ||
          typeof value.id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            value.id,
          )
        )
          throw new Error("Invalid cursor.");
      } catch {
        return reply({ error: "Cursor de paginação inválido." }, 400);
      }
    }
    return reply(await loadPortfolioQueue(identity.supabase, status, cursor));
  } catch (error) {
    const status = error instanceof QueueReadError ? error.status : 503;
    return reply(
      {
        error:
          status === 401
            ? "Entre com uma conta confirmada."
            : status === 403
              ? "Acesso não autorizado."
              : "Fila temporariamente indisponível.",
      },
      status,
    );
  }
}
