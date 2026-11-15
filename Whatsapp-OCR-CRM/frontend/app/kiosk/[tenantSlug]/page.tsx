"use client";
import { useState, useEffect, useRef } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { api } from "../../../lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, Store, Plus, LogOut, Minus, Eye, FileText } from "lucide-react";

interface ChatMsg { role: "user" | "assistant"; text: string; }
interface PendingItem { inventoryId: string; productName: string; qty: number; unit?: string; rate?: number; stock?: { availableQty:number; requestedQty:number; fulfilledQty:number; canFulfill:boolean; isOutOfStock:boolean; useStock:boolean } | null }

export default function KioskTenantPage() {
  const { tenantSlug } = useParams() as { tenantSlug: string };
  const searchParams = useSearchParams();
  const key = searchParams.get("key") || searchParams.get("token") || "";
  const router = useRouter();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [tenantName, setTenantName] = useState<string>(tenantSlug);
  const [greeting, setGreeting] = useState<string>("");
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [preview, setPreview] = useState<{ items: PendingItem[]; subtotal:number } | null>(null);
  const [showEndModal, setShowEndModal] = useState(false);
  const [showAnythingElse, setShowAnythingElse] = useState(false);
  const [showQuoteForm, setShowQuoteForm] = useState(false);
  const [quoteName, setQuoteName] = useState("");
  const [quotePhone, setQuotePhone] = useState("");
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteSent, setQuoteSent] = useState<{ number:string } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(()=>{ bottomRef.current?.scrollIntoView({ behavior:"smooth"})},[msgs, pending]);

  const kioskBase = `/kiosk/${tenantSlug}`;

  const startNewSession = async () => {
    if (!key) { setMsgs([{role:"assistant", text:"Invalid kiosk link — missing ?key=..."}]); return; }
    try {
      const r = await api.post(`${kioskBase}/session?key=${encodeURIComponent(key)}`);
      setSessionId(r.data.sessionId);
      setTenantName(r.data.tenantName || tenantSlug);
      const greet = r.data.greeting || `Welcome to ${r.data.tenantName || tenantSlug} 👋 How can I help you today? Looking for paper, pens, files or something else?`;
      setGreeting(greet);
      setMsgs([{ role:"assistant", text: greet }]);
      setPending([]);
      setPreview(null);
      setShowAnythingElse(false); setShowQuoteForm(false); setQuoteSent(null);
    } catch (e:any){
      const detail = e?.response?.data?.detail || "Failed to start session";
      const code = e?.response?.data?.code;
      if (code==="kiosk_invalid_key") setMsgs([{role:"assistant", text:"Invalid kiosk key — please check link from Settings → Kiosk"}]);
      else if (code==="subscription_expired") setMsgs([{role:"assistant", text:"Your subscription plan has expired. Please renew your plan."}]);
      else setMsgs([{role:"assistant", text: detail}]);
    }
  };

  const endSession = async () => {
    if (sessionId && key) { try{ await api.post(`${kioskBase}/session/${sessionId}/end?key=${encodeURIComponent(key)}`);} catch{}}
    setSessionId(null); setMsgs([]); setPending([]); setPreview(null); setShowEndModal(false); setShowAnythingElse(false); setShowQuoteForm(false); setQuoteSent(null);
  };

  const send = async () => {
    const text = input.trim(); if(!text || loading || !sessionId) return;
    // Handle closing flow yes/no internally
    if (showAnythingElse) {
      const lower=text.toLowerCase().trim();
      if(lower==="yes"||lower==="y"){ setMsgs(m=>[...m,{role:"user",text}]); setInput(""); setShowAnythingElse(false); setMsgs(m=>[...m,{role:"assistant",text:"Great — what else would you like to add?"}]); return; }
      if(lower==="no"||lower==="n"){ setMsgs(m=>[...m,{role:"user",text}]); setInput(""); setShowAnythingElse(false); setMsgs(m=>[...m,{role:"assistant",text:"Do you want to end this session?"}]); setTimeout(()=>setShowEndModal(true),400); return; }
    }
    // handle quotation yes
    if (text.toLowerCase().includes("yes") && msgs[msgs.length-1]?.text.includes("Shall I prepare")) {
      setMsgs(m => [...m, {role:"user", text}]);
      setInput("");
      setShowQuoteForm(true);
      setMsgs(m => [...m, {role:"assistant", text:"Please share your Name and WhatsApp number — you can send in one message e.g., 'Ramesh 9876543210'"}]);
      return;
    }
    setMsgs(m=>[...m,{role:"user", text}]); setInput(""); setLoading(true);
    try{
      const r = await api.post(`${kioskBase}/chat?key=${encodeURIComponent(key)}`, { content: text, sessionId });
      const reply = r.data.reply || "No reply";
      setMsgs(m=>[...m,{role:"assistant", text: reply}]);
      if (Array.isArray(r.data.items)) {
        // items is pending state from backend (tenant-isolated)
        const items: PendingItem[] = r.data.items.filter((it:any)=>it.inventoryId).map((it:any)=>({ inventoryId: it.inventoryId, productName: it.matchedName||it.product, qty: it.qty, unit: it.unit, rate: it.rate, stock: it.stock }));
        // merge: backend already handles pending accumulation, so replace
        if (items.length>0) setPending(items);
        // if backend indicates removal (pending decreased), also update
        if (r.data.pendingCount===0 && text.toLowerCase().includes("remove")) {
          // backend removed, reflect
          setPending(items);
        }
      }
      // auto-show anything else after quotation closing? handled via reply contains Shall I prepare
      if (reply.includes("Shall I prepare")) {
        // show quick Yes/No chips? user can type Yes
      }
    } catch(e:any){
      const detail=e?.response?.data?.detail||"Failed to get reply";
      const code=e?.response?.data?.code;
      if(code==="kiosk_invalid_key") setMsgs(m=>[...m,{role:"assistant", text:"Invalid kiosk key"}]);
      else if(code==="subscription_expired") setMsgs(m=>[...m,{role:"assistant", text:"Plan expired — please renew"}]);
      else setMsgs(m=>[...m,{role:"assistant", text: detail}]);
    } finally{ setLoading(false) }
  };

  const updateQty = (idx:number, delta:number) => {
    setPending(prev => {
      const next=[...prev]; const cur=next[idx]; if(!cur) return prev;
      const newQty=Math.max(1, cur.qty+delta); next[idx]={...cur, qty:newQty}; return next;
    });
    setPreview(null);
  };
  const removeItem = (idx:number) => { setPending(prev=>prev.filter((_,i)=>i!==idx)); setPreview(null); };

  const doPreview = async () => {
    if(!sessionId) return;
    try{
      // if pending edited via table, we need to send override? backend preview reads from last assistant items, but table edits are local.
      // So we first sync table edits via a hidden chat? Instead call preview with override via quotation endpoint logic: we pass items to preview by temporarily updating history?
      // Simpler: call preview then merge local pending stock
      const r = await api.post(`${kioskBase}/preview?key=${encodeURIComponent(key)}`, { sessionId });
      // r has stock, but local pending may have different qty (edited). Merge local qty with stock
      // If local pending differs from server pending, use local for display but fetch stock via preview with override?
      // For now, if local pending !== server items, call quotation stock check manually via preview with items param? Our preview doesn't accept items, so we sync local pending to server by sending a synthetic chat? Workaround: use r subtotal but display local pending
      let stockMap = new Map((r.data.items||[]).map((it:any)=>[it.inventoryId, it.stock]));
      const enriched = pending.map(p=>({ ...p, stock: stockMap.get(p.inventoryId) || p.stock || null }));
      const subtotal = enriched.reduce((s,it)=> s + (it.qty*(it.rate||0)),0);
      setPreview({ items: enriched as any, subtotal });
    } catch(e:any){ setPreview(null); }
  };

  const handlePrepareQuotation = () => { setShowQuoteForm(true); setMsgs(m=>[...m,{role:"assistant", text:"Please share your Name and WhatsApp number (e.g., Ramesh 9876543210) — you can send in one message or I’ll ask step by step."}]); };

  const submitQuotation = async () => {
    // flexible 1-msg: if user typed in chat "Ramesh 98765..." we already handle, but form also flexible
    let name = quoteName.trim(); let phone = quotePhone.trim();
    // if name contains phone combined
    if (name && !phone) {
      const digits=name.replace(/\D/g,"");
      if(digits.length>=10){ phone=digits.slice(-10); name=name.replace(/[\d\s\-\(\)]+/g,"").trim(); }
    }
    if (!name || !phone) { setMsgs(m=>[...m,{role:"assistant", text:"Please provide both Name and 10-digit WhatsApp number. You can type together like: Ramesh 9876543210"}]); return; }
    if(!sessionId){ setMsgs(m=>[...m,{role:"assistant", text:"No active session — please tap New Customer to start."}]); return; }
    if(pending.length===0){ setMsgs(m=>[...m,{role:"assistant", text:"Add items first — e.g., Need 10 Test Widget"}]); return; }
    setQuoteLoading(true);
    try{
      const payload:any = { sessionId, name, phone };
      // if table edited, send overrideItems
      if (pending.length>0) payload.items = pending.map(p=>({ productName: p.productName, qty:p.qty, unit:p.unit, rate:p.rate, inventoryId:p.inventoryId }));
      const r = await api.post(`${kioskBase}/quotation?key=${encodeURIComponent(key)}`, payload);
      setQuoteSent({ number: r.data.number });
      setMsgs(m=>[...m,{role:"assistant", text:`Quotation ${r.data.number} sent! We’ve sent it on WhatsApp to ${phone}. Is there anything else I can help you with?`}]);
      setShowQuoteForm(false); setShowAnythingElse(true); setQuoteName(""); setQuotePhone("");
    } catch(e:any){
      const detail=e?.response?.data?.detail||"Failed to create quotation";
      setMsgs(m=>[...m,{role:"assistant", text: detail }]);
    } finally{ setQuoteLoading(false) }
  };

  const handleAnythingElse = (ans:"yes"|"no") => {
    setShowAnythingElse(false);
    if(ans==="yes"){ setMsgs(m=>[...m,{role:"assistant", text:"How can I help you further?"}]); }
    else { setMsgs(m=>[...m,{role:"assistant", text:"Do you want to end the session?"}]); setTimeout(()=>setShowEndModal(true),400); }
  };

  if (!sessionId) {
    return (
      <div className="min-h-screen bg-slate-100 flex justify-center p-0 sm:p-4">
        <div className="w-full max-w-3xl bg-white sm:rounded-2xl shadow-xl flex flex-col h-[100dvh] sm:h-[85vh] sm:max-h-[960px] overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-brand text-white flex items-center gap-2 relative overflow-hidden">
            <Store className="h-5 w-5" /><span className="font-semibold">{tenantName}</span>
            <div className="absolute top-0 right-0 w-20 h-20 overflow-hidden pointer-events-none">
              <div className="absolute top-3 -right-7 bg-amber-400 text-amber-900 text-[10px] font-bold px-8 py-1 rotate-45 shadow">BETA</div>
            </div>
          </div>
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-6 bg-slate-50">
            <div className="w-20 h-20 rounded-full bg-brand/10 flex items-center justify-center"><Store className="h-10 w-10 text-brand" /></div>
            <div className="space-y-2"><h2 className="text-xl font-semibold text-ink">Welcome to {tenantName} 👋</h2><p className="text-sm text-ink-muted">Tap below to start a new shopping session</p></div>
            <Button onClick={startNewSession} size="lg" className="w-full max-w-xs bg-brand hover:bg-brand-hover text-white h-12 text-base"><Plus className="h-5 w-5 mr-2" />New Customer — Start Shopping</Button>
            <p className="text-xs text-ink-muted">Each customer gets a private chat — ATM-style isolated session</p>
            {!key && <p className="text-xs text-red-600">Missing ?key= — get link from Settings → Kiosk</p>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 flex justify-center p-0 sm:p-4">
      <div className="w-full max-w-3xl bg-white sm:rounded-2xl shadow-xl flex flex-col h-[100dvh] sm:h-[90vh] sm:max-h-[960px] overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-brand text-white flex items-center gap-2 relative overflow-hidden">
          <Store className="h-5 w-5" /><span className="font-semibold">{tenantName}</span>
          <span className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={()=>setShowEndModal(true)} className="h-7 text-xs bg-white/20 hover:bg-white/30 text-white border-0"><LogOut className="h-3 w-3 mr-1" />End Session</Button>
          </span>
          <div className="absolute top-0 right-0 w-20 h-20 overflow-hidden pointer-events-none">
            <div className="absolute top-3 -right-7 bg-amber-400 text-amber-900 text-[10px] font-bold px-8 py-1 rotate-45 shadow">BETA</div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50">
          {msgs.map((m,i)=>(
            <div key={i} className={`flex ${m.role==="user"?"justify-end":"justify-start"}`}>
              <div className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${m.role==="user"?"bg-brand text-white rounded-br-sm":"bg-white border border-line text-ink rounded-bl-sm"}`}>{m.text}</div>
            </div>
          ))}
          {/* Pending table below chat */}
          {pending.length>0 && (
            <div className="bg-white border border-line rounded-xl overflow-hidden">
              <div className="px-3 py-2 text-xs font-semibold text-ink-muted uppercase tracking-wide border-b">Your items — Product | Qty −/+ | Rate | Amt | Stock</div>
              <div className="divide-y">
                {pending.map((it,idx)=>(
                  <div key={it.inventoryId} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <div className="flex-1 min-w-0"><div className="font-medium truncate">{it.productName}</div><div className="text-xs text-ink-muted">{it.unit||"Pcs"} • ₹{it.rate ?? "-"}</div></div>
                    <div className="flex items-center gap-1">
                      <Button size="icon" variant="outline" className="h-7 w-7" onClick={()=>updateQty(idx,-1)}><Minus className="h-3 w-3" /></Button>
                      <span className="w-8 text-center font-mono">{it.qty}</span>
                      <Button size="icon" variant="outline" className="h-7 w-7" onClick={()=>updateQty(idx,1)}><Plus className="h-3 w-3" /></Button>
                    </div>
                    <div className="w-20 text-right font-mono text-xs">₹{((it.qty*(it.rate||0))).toLocaleString("en-IN")}</div>
                    <div className="w-24 text-xs text-right">
                      {it.stock?.useStock ? it.stock.isOutOfStock ? <span className="text-red-600">Out of Stock</span> : !it.stock.canFulfill ? <span className="text-amber-600">Only {it.stock.availableQty} avail</span> : <span className="text-green-600">In Stock</span> : <span className="text-ink-muted">—</span>}
                    </div>
                    <Button size="sm" variant="ghost" className="h-6 text-xs text-red-600" onClick={()=>removeItem(idx)}>Remove</Button>
                  </div>
                ))}
              </div>
              <div className="p-2 flex gap-2 border-t bg-slate-50">
                <Button size="sm" variant="outline" onClick={doPreview} className="flex-1"><Eye className="h-3 w-3 mr-1" />Preview</Button>
                <Button size="sm" className="flex-1 bg-brand hover:bg-brand-hover text-white" onClick={handlePrepareQuotation}><FileText className="h-3 w-3 mr-1" />Shall I prepare quotation?</Button>
              </div>
              {preview && (
                <div className="p-3 border-t text-sm space-y-1">
                  <div className="font-semibold">Quotation Preview</div>
                  {preview.items.map((it:any)=>(<div key={it.inventoryId} className="flex justify-between text-xs"><span>{it.productName} × {it.qty}</span><span>₹{(it.qty*(it.rate||0)).toLocaleString("en-IN")}</span></div>))}
                  <div className="flex justify-between font-bold border-t pt-1"><span>Subtotal</span><span>₹{preview.subtotal.toLocaleString("en-IN")}</span></div>
                </div>
              )}
            </div>
          )}
          {showAnythingElse && (
            <div className="flex justify-start"><div className="bg-white border border-line rounded-2xl rounded-bl-sm px-4 py-3 text-sm space-y-3"><div>Is there anything else I can help you with?</div><div className="flex gap-2"><Button size="sm" onClick={()=>handleAnythingElse("yes")} className="bg-brand text-white">Yes</Button><Button size="sm" variant="outline" onClick={()=>handleAnythingElse("no")}>No</Button></div></div></div>
          )}
          {showQuoteForm && !quoteSent && (
            <div className="bg-white border border-brand rounded-xl p-4 space-y-3">
              <div className="text-sm font-medium">Share your details for quotation</div>
              <Input placeholder="Name (e.g., Ramesh)" value={quoteName} onChange={e=>setQuoteName(e.target.value)} />
              <Input placeholder="WhatsApp number (10-digit)" value={quotePhone} onChange={e=>setQuotePhone(e.target.value.replace(/\D/g,"").slice(0,10))} />
              <div className="text-xs text-ink-muted">Or type in chat: “Ramesh 9876543210” in one message</div>
              <div className="flex gap-2"><Button onClick={submitQuotation} disabled={quoteLoading} className="flex-1 bg-brand text-white">{quoteLoading?"Sending...":"Send Quotation"}</Button><Button variant="outline" onClick={()=>setShowQuoteForm(false)}>Cancel</Button></div>
            </div>
          )}
          {quoteSent && <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800">✓ Quotation {quoteSent.number} sent on WhatsApp. Thank you!</div>}
          {loading && <div className="text-xs text-ink-muted">Assistant typing…</div>}
          <div ref={bottomRef} />
        </div>

        <div className="p-3 border-t bg-white flex gap-2">
          <Input value={input} onChange={e=>setInput(e.target.value)} placeholder="Ask for products... e.g., Need 10 Test Widget or make it 20 / remove pen" className="flex-1 h-11" onKeyDown={e=>{ if(e.key==="Enter"&&!e.shiftKey){ e.preventDefault(); void send(); }}} />
          <Button onClick={()=>void send()} disabled={loading||!input.trim()} className="h-11 w-11 p-0 bg-brand text-white shrink-0"><Send className="h-4 w-4" /></Button>
        </div>
      </div>

      {showEndModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl p-6 max-w-sm w-full space-y-4">
            <h3 className="font-semibold">End Session?</h3><p className="text-sm text-ink-muted">Clear chat for next customer. Next tap “New Customer”.</p>
            <div className="flex gap-2 justify-end"><Button variant="outline" onClick={()=>setShowEndModal(false)}>No, Continue</Button><Button onClick={endSession} className="bg-red-600 text-white">Yes, End</Button></div>
          </div>
        </div>
      )}
    </div>
  );
}
