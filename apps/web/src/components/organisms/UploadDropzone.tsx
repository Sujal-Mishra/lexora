import React, { useState, useRef, useEffect } from 'react';
import { Upload, FileText, CheckCircle, AlertCircle, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { UploadState, LegalDocument } from '../../types';
import { documentsApi } from '../../services/documentsApi';

export interface UploadDropzoneProps {
  onSuccess?: (doc: LegalDocument) => void;
  maxSizeMb?: number;
}

export const UploadDropzone: React.FC<UploadDropzoneProps> = ({
  onSuccess,
  maxSizeMb = 100,
}) => {
  const [state, setState] = useState<UploadState>('IDLE');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [currentStep, setCurrentStep] = useState<number>(0);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [liveMessage, setLiveMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [createdDoc, setCreatedDoc] = useState<LegalDocument | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const runningRequest = useRef<AbortController>();
  const stopProgress = useRef<() => void>();
  useEffect(() => () => { runningRequest.current?.abort(); stopProgress.current?.(); }, []);

  const steps = [
    'Uploading Document',
    'Extracting text',
    'Identifying document structure',
    'Preparing extracted brief',
  ];

  const handleFile = (file: File) => {
    if (!file.size || !/\.(pdf|png|jpe?g|tiff?)$/i.test(file.name)) {
      setErrorMessage("Select a non-empty PDF, PNG, JPEG or TIFF document.");
      setState("ERROR");
      return;
    }
    if (file.size > maxSizeMb * 1024 * 1024) {
      setErrorMessage(`Docket size exceeds chamber threshold of ${maxSizeMb}MB.`);
      setState('ERROR');
      return;
    }
    setSelectedFile(file);
    setState('SELECTED');
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleStartProcessing = async () => {
    if (!selectedFile || runningRequest.current) return;
    const controller = new AbortController();
    runningRequest.current = controller;
    setState('PROCESSING');
    setCurrentStep(0);
    setProgressPercent(0);
    setLiveMessage('Uploading document to your chambers...');

    try {
      // 1. Send file to backend upload endpoint
      const resultDoc = await documentsApi.uploadDocument(selectedFile, controller.signal);
      if (controller.signal.aborted) return;
      setCreatedDoc(resultDoc);

      // 2. Subscribe to real-time OCR and processing pipeline stream
      stopProgress.current = documentsApi.subscribeToProgress(resultDoc.id, (prog) => {
        if (controller.signal.aborted) return;
        setProgressPercent(prog.progressPercent);
        if (prog.message) setLiveMessage(prog.message);

        if (prog.step === 'UPLOADING') {
          setCurrentStep(0);
        } else if (prog.step === 'EXTRACTING_TEXT') {
          setCurrentStep(1);
        } else if (prog.step === 'UNDERSTANDING_STRUCTURE') {
          setCurrentStep(2);
        } else if (prog.step === 'PREPARING_SUMMARY') {
          setCurrentStep(3);
        } else if (prog.step === 'COMPLETED') {
          setCurrentStep(4);
          setProgressPercent(100);
          setState('SUCCESS');
          if (onSuccess) onSuccess(resultDoc);
          runningRequest.current = undefined;
        } else if (prog.step === 'FAILED') {
          setErrorMessage(prog.error || prog.message || 'Document processing failed.');
          setState('ERROR');
          runningRequest.current = undefined;
        }
      });
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        setErrorMessage(err instanceof Error ? err.message : 'Ingestion interrupted by registry connection error.');
        setState('ERROR');
      }
      if (runningRequest.current === controller) runningRequest.current = undefined;
    }
  };

  const reset = () => {
    runningRequest.current?.abort(); runningRequest.current = undefined;
    stopProgress.current?.(); stopProgress.current = undefined;
    if (fileInputRef.current) fileInputRef.current.value = '';
    setState('IDLE');
    setSelectedFile(null);
    setCurrentStep(0);
    setProgressPercent(0);
    setLiveMessage('');
    setErrorMessage('');
    setCreatedDoc(null);
  };

  return <div>
    <input type="file" ref={fileInputRef} accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff" className="hidden" onChange={e=>e.target.files?.[0]&&handleFile(e.target.files[0])}/>
    {state==="IDLE"&&<div className={"lx-dropzone"+(isDragOver?" is-hover":"")} onDragOver={e=>{e.preventDefault();setIsDragOver(true)}} onDragLeave={()=>setIsDragOver(false)} onDrop={handleDrop}>
       <Upload size={34} strokeWidth={1.2}/><h2>Drop your file here.</h2><p>PDF, PNG, JPEG or TIFF. Up to {maxSizeMb} MB per document.</p><button className="lx-button lx-button-primary" type="button" onClick={()=>fileInputRef.current?.click()}>Choose a file</button>
    </div>}
    {state==="SELECTED"&&selectedFile&&<div className="lx-dropzone"><FileText size={34} strokeWidth={1.2}/><h2 className="break-words max-w-full">{selectedFile.name}</h2><p>{(selectedFile.size/(1024*1024)).toFixed(2)} MB · Ready to upload</p><div className="lx-form-actions"><button className="lx-button" onClick={reset}>Choose another</button><button className="lx-button lx-button-primary" onClick={handleStartProcessing}>Start processing</button></div></div>}
    {state==="PROCESSING"&&<div className="lx-dropzone" role="status"><LoaderCircle size={34} className="lx-spinner"/><h2>{steps[Math.min(currentStep,steps.length-1)]}</h2><p>{liveMessage}</p><div className="w-full max-w-md"><div className="lx-filter-row mb-2"><span className="lx-meta">Progress</span><span className="lx-meta">{progressPercent}%</span></div><div className="lx-progress-track" role="progressbar" aria-label="Processing progress" aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100}><div style={{width:Math.max(0,Math.min(100,progressPercent))+"%"}}/></div></div><ol className="text-sm text-left space-y-2">{steps.map((step,i)=><li className="lx-meta" key={step}>{i<currentStep?"✓":i+1+"."} {step}</li>)}</ol></div>}
    {state==="SUCCESS"&&createdDoc&&<div className="lx-dropzone"><CheckCircle size={34}/><h2>Document ready.</h2><p>Processing finished for {createdDoc.filename}. Verify the brief against the original.</p><div className="lx-form-actions"><Link className="lx-button lx-button-primary" to={"/summary/"+createdDoc.id}>Read brief</Link><Link className="lx-button" to={"/documents/"+createdDoc.id}>Open document</Link><button className="lx-button" onClick={reset}>Upload another</button></div></div>}
    {state==="ERROR"&&<div className="lx-dropzone" role="alert"><AlertCircle size={34}/><h2>Could not process the file.</h2><p>{errorMessage||"Document processing failed."}</p><button className="lx-button" onClick={reset}>Choose a file again</button></div>}
  </div>;
};
