import { workspaceApi } from "../workspace-session";
import { ApiError, type PropertyValue, type Session, type WorkspaceObject } from "@zorid/core";
import { cacheKey, cacheObject, cacheRecord, connectionUnavailable, queuedObjectKeys } from "./offline";

export type PropertyEdit = {
  id: string;
  fieldId: string;
  value: PropertyValue;
  baseVersion: number;
  attempt?: { key: string; version: number };
  conflict?: { value: PropertyValue; version: number };
  error?: string;
};

type Queue = { objectId: string; edits: PropertyEdit[] };
type Change = { edits: PropertyEdit[]; item?: WorkspaceObject };
const subscriptions = new Map<string, Set<(change: Change) => void>>();
const workers = new WeakMap<Session, () => void>();

function record(key: string, update?: (queue: Queue | undefined) => Queue | undefined) {
  return cacheRecord<Queue>("propertyQueues", key, update);
}

function notify(key: string, queue?: Queue, item?: WorkspaceObject) {
  const change = { edits: queue?.edits ?? [], item };
  for (const listener of subscriptions.get(key) ?? []) listener(change);
}

export async function watchPropertyQueue(
  session: Session,
  objectId: string,
  listener: (change: Change) => void,
) {
  const key = await cacheKey(session, objectId);
  const listeners = subscriptions.get(key) ?? new Set();
  listeners.add(listener);
  subscriptions.set(key, listeners);
  try {
    const queue = await record(key);
    listener({ edits: queue?.edits ?? [] });
  } catch (error) {
    listeners.delete(listener);
    throw error;
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) subscriptions.delete(key);
  };
}

async function amend(key: string, id: string, update: (edit: PropertyEdit) => PropertyEdit | undefined) {
  return record(key, (queue) => {
    if (!queue) return;
    const edits = queue.edits.flatMap((edit) => {
      const result = edit.id === id ? update(edit) : edit;
      return result ? [result] : [];
    });
    return edits.length ? { ...queue, edits } : undefined;
  });
}

export async function queuePropertyEdit(
  session: Session,
  item: WorkspaceObject,
  fieldId: string,
  value: PropertyValue,
) {
  const key = await cacheKey(session, item.id);
  const edit: PropertyEdit = {
    id: crypto.randomUUID(),
    fieldId,
    value,
    baseVersion: item.propertyVersions?.[fieldId] ?? 0,
  };
  const queue = await record(key, (current) => {
    if (current?.edits.some((other) => other.fieldId === fieldId)) {
      throw new Error("此欄位已有待同步的修改。");
    }
    return { objectId: item.id, edits: [...(current?.edits ?? []), edit] };
  });
  notify(key, queue);
  workers.get(session)?.();
}

export async function resolvePropertyEdit(
  session: Session,
  objectId: string,
  id: string,
  keepLocal: boolean,
) {
  const key = await cacheKey(session, objectId);
  const queue = await amend(key, id, (edit) => {
    if (!edit.conflict && !edit.error) return edit;
    if (!keepLocal) return;
    const { conflict, error: _error, ...retry } = edit;
    return { ...retry, baseVersion: conflict?.version ?? edit.baseVersion };
  });
  notify(key, queue);
  workers.get(session)?.();
}

export function startPropertySync(session: Session) {
  const controller = new AbortController();
  const api = workspaceApi(session);
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("klac-property-queue");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let requested = false;

  const requestSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]);

  async function publish(key: string, queue?: Queue, item?: WorkspaceObject) {
    if (item) await cacheObject(session, item).catch(() => {});
    if (controller.signal.aborted) return;
    notify(key, queue, item);
    channel?.postMessage(key);
  }

  if (channel) channel.onmessage = async ({ data: key }) => {
    if (typeof key !== "string" || !subscriptions.has(key)) return;
    const [, workspace, objectId] = JSON.parse(key) as string[];
    if (workspace !== session.workspaceId || key !== await cacheKey(session, objectId)) return;
    const queue = await record(key).catch(() => undefined);
    const item = await cacheRecord<WorkspaceObject>("objects", key).catch(() => undefined);
    if (!controller.signal.aborted) notify(key, queue, item);
  };

  async function syncObject(key: string) {
    while (!controller.signal.aborted) {
      const queue = await record(key);
      const head = queue?.edits.find((edit) => !edit.conflict && !edit.error);
      if (!queue || !head) return;
      let attempt = head.attempt;
      if (!attempt) {
        let latest: WorkspaceObject;
        try {
          latest = await api.get(queue.objectId, requestSignal());
        } catch (error) {
          if (connectionUnavailable(error) || controller.signal.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          const failed = await amend(key, head.id, (edit) => ({ ...edit, error: message }));
          await publish(key, failed);
          continue;
        }
        const version = latest.propertyVersions?.[head.fieldId] ?? 0;
        if (head.baseVersion !== version) {
          const queue = await amend(key, head.id, (edit) => edit.attempt ? edit : ({
            ...edit,
            conflict: { version, value: latest.properties?.[head.fieldId] ?? null },
          }));
          await publish(key, queue, latest);
          continue;
        }

        const candidate = { key: crypto.randomUUID(), version: latest.version };
        const stored = await amend(key, head.id, (edit) => edit.attempt || edit.conflict || edit.error
          ? edit
          : { ...edit, attempt: candidate });
        attempt = stored?.edits.find((edit) => edit.id === head.id)?.attempt;
        if (!attempt) continue;
      }
      const { key: attemptId, version } = attempt;
      try {
        const item = await api.patch(queue.objectId, {
          version,
          properties: { [head.fieldId]: head.value },
        }, attemptId, requestSignal());
        await publish(key, await amend(key, head.id, (edit) => edit.attempt?.key === attemptId ? undefined : edit), item);
      } catch (error) {
        if (connectionUnavailable(error) || controller.signal.aborted) throw error;
        if (error instanceof ApiError && error.code === "version_conflict") {
          await amend(key, head.id, (edit) => edit.attempt?.key === attemptId ? { ...edit, attempt: undefined } : edit);
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        await publish(key, await amend(key, head.id, (edit) => edit.attempt?.key === attemptId
          ? { ...edit, error: message }
          : edit));
      }
    }
  }

  function wake() {
    if (controller.signal.aborted) return;
    if (running) {
      requested = true;
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), 0);
  }

  async function sync() {
    if (controller.signal.aborted) return;
    running = true;
    try {
      if (!navigator.onLine) return;
      for (const key of await queuedObjectKeys(session)) {
        if (controller.signal.aborted) return;
        if (navigator.locks) {
          await navigator.locks.request("klac-property:" + key, { ifAvailable: true }, (lock) =>
            lock ? syncObject(key) : undefined,
          );
        } else {
          await syncObject(key);
        }
      }
    } catch (error) {
      if (!connectionUnavailable(error) && !controller.signal.aborted) {
        console.warn("無法同步本機欄位修改。", error);
      }
    } finally {
      running = false;
      if (!controller.signal.aborted) timer = setTimeout(() => void sync(), requested ? 0 : 2000);
      requested = false;
    }
  }

  workers.set(session, wake);
  window.addEventListener("online", wake);
  wake();
  return () => {
    controller.abort();
    workers.delete(session);
    clearTimeout(timer);
    channel?.close();
    window.removeEventListener("online", wake);
  };
}
