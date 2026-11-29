"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { OccurrenceQueue } from "./occurrence-queue";
import {
  loadOccurrenceQueue,
  QueueLoadError,
} from "@/lib/occurrences/queue-request";
import type {
  PortfolioQueue,
  QueueStatus,
} from "@/server/occurrences/queue.contract";

type LoadState =
  | { status: "loading" }
  | { status: "success"; data: PortfolioQueue }
  | { status: "error"; message?: string };

export function ConnectedOccurrenceQueue({
  prepareDemo = false,
}: {
  prepareDemo?: boolean;
}) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [openId, setOpenId] = useState<string | null>(null);
  const mounted = useRef(true);
  const generation = useRef(0);
  const refreshing = useRef(false);
  const pending = useRef(new Set<QueueStatus>());
  const [pages, setPages] = useState<
    Partial<Record<QueueStatus, "loading" | "error">>
  >({});

  async function loadMore(status: QueueStatus) {
    if (
      state.status !== "success" ||
      refreshing.current ||
      pending.current.has(status)
    )
      return;
    const cursor = state.data.columns[status].nextCursor;
    if (!cursor) return;
    const current = generation.current;
    pending.current.add(status);
    setPages((value) => ({ ...value, [status]: "loading" }));
    try {
      const page = await loadOccurrenceQueue(undefined, { status, cursor });
      if (!mounted.current || generation.current !== current) return;
      setState((previous) => {
        if (previous.status !== "success") return previous;
        const column = previous.data.columns[status];
        const seen = new Set(column.items.map((item) => item.id));
        const incoming = page.columns[status];
        return {
          status: "success",
          data: {
            ...previous.data,
            openByPriority: page.openByPriority,
            columns: Object.fromEntries(
              Object.entries(previous.data.columns).map(([key, value]) => [
                key,
                key === status
                  ? {
                      ...incoming,
                      items: [
                        ...column.items,
                        ...incoming.items.filter((item) => !seen.has(item.id)),
                      ],
                    }
                  : { ...value, count: page.columns[key as QueueStatus].count },
              ]),
            ) as PortfolioQueue["columns"],
          },
        };
      });
      setPages((value) => ({ ...value, [status]: undefined }));
    } catch (error) {
      if (!mounted.current || generation.current !== current) return;
      if (error instanceof QueueLoadError && error.status === 401)
        router.replace("/login");
      setPages((value) => ({ ...value, [status]: "error" }));
    } finally {
      if (generation.current === current) pending.current.delete(status);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    refreshing.current = true;
    pending.current.clear();
    setPages({});
    try {
      const data = await loadOccurrenceQueue();
      if (mounted.current && current === generation.current)
        setState({ status: "success", data });
    } catch (error) {
      if (error instanceof QueueLoadError && error.status === 401)
        router.replace("/login");
      if (mounted.current && current === generation.current)
        setState({
          status: "error",
          message:
            "Alteração salva, mas não foi possível atualizar a fila. Tente novamente.",
        });
    } finally {
      if (current === generation.current) refreshing.current = false;
    }
  }, [router]);

  useEffect(() => {
    let active = true;
    generation.current += 1;
    pending.current.clear();
    const controller = new AbortController();
    async function load() {
      setState({ status: "loading" });
      try {
        if (prepareDemo) {
          const response = await fetch("/api/demo/prepare", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(60_000),
            ]),
          });
          if (!response.ok)
            throw new QueueLoadError(
              response.status === 401
                ? 401
                : response.status === 403
                  ? 403
                  : 503,
            );
          const preparation: unknown = await response.json();
          if (
            !preparation ||
            typeof preparation !== "object" ||
            !("status" in preparation) ||
            !["ready", "disabled"].includes(String(preparation.status))
          )
            throw new QueueLoadError(503);
        }
        const data = await loadOccurrenceQueue(controller.signal);
        if (active) setState({ status: "success", data });
      } catch (error) {
        if (!active) return;
        const status = error instanceof QueueLoadError ? error.status : 503;
        setState({
          status: "error",
          message:
            status === 401
              ? "Sua sessão expirou. Entre novamente."
              : status === 403
                ? "Acesso não autorizado para consultar a fila."
                : undefined,
        });
        if (status === 401) router.replace("/login");
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, router, prepareDemo]);

  return (
    <OccurrenceQueue
      state={
        state.status === "error"
          ? { ...state, onRetry: () => setAttempt((value) => value + 1) }
          : state
      }
      onLoadMore={(status) => void loadMore(status)}
      pages={pages}
      onOpenOccurrence={setOpenId}
      detail={
        openId
          ? {
              id: openId,
              onClose: () => setOpenId(null),
              onChanged: () => void refresh(),
            }
          : null
      }
    />
  );
}
