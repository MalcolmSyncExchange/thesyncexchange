"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  candidateRequest, CandidateRequestError, readUploadCapabilities, transferCandidate,
  type Candidate, type CandidateKind, type CandidateOperation, type CandidateRead, type CandidateSource,
  type PublishedMediaDraft, type UploadCapabilities, type UploadProgress,
} from "./edit-track-candidate-client";

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : "The media request could not be confirmed. Check the current status.";
}

const draftSaved = "Media draft saved. Track details use the separate Save draft button.";
const replacementSubmitted = "Replacement sent for audio review. Published audio has not changed.";
export const publishedDraftSaved = "Draft saved. Your published audio is unchanged.";

export function useEditTrackCandidates(submission: string, onMediaRequestPending: (value: boolean) => void) {
  const router = useRouter();
  const storageKey = `tse-edit-media-operation:${submission}`;
  const [state, setState] = useState<CandidateRead | null>(null);
  const [capabilities, setCapabilities] = useState<UploadCapabilities | null>(null);
  const [readError, setReadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<CandidateOperation | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [notice, setNotice] = useState("");
  const [artworkFile, setArtworkFile] = useState<{ asset: string; file: File } | null>(null);
  const [error, setError] = useState("");
  const operation = useRef<CandidateOperation | null>(null);
  const lock = useRef(false);
  const readId = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  const transfer = useRef<AbortController | null>(null);
  const chosen = useRef<File | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const id = ++readId.current;
    try {
      const next = await candidateRequest<CandidateRead>(submission, { action: "read" }, signal);
      if (next.submission_id !== submission || !Number.isSafeInteger(next.revision) || next.revision < 0 ||
        !Array.isArray(next.candidates)) throw new Error("The staged media response could not be verified.");
      if (id === readId.current && !signal?.aborted) {
        setState(next);
        setReadError(false);
      }
      return next;
    } catch (failure) {
      if (id === readId.current && !signal?.aborted) {
        if (failure instanceof CandidateRequestError && (failure.status === 401 || failure.status === 403)) setState(null);
        setReadError(true);
      }
      throw failure;
    }
  }, [submission]);

  const refreshCapabilities = useCallback(async (signal: AbortSignal) => {
    try {
      const next = await readUploadCapabilities(signal);
      if (typeof next.drafts !== "boolean" || typeof next.uploads !== "boolean" || typeof next.processing !== "boolean") {
        throw new Error("Media readiness could not be verified.");
      }
      if (!signal.aborted) setCapabilities(next);
    } catch {
      if (!signal.aborted) setCapabilities(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void Promise.allSettled([refresh(controller.signal), refreshCapabilities(controller.signal)]);
    try {
      const previous = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as CandidateOperation | null;
      if (previous && ["reserve", "preview", "retry", "commit"].includes(previous.action) &&
        /^[0-9a-f-]{36}$/i.test(previous.key) && Number.isSafeInteger(previous.revision)) {
        operation.current = previous;
        setPending(previous);
      }
    } catch { /* A blocked or invalid session store does not prevent checking server status. */ }
    return () => {
      controller.abort();
      transfer.current?.abort();
    };
  }, [refresh, refreshCapabilities, storageKey]);

  const hasCandidate = Boolean(state?.candidates.length || state?.clip);
  const requestPending = busy || !!pending;
  useEffect(() => { onMediaRequestPending(requestPending); }, [onMediaRequestPending, requestPending]);
  useEffect(() => () => onMediaRequestPending(false), [onMediaRequestPending]);

  useEffect(() => {
    if (!hasCandidate || busy || pending) return;
    const controller = new AbortController();
    let updating = false;
    const timer = setInterval(async () => {
      if (document.hidden || updating) return;
      updating = true;
      try { await refresh(controller.signal); } catch { /* Keep the last confirmed assets visible. */ }
      finally { updating = false; }
    }, 4000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [hasCandidate, busy, pending, refresh]);

  function store(value: CandidateOperation | null) {
    operation.current = value;
    setPending(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The current tab still holds the exact operation for retry. */ }
  }

  async function send(command: CandidateOperation, signal: AbortSignal) {
    store(command);
    try {
      const result = await candidateRequest<{ asset_id?: string; track_id?: string; revision: number; mode?: string; review_id?: string;
        disposition?: "published_owner_draft"; package?: PublishedMediaDraft }>(submission, command, signal);
      if (!Number.isSafeInteger(result.revision) || result.revision < command.revision ||
        ((command.action === "reserve" || command.action === "preview") && !result.asset_id) ||
        (command.action === "commit" && (!result.track_id || result.mode !== command.mode || (command.mode === "review" && !result.review_id) ||
          (result.disposition === "published_owner_draft" && (command.source === "saved" || result.package?.master !== command.master ||
            result.package?.waveform !== command.waveform || result.package?.preview !== command.preview || result.package?.artwork !== command.artwork))))) {
        throw new Error("The change could not be confirmed. Retry the same request.");
      }
      store(null);
      return result;
    } catch (failure) {
      if (failure instanceof CandidateRequestError && failure.status < 500 &&
        ![401, 403, 408, 429].includes(failure.status)) store(null);
      throw failure;
    }
  }

  async function upload(asset: string, file: File, kind: CandidateKind, resume: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    if (kind === "artwork") setArtworkFile({ asset, file });
    const controller = new AbortController();
    transfer.current = controller;
    setTransferring(true);
    try {
      await transferCandidate(submission, asset, file, resume, AbortSignal.any([signal, controller.signal]), setProgress);
      setNotice("File received. Validation and processing happen privately.");
    } catch (failure) {
      if (controller.signal.aborted) setNotice("Upload paused. Resume the same reservation.");
      else throw failure;
    } finally {
      transfer.current = null;
      setTransferring(false);
      setProgress(null);
    }
  }

  async function run(work: (signal: AbortSignal) => Promise<void>, retry = false) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || lock.current || (operation.current && !retry)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    ++readId.current;
    try { await work(signal); }
    catch (failure) { if (!signal.aborted) setError(errorMessage(failure)); }
    finally {
      if (!signal.aborted) await refresh(signal).catch(() => undefined);
      lock.current = false;
      setBusy(false);
    }
  }

  function reserve(kind: CandidateKind, file: File) {
    void run(async signal => {
      const current = await refresh(signal);
      chosen.current = file;
      const result = await send({ action: "reserve", kind, filename: file.name, bytes: file.size,
        revision: current.revision, key: crypto.randomUUID() }, signal);
      await upload(result.asset_id!, file, kind, false, signal);
    });
  }

  function resume(candidate: Candidate, file: File) {
    void run(async signal => {
      const current = await refresh(signal);
      const stored = current.candidates.find(item => item.asset.id === candidate.asset.id);
      if (!stored || stored.stale || stored.asset.state !== "reserved" || !["source_master", "artwork"].includes(stored.asset.kind)) throw new Error("This reservation is no longer active.");
      if (stored.asset.filename !== file.name || (stored.asset.bytes && stored.asset.bytes !== file.size)) {
        throw new Error("Choose the same file that started this reservation.");
      }
      await upload(stored.asset.id, file, stored.asset.kind as CandidateKind, true, signal);
    });
  }

  function update(build: (revision: number) => CandidateOperation, success = "") {
    void run(async signal => {
      const current = await refresh(signal);
      const command = build(current.revision);
      const result = await send(command, signal);
      setNotice(command.action !== "commit" ? success : result.disposition === "published_owner_draft" ? publishedDraftSaved
        : command.mode === "review" ? replacementSubmitted : draftSaved);
      if (command.action === "commit") router.refresh();
    });
  }

  function abandon(asset: string, source: CandidateSource = "replacement") {
    void run(async signal => {
      const current = await refresh(signal);
      const result = await candidateRequest<{ asset_id: string; status: string }>(submission,
        { action: "abandon", asset, source, revision: current.revision }, signal);
      if (result.asset_id !== asset || result.status !== "abandoned") {
        throw new Error("Discard could not be confirmed. Check staged media before trying again.");
      }
      setArtworkFile(previous => previous?.asset === asset ? null : previous);
      setNotice(source === "saved" ? "Staged clip discarded." : "Staged file discarded.");
    });
  }

  function retryPending() {
    const command = operation.current;
    if (!command) return;
    void run(async signal => {
      const result = await send(command, signal);
      if (command.action === "reserve") {
        const file = chosen.current;
        if (file && file.name === command.filename && file.size === command.bytes) await upload(result.asset_id!, file, command.kind, true, signal);
        else setNotice("Reservation recovered. Reselect the original file to resume.");
      } else if (command.action === "commit") {
        setNotice(result.disposition === "published_owner_draft" ? publishedDraftSaved
          : command.mode === "review" ? replacementSubmitted : draftSaved);
        router.refresh();
      } else setNotice("Request confirmed. Check the updated processing status.");
    }, true);
  }

  function checkStatus() {
    const signal = lifetime.current?.signal;
    if (signal && !signal.aborted) void Promise.allSettled([refresh(signal), refreshCapabilities(signal)]);
  }

  return {
    state, capabilities, readError, busy, pending, progress, transferring, notice, error, artworkFile,
    reserve, resume, update, abandon, retryPending, checkStatus, pause: () => transfer.current?.abort(),
  };
}
