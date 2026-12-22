import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle, FileText, LoaderCircle, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import type { LegalDocument } from "../../types";
import { documentUploadClient, documentsApi } from "../../services/documentsApi";
import { validateUploadFile, uploadFailureMessage, type TransferEvent, type UploadConfig } from "../../services/documentUploads";
import type { ConnectionState, ProcessingStatus } from "../../services/documentProgress";

export interface UploadDropzoneProps {
  onSuccess?: (doc: LegalDocument) => void;
  maxSizeMb?: number;
}
type State = "idle" | "selected" | "transferring" | "processing" | "ready" | "failed" | "upload-error" | "invalid";
const formats = [
  { mime: "application/pdf", label: "PDF", accept: ".pdf" },
  { mime: "image/png", label: "PNG", accept: ".png" },
  { mime: "image/jpeg", label: "JPEG", accept: ".jpg,.jpeg" },
  { mime: "image/tiff", label: "TIFF", accept: ".tif,.tiff" },
];
const transferTitles = {
  registering: "Authorizing your upload.",
  "local-upload": "Sending your document.",
  "direct-upload": "Uploading your document.",
  finalizing: "Registering the document.",
};
const processingTitles = {
  UPLOADING: "Document received.",
  QUEUED: "Waiting for processing.",
  RETRY_WAIT: "Waiting for a retry.",
  EXTRACTING_TEXT: "Extracting document text.",
  UNDERSTANDING_STRUCTURE: "Reading document structure.",
  PREPARING_SUMMARY: "Preparing the extracted brief.",
  COMPLETED: "Confirming saved document.",
  FAILED: "Confirming saved document.",
};

function ProgressBar({ percentage, label }: { percentage?: number; label: string }) {
  const known = typeof percentage === "number";
  const value = known ? Math.max(0, Math.min(100, percentage)) : undefined;
  return <div className="w-full max-w-md">
    <div className="lx-filter-row mb-2"><span className="lx-meta">{label}</span><span className="lx-meta">{known ? Math.floor(value!) + "%" : "In progress"}</span></div>
    {known ? <div className="lx-progress-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(value!)}><div style={{ width: value + "%" }}/></div>
      : <div className="lx-progress-track lx-progress-indeterminate" role="progressbar" aria-label={label}><div/></div>}
  </div>;
}

export function UploadDropzone({ onSuccess, maxSizeMb = 100 }: UploadDropzoneProps) {
  const [config, setConfig] = useState<UploadConfig>();
  const [configError, setConfigError] = useState("");
  const [configRevision, retryConfig] = useState(0);
  const [state, setState] = useState<State>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [transfer, setTransfer] = useState<TransferEvent>({ stage: "registering" });
  const [processing, setProcessing] = useState<ProcessingStatus>();
  const [document, setDocument] = useState<LegalDocument>();
  const [connection, setConnection] = useState<ConnectionState>("connected");
  const [error, setError] = useState("");
  const [uploadId, setUploadId] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController>();
  const stopWatch = useRef<() => void>();
  const transferId = useRef<string>();
  const clientMax = maxSizeMb * 1024 * 1024;
  const availableFormats = formats.filter(item => config?.acceptedTypes.includes(item.mime));

  useEffect(() => {
    const controller = new AbortController();
    setConfig(undefined); setConfigError("");
    documentUploadClient.getConfig(controller.signal).then(result => {
      if (!controller.signal.aborted) setConfig(result);
    }).catch(() => {
      if (!controller.signal.aborted) setConfigError("Upload availability and limits could not be verified.");
    });
    return () => controller.abort();
  }, [configRevision]);

  useEffect(() => () => {
    operation.current?.abort();
    stopWatch.current?.();
  }, []);

  function reset() {
    operation.current?.abort();
    operation.current = undefined;
    stopWatch.current?.();
    stopWatch.current = undefined;
    transferId.current = undefined;
    setUploadId(undefined); setFile(null); setDocument(undefined); setProcessing(undefined);
    setError(""); setConnection("connected"); setState("idle");
    if (fileInput.current) fileInput.current.value = "";
  }

  function selectFile(files: FileList) {
    if (!config?.enabled || state === "transferring" || state === "processing") return;
    if (files.length !== 1) {
      setError("Choose one document at a time."); setState("invalid"); return;
    }
    const selected = files[0];
    try {
      validateUploadFile(selected, config, clientMax);
    } catch (err) {
      setError(uploadFailureMessage(err)); setState("invalid"); return;
    }
    setFile(selected); setError(""); setState("selected");
  }

  function monitor(saved: LegalDocument) {
    setDocument(saved);
    setConnection("connected");
    setProcessing(undefined);
    setState("processing");
    stopWatch.current?.();
    stopWatch.current = documentsApi.watchProgress(saved.id, (next) => {
      setProcessing(next);
      setDocument(next.document);
      if (next.document.status === "Processed") {
        setState("ready");
        onSuccess?.(next.document);
      } else if (next.document.status === "Failed") {
        setState("failed");
      }
    }, setConnection);
  }

  async function send(retryRegistration = false) {
    if (operation.current || !config?.enabled || (!retryRegistration && !file)) return;
    if (retryRegistration && !transferId.current) return;
    if (!retryRegistration) transferId.current = undefined;
    const controller = new AbortController();
    operation.current = controller;
    setError(""); setState("transferring");
    setTransfer({ stage: retryRegistration ? "finalizing" : "registering" });
    try {
      const result = retryRegistration
        ? await documentUploadClient.finalize(transferId.current!, controller.signal)
        : await documentUploadClient.send(file!, config, {
            signal: controller.signal,
            onTransfer: (event) => { if (!controller.signal.aborted) setTransfer(event); },
            onUploadId: (id) => { if (!controller.signal.aborted) { transferId.current = id; setUploadId(id); } },
          });
      if (!controller.signal.aborted) monitor(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(uploadFailureMessage(err)); setState("upload-error");
      }
    } finally {
      if (operation.current === controller) operation.current = undefined;
    }
  }

  if (configError) return <div className="lx-dropzone" role="alert">
    <AlertCircle size={32}/><h2>Uploads unavailable.</h2><p>{configError}</p>
    <button className="lx-button" onClick={() => retryConfig(n => n + 1)}>Check availability again</button>
  </div>;
  if (!config) return <div className="lx-dropzone" role="status"><LoaderCircle className="lx-spinner" size={32}/><h2>Checking upload availability.</h2><p>Connecting to your chambers.</p></div>;
  if (!config.enabled) return <div className="lx-dropzone" role="status">
    <AlertCircle size={32}/><h2>Uploads are disabled.</h2><p>Your chambers is not accepting document uploads right now.</p><Link className="lx-button" to="/documents">Open repository</Link>
  </div>;

  return <div>
    <input type="file" ref={fileInput} accept={availableFormats.map(x => x.accept).join(",")} className="hidden"
      onChange={e => { if (e.target.files?.length) selectFile(e.target.files); }}/>
    {state === "idle" && <div className={"lx-dropzone" + (dragging ? " is-hover" : "")}
      onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
      onDrop={e => { e.preventDefault(); setDragging(false); selectFile(e.dataTransfer.files); }}>
      <Upload size={34} strokeWidth={1.2}/><h2>Drop your file here.</h2>
      <p>{availableFormats.map(x => x.label).join(", ")}. Up to {Math.floor(Math.min(config.maxBytes, clientMax) / (1024 * 1024))} MB per document.</p>
      <button className="lx-button lx-button-primary" type="button" onClick={() => fileInput.current?.click()}>Choose a file</button>
    </div>}
    {state === "selected" && file && <div className="lx-dropzone">
      <FileText size={34} strokeWidth={1.2}/><h2 className="break-words max-w-full">{file.name}</h2>
      <p>{(file.size / (1024 * 1024)).toFixed(2)} MB · Ready to upload</p>
      <div className="lx-form-actions"><button className="lx-button" onClick={reset}>Choose another</button>
        <button className="lx-button lx-button-primary" onClick={() => void send()}>Upload &amp; process</button></div>
    </div>}
    {state === "transferring" && <div className="lx-dropzone">
      <LoaderCircle size={34} className="lx-spinner"/><h2>{transferTitles[transfer.stage]}</h2>
      <p role="status">{transfer.stage === "finalizing" ? "Confirming that the file is stored and the document is registered." : "Keep this page open until the file is registered."}</p>
      <ProgressBar label="File transfer" percentage={transfer.stage === "direct-upload" ? transfer.percentage : undefined}/>
    </div>}
    {state === "processing" && <div className="lx-dropzone">
      <LoaderCircle size={34} className="lx-spinner"/>
      <h2>{connection === "unavailable" ? "Status no longer accessible." : connection === "reconnecting" ? "Reconnecting to processing status." : processing ? processingTitles[processing.progress.step] : "Document registered."}</h2>
      <p role="status">{connection === "unavailable" ? "The document was registered, but its status cannot be accessed. Return to the repository to check."
        : connection === "reconnecting" ? "The document is saved. A temporary connection problem is preventing a status update; checking again automatically."
        : processing?.progress.message || "Waiting for the processing service."}</p>
      {connection === "connected" && <ProgressBar label="Document processing"
        percentage={processing && ["EXTRACTING_TEXT", "UNDERSTANDING_STRUCTURE", "PREPARING_SUMMARY"].includes(processing.progress.step) ? processing.progress.progressPercent : undefined}/>}
      {document && <div className="lx-form-actions">
        <Link className="lx-button" to={"/documents/" + document.id}>Open document</Link>
        <Link className="lx-button" to="/documents">Return to repository</Link>
      </div>}
      <p>The file is registered. You can leave this page and return to the repository later.</p>
    </div>}
    {state === "ready" && document && <div className="lx-dropzone">
      <CheckCircle size={34}/><h2>Document ready.</h2><p>Processing finished for {document.filename}. Verify the extracted brief against the original.</p>
      <div className="lx-form-actions"><Link className="lx-button lx-button-primary" to={"/summary/" + document.id}>Read brief</Link>
        <Link className="lx-button" to={"/documents/" + document.id}>Open document</Link><button className="lx-button" onClick={reset}>Upload another</button></div>
    </div>}
    {state === "failed" && document && <div className="lx-dropzone" role="alert">
      <AlertCircle size={34}/><h2>Processing failed.</h2><p>The file is registered, but processing did not complete. The original document is still available from its record.</p>
      <div className="lx-form-actions"><Link className="lx-button" to={"/documents/" + document.id}>Open document</Link><button className="lx-button" onClick={reset}>Upload another</button></div>
    </div>}
    {(state === "upload-error" || state === "invalid") && <div className="lx-dropzone" role="alert">
      <AlertCircle size={34}/><h2>{state === "invalid" ? "Choose a valid file." : "Upload not confirmed."}</h2>
      <p>{error || "The upload could not be confirmed."}</p>
      {state === "upload-error" && <p>Check the repository before starting over. {uploadId ? "If the transfer completed, checking registration can recover it without uploading another copy." : "An interrupted request may still have reached the server."}</p>}
      <div className="lx-form-actions">
        {uploadId && <button className="lx-button lx-button-primary" onClick={() => void send(true)}>Check saved upload</button>}
        {state === "upload-error" && <Link className="lx-button" to="/documents">Check repository</Link>}
        <button className="lx-button" onClick={reset}>Choose another file</button>
      </div>
    </div>}
  </div>;
}
