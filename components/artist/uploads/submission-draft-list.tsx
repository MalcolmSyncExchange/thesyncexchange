"use client";
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {uploadRequestMessage} from '@/lib/media/submission-draft';
import {cn} from '@/lib/utils';
type Draft={id:string;title:string;revision?:number;file_count?:number;review_state?:string|null;can_delete?:boolean};
async function request<T>(body:Record<string,unknown>,signal?:AbortSignal):Promise<T>{
 const response=await fetch('/api/media',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(25000)]):AbortSignal.timeout(25000)});
 const value=await response.json();if(!response.ok)throw Error(uploadRequestMessage(value?.error));return value;
}
export function SubmissionDraftList({compact=false,currentDraft,disabled=false,catalogSection=false}:{
 compact?:boolean;currentDraft?:string;disabled?:boolean;catalogSection?:boolean;
}){
 const trigger=useRef<HTMLButtonElement|null>(null),fallback=useRef<HTMLElement|null>(null);
 const [drafts,setDrafts]=useState<Draft[]>([]),[trash,setTrash]=useState<Draft[]>([]),[selected,setSelected]=useState<Draft|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const controller=new AbortController();Promise.all([request<Draft[]>({action:'list'},controller.signal),request<Draft[]>({action:'list_deleted'},controller.signal)]).then(([active,deleted])=>{if(!controller.signal.aborted){setDrafts(active);setTrash(deleted);}}).catch(()=>{});return()=>controller.abort();},[currentDraft]);
 async function remove(){if(!selected)return;setBusy(true);setError('');try{
  const state=await request<{revision:number}>({action:'read',submission:selected.id});
  await request({action:'delete_draft',submission:selected.id,revision:state.revision});
  setDrafts(items=>items.filter(d=>d.id!==selected.id));setTrash(items=>[selected,...items]);setSelected(null);
  // A full same-origin navigation discards the deleted workspace's client state.
  if(selected.id===currentDraft)window.location.assign(new URL('/artist/submit',window.location.origin).href);
 }catch(e){setError(e instanceof Error?e.message:'Draft deletion could not be confirmed.');}finally{setBusy(false);}}
 async function restore(draft:Draft){setBusy(true);setError('');try{await request({action:'restore_draft',submission:draft.id});setTrash(items=>items.filter(d=>d.id!==draft.id));setDrafts(items=>[draft,...items]);}catch(e){setError(e instanceof Error?e.message:'Draft restoration could not be confirmed.');}finally{setBusy(false);}}
 if(!drafts.length&&!trash.length)return null;
 const list=<><ul className={compact?'mt-3 space-y-3 text-sm':'grid gap-3 sm:grid-cols-2'}>{drafts.slice(0,compact?100:6).map(d=><li key={d.id} className="rounded-lg border border-border p-3"><Link className={cn("block space-y-1 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent", catalogSection&&"min-h-11 [overflow-wrap:anywhere]")} href={'/artist/submit?draft='+d.id}><span className="block font-medium">{d.title}</span>{!compact?<span className="block text-xs text-muted-foreground">{d.review_state==='pending'?'Awaiting THE SEC audio review':d.review_state==='approved'?'Audio reviewed · catalog review remains separate':'Private draft'} · {d.file_count||0} file{d.file_count===1?'':'s'}</span>:null}</Link>{d.can_delete?<button type="button" className="mt-2 min-h-9 text-xs text-muted-foreground underline hover:text-destructive" disabled={busy||disabled} onClick={e=>{trigger.current=e.currentTarget;setError('');setSelected(d);}}>Delete draft<span className="sr-only">: {d.title}</span></button>:null}</li>)}</ul>
 {trash.length?<details className="mt-4 text-sm"><summary className="cursor-pointer text-muted-foreground">Deleted drafts ({trash.length})</summary><p className="my-2 text-xs text-muted-foreground">Removed from your desk. Private files and audit records are retained for recovery; shared or legal records are never erased here.</p><ul className="space-y-2">{trash.map(d=><li key={d.id} className="flex flex-wrap items-center justify-between gap-2"><span>{d.title}</span><button type="button" disabled={busy||disabled} className="min-h-9 underline" onClick={()=>void restore(d)}>Restore<span className="sr-only">: {d.title}</span></button></li>)}</ul></details>:null}
 {error&&!selected?<p role="alert" className="mt-3 text-sm text-destructive">{error}</p>:null}
 <Dialog.Root open={!!selected} onOpenChange={open=>{if(!open&&!busy)setSelected(null);}}><Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-50 bg-black/70"/><Dialog.Content onCloseAutoFocus={e=>{e.preventDefault();if(trigger.current?.isConnected)trigger.current.focus();else fallback.current?.focus();}} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-border bg-card p-6 shadow-xl" onEscapeKeyDown={e=>{if(busy)e.preventDefault();}} onPointerDownOutside={e=>{if(busy)e.preventDefault();}}><Dialog.Title className="text-lg font-semibold">Delete this private draft?</Dialog.Title><Dialog.Description className="text-sm leading-6 text-muted-foreground">“{selected?.title}” will leave your saved drafts and stop waiting for processing. Unsaved edits will be lost. You can restore the saved draft from Deleted drafts. Private files, job history, shared assets and legal records are preserved.</Dialog.Description>{error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}<div className="flex justify-end gap-3"><Dialog.Close disabled={busy} className="min-h-11 rounded-lg border border-border px-4">Keep draft</Dialog.Close><button type="button" disabled={busy} className="min-h-11 rounded-lg bg-destructive px-4 text-destructive-foreground" onClick={()=>void remove()}>{busy?'Deleting…':'Delete draft'}</button></div></Dialog.Content></Dialog.Portal></Dialog.Root></>;
 const sectionStyle=catalogSection?'mt-3 space-y-3 border-t border-border pt-4':'space-y-4 rounded-xl border border-border bg-card p-5';
 return compact?<details ref={element=>{fallback.current=element;}} tabIndex={-1} className="mt-5 rounded-xl border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Your saved drafts ({drafts.length})</summary>{list}</details>:(
  <section ref={element=>{fallback.current=element;}} tabIndex={-1} aria-label="Saved music submissions" className={sectionStyle}>
   <div className={cn("flex flex-wrap items-center justify-between", catalogSection?"gap-x-3":"gap-3")}>
    <h2 className={catalogSection?"font-semibold":"text-lg font-semibold"}>{catalogSection?"Music submissions":"Continue your music submissions"}</h2>
    <Link className={cn("text-sm underline underline-offset-4", catalogSection&&"inline-flex min-h-11 items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent")} href="/artist/submit">All drafts</Link>
   </div>
   {list}
  </section>
 );
}
