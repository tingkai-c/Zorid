import { ApiError, type Session } from "@zorid/core";
import * as Y from "yjs";
import { workspaceFetch } from "../workspace-session";
import { accessDenied, cacheKey, cacheRecord, connectionUnavailable } from "./offline";

type PendingUpdate = { key: string; bytes: Uint8Array };
type CachedDocument = {
  through: number;
  baseline?: Uint8Array;
  pending: PendingUpdate[];
  authorized: boolean;
};
type WireUpdate = { sequence: number; update: string };
type DocumentPage = { through: number; checkpoint?: WireUpdate; updates: WireUpdate[] };

export type DocumentSyncStatus = {
  state: "syncing" | "synced" | "offline" | "error";
  pending: boolean;
  error?: Error;
};

export interface DocumentSyncSession {
  doc: Y.Doc;
  close(): void;
  subscribe(listener: () => void): () => void;
  getStatus(): DocumentSyncStatus;
  retry(): void;
  whenPersisted(): Promise<void>;
  bufferUpdates(): () => void;
}

interface Options {
  session: Session;
  objectId: string;
  doc?: Y.Doc;
  signal?: AbortSignal;
  requireOnline?: boolean;
}

const remote = Symbol("remote document update");

function encode(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function decode(base64: string) {
  return Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
}

function merge(baseline: Uint8Array | undefined, updates: Uint8Array[]) {
  if (!updates.length) return baseline;
  return Y.mergeUpdates(baseline ? [baseline, ...updates] : updates);
}

export async function openDocumentSync({ session, objectId, doc: suppliedDoc, signal, requireOnline }: Options): Promise<DocumentSyncSession> {
  const key = await cacheKey(session, objectId);
  const transport = workspaceFetch(session);
  const path = `/v1/workspaces/${encodeURIComponent(session.workspaceId)}/objects/${encodeURIComponent(objectId)}/document`;
  const controller = new AbortController();
  const startupSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const listeners = new Set<() => void>();
  const empty: CachedDocument = { through: 0, pending: [], authorized: false };
  let record = await cacheRecord<CachedDocument>("documents", key) ?? empty;
  let status: DocumentSyncStatus = { state: "syncing", pending: Boolean(record.pending.length) };
  let blocked = false;
  let doc: Y.Doc;
  let running = false;
  let scheduled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let persisting = Promise.resolve();
  let appliedThrough = -1;
  let appliedPending = new Set<string>();
  let bufferDepth = 0;
  let buffered: Uint8Array[] = [];
  const unpersisted = new Map<string, PendingUpdate>();

  function setStatus(state: DocumentSyncStatus["state"], error?: Error) {
    const pending = Boolean(record.pending.length);
    if (status.state === state && status.pending === pending && status.error === error) return;
    status = { state, pending, error };
    for (const listener of listeners) listener();
  }

  async function request(suffix: string, requestSignal: AbortSignal, update?: PendingUpdate) {
    const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
    if (update) {
      headers["Content-Type"] = "application/json";
      headers["Idempotency-Key"] = update.key;
    }
    const response = await transport(path + suffix, {
      method: update ? "POST" : "GET",
      body: update ? JSON.stringify({ update: encode(update.bytes) }) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([requestSignal, AbortSignal.timeout(5_000)]),
      headers,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(response.status, payload?.error?.code ?? "request_failed",
        payload?.error?.message ?? `HTTP ${response.status}`);
    }
    return response;
  }

  async function pull(requestSignal: AbortSignal) {
    const response = await request(`?after=${record.through}`, requestSignal);
    const page = await response.json() as DocumentPage;
    const updates = [page.checkpoint, ...page.updates].flatMap((entry) => entry ? [decode(entry.update)] : []);
    if (!updates.length && record.authorized) return;
    record = (await cacheRecord<CachedDocument>("documents", key, (current = empty) => ({
      ...current,
      through: Math.max(current.through, page.through),
      baseline: merge(current.baseline, updates),
      authorized: true,
    })))!;
  }

  async function handleFailure(reason: unknown) {
    if (controller.signal.aborted) return;
    if (accessDenied(reason)) {
      blocked = true;
      record = (await cacheRecord<CachedDocument>("documents", key, (current = empty) => ({
        ...current, authorized: false,
      })))!;
    }
    const error = reason instanceof Error ? reason : new Error(String(reason));
    setStatus(connectionUnavailable(reason) ? "offline" : "error", error);
  }

  try {
    await pull(startupSignal);
    setStatus("synced");
  } catch (error) {
    startupSignal.throwIfAborted();
    await handleFailure(error);
    if (requireOnline || !connectionUnavailable(error) || !record.authorized) throw error;
  }
  startupSignal.throwIfAborted();
  doc = suppliedDoc ?? new Y.Doc();
  applyRecord();

  function applyRecord() {
    const baseline = record.through > appliedThrough ? record.baseline : undefined;
    const updates = record.pending.filter(({ key }) => !appliedPending.has(key));
    if (baseline || updates.length) {
      doc.transact(() => {
        if (baseline) Y.applyUpdate(doc, baseline, remote);
        for (const update of updates) Y.applyUpdate(doc, update.bytes, remote);
      }, remote);
    }
    appliedThrough = record.through;
    appliedPending = new Set(record.pending.map(({ key }) => key));
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (controller.signal.aborted || blocked) return;
    timer = setTimeout(() => void synchronize(), delay);
  }

  function retry() {
    if (running) {
      scheduled = true;
    } else {
      schedule(0);
    }
  }

  function persistLocal() {
    persisting = persisting.catch(() => {}).then(async () => {
      if (!unpersisted.size) return;
      const updates = Array.from(unpersisted.values());
      record = (await cacheRecord<CachedDocument>("documents", key, (current = empty) => ({
        ...current,
        pending: [...current.pending, ...updates],
      })))!;
      for (const update of updates) unpersisted.delete(update.key);
    });
    return persisting;
  }

  function queueUpdate(bytes: Uint8Array) {
    const key = crypto.randomUUID();
    appliedPending.add(key);
    unpersisted.set(key, { key, bytes });
    void persistLocal().then(() => {
      setStatus(status.state, status.error);
      if (status.state !== "offline") retry();
    }, (error) => setStatus("error", error));
  }

  function onUpdate(bytes: Uint8Array, origin: unknown) {
    if (origin === remote || blocked) return;
    if (bufferDepth) buffered.push(bytes);
    else queueUpdate(bytes);
  }

  function bufferUpdates() {
    bufferDepth++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--bufferDepth || !buffered.length) return;
      if (!controller.signal.aborted && !blocked) queueUpdate(Y.mergeUpdates(buffered));
      buffered = [];
    };
  }

  async function synchronize() {
    if (running || blocked || controller.signal.aborted) return;
    running = true;
    try {
      await persistLocal();
      record = await cacheRecord<CachedDocument>("documents", key) ?? empty;
      if (record.pending.length || status.state !== "synced") setStatus("syncing");
      await pull(controller.signal);
      if (controller.signal.aborted) return;
      applyRecord();
      const updates = record.pending;
      for (const update of updates) {
        await request("/updates", controller.signal, update);
        record = (await cacheRecord<CachedDocument>("documents", key, (current = empty) => ({
          ...current,
          baseline: merge(current.baseline, [update.bytes]),
          pending: current.pending.filter(({ key }) => key !== update.key),
        })))!;
        if (controller.signal.aborted) return;
      }
      setStatus("synced");
    } catch (error) {
      try {
        await handleFailure(error);
      } catch (storageError) {
        setStatus("error", storageError instanceof Error ? storageError : new Error(String(storageError)));
      }
    } finally {
      running = false;
      const delay = scheduled ? 0 : status.state === "offline" ? 3000 : 1000;
      scheduled = false;
      schedule(delay);
    }
  }

  function close() {
    controller.abort();
    clearTimeout(timer);
    window.removeEventListener("online", retry);
    signal?.removeEventListener("abort", close);
    doc.off("update", onUpdate);
    if (!suppliedDoc) doc.destroy();
    listeners.clear();
  }

  doc.on("update", onUpdate);
  signal?.addEventListener("abort", close, { once: true });
  window.addEventListener("online", retry);
  schedule(record.pending.length && status.state !== "offline" ? 0 : 1000);

  return {
    doc,
    close,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    retry,
    whenPersisted: () => persisting,
    bufferUpdates,
  };
}
