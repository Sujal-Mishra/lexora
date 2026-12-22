import { apiJson, ApiError, jsonRequest } from "./http";
import type { LegalDocument } from "../types";

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
};
export const SUPPORTED_MIME_TYPES = [...new Set(Object.values(MIME_BY_EXTENSION))];
export type UploadConfig = { mode: "local" | "blob"; enabled: boolean; maxBytes: number; acceptedTypes: string[] };
export type TransferEvent =
  | { stage: "registering" }
  | { stage: "local-upload" }
  | { stage: "direct-upload"; percentage?: number }
  | { stage: "finalizing" };
export type UploadSession = { uploadId: string; pathname: string; clientToken: string; expiresAt: string | number };
type UploadOptions = { signal: AbortSignal; onTransfer?: (event: TransferEvent) => void; onUploadId?: (id: string) => void };
type PutPrivateFile = (session: UploadSession, file: File, contentType: string, options: UploadOptions) => Promise<void>;

function validateConfig(value: unknown): UploadConfig {
  const config = value as UploadConfig;
  if (!config || !["local", "blob"].includes(config.mode) || typeof config.enabled !== "boolean" ||
      !Number.isSafeInteger(config.maxBytes) || config.maxBytes < 1 || !Array.isArray(config.acceptedTypes) ||
      !config.acceptedTypes.every(x => typeof x === "string") || !config.acceptedTypes.length) {
    throw new Error("The document upload configuration is unavailable.");
  }
  return config;
}

export function validateUploadFile(file: Pick<File, "name" | "size">, config: UploadConfig, clientMaxBytes = Infinity): string {
  if (!config.enabled) throw new Error("Uploads are disabled for this chambers.");
  if (!file.name || !file.size) throw new Error("Choose a non-empty document.");
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  const mimeType = MIME_BY_EXTENSION[extension];
  if (!mimeType || !config.acceptedTypes.includes(mimeType)) {
    throw new Error("Choose a document in one of the allowed formats.");
  }
  if (file.size > Math.min(config.maxBytes, clientMaxBytes)) {
    throw new Error("This document exceeds the upload size limit.");
  }
  return mimeType;
}

function hasSignature(bytes: Uint8Array, expectedType: string) {
  const starts = (...prefix: number[]) => prefix.every((value, index) => bytes[index] === value);
  switch (expectedType) {
    case "application/pdf": return starts(37, 80, 68, 70, 45);
    case "image/png": return starts(137, 80, 78, 71, 13, 10, 26, 10);
    case "image/jpeg": return starts(255, 216, 255);
    default: return false;
  }
}
export async function validateFileSignature(file: File, expectedType: string) {
  if (!hasSignature(new Uint8Array(await file.slice(0, 8).arrayBuffer()), expectedType)) {
    throw new Error("The file content does not match its extension. Choose a valid document.");
  }
}

function validateSession(raw: unknown): UploadSession {
  const session=raw as UploadSession;
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  if(!session||typeof session.uploadId!=="string"||!uuid.test(session.uploadId)||
     typeof session.pathname!=="string"||typeof session.clientToken!=="string"||
     !session.clientToken.startsWith("vercel_blob_client_")||!["number","string"].includes(typeof session.expiresAt))
    throw new Error("The upload could not be authorized.");
  const [provider,area,tenant,name,...rest]=session.pathname.split("/");
  const [id,extension,...extra]=name?.split(".")||[];
  const expiry=typeof session.expiresAt==="number"?session.expiresAt:Date.parse(session.expiresAt);
  if(provider!=="blob"||area!=="staging"||!uuid.test(tenant||"")||id!==session.uploadId||
    !["pdf","png","jpg"].includes(extension)||rest.length||extra.length||!Number.isFinite(expiry)||expiry<=Date.now())
    throw new Error("The upload authorization is invalid or expired.");
  return session;
}
const putPrivateFile:PutPrivateFile=async(session,file,contentType,options)=>{
  try{
    // The token is scoped to an immutable staging object only. The server
    // promotes the validated original into a different, non-client-writeable key.
    // Keep transfer single-part (25 MiB cap) to conserve Hobby operations.
    const {put}=await import("@vercel/blob/client");
    await put(session.pathname,file,{access:"private",token:session.clientToken,contentType,multipart:false,abortSignal:options.signal,
      onUploadProgress:({percentage})=>{if(!options.signal.aborted&&Number.isFinite(percentage))options.onTransfer?.({stage:"direct-upload",percentage:Math.max(0,Math.min(100,percentage))});}
    });
  }catch{
    // Do not expose a signed token, object key or provider error details.
    throw new Error("The private file transfer was interrupted. Check the saved upload before trying again.");
  }
};

/** API and private-transfer seams are injected only for deterministic local tests. */
export function createDocumentUploadClient(deps: {
  request?: typeof apiJson;
  putPrivateFile?: PutPrivateFile;
  mapDocument: (raw: any) => LegalDocument;
}) {
  const request = deps.request ?? apiJson;
  const transfer = deps.putPrivateFile ?? putPrivateFile;
  const documentFrom = (raw: any): LegalDocument => {
    if (!raw || typeof raw.id !== "string" || !raw.id || typeof raw.status !== "string") {
      throw new Error("The server did not confirm a saved document. Check the repository before retrying.");
    }
    return deps.mapDocument(raw);
  };
  const finalize = async (id: string, signal: AbortSignal) => {
    return documentFrom(await request("/documents/uploads/" + encodeURIComponent(id) + "/finalize",
      { method: "POST", signal }));
  };
  return {
    async getConfig(signal: AbortSignal): Promise<UploadConfig> {
      return validateConfig(await request("/documents/upload-config", { signal }));
    },
    finalize,
    async send(file: File, config: UploadConfig, options: UploadOptions): Promise<LegalDocument> {
      const mimeType = validateUploadFile(file, config);
      await validateFileSignature(file, mimeType);
      options.signal.throwIfAborted();
      if (config.mode === "local") {
        options.onTransfer?.({ stage: "local-upload" });
        const form = new FormData();
        form.append("document", file);
        return documentFrom(await request("/documents/upload", { method: "POST", body: form, signal: options.signal }));
      }
      options.onTransfer?.({ stage: "registering" });
      const session = validateSession(await request("/documents/uploads/initiate", {
        ...jsonRequest("POST", { filename: file.name, size: file.size, mimeType }),
        signal: options.signal,
      }));
      options.onUploadId?.(session.uploadId);
      options.signal.throwIfAborted();
      options.onTransfer?.({ stage: "direct-upload" });
      await transfer(session, file, mimeType, options);
      options.signal.throwIfAborted();
      options.onTransfer?.({ stage: "finalizing" });
      return finalize(session.uploadId, options.signal);
    },
  };
}
export function uploadFailureMessage(error: unknown) {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "The upload was interrupted. Check the repository before retrying.";
}
