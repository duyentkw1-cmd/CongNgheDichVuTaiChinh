import {useCallback,useEffect,useState} from 'react';
import {Plus,Trash2,Check,Phone} from 'lucide-react';
import type {Debt,DebtKind,DebtList} from './types';
import {api,post,money,prettyDate} from './api';
import {Message,Sheet,Spinner} from './ui';

function addDays(iso:string,n:number){const[y,m,d]=iso.split('-').map(Number);const x=new Date(y,m-1,d+n);return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`;}
export function dueLabel(d:Debt){
  if(d.status==='paid')return 'Đã tất toán';
  if(d.days_left<0)return `Quá hạn ${-d.days_left} ngày`;
  if(d.days_left===0)return 'Đến hạn hôm nay';
  if(d.days_left<=3)return `Còn ${d.days_left} ngày`;
  return `Hạn ${prettyDate(d.due_date)}`;
}

export default function Debts({today,notify,onChanged}:{today:string;notify:(s:string)=>void;onChanged:()=>void}){
  const[data,setData]=useState<DebtList|null>(null),[kind,setKind]=useState<DebtKind>('receivable'),[showPaid,setShowPaid]=useState(false);
  const[error,setError]=useState(''),[form,setForm]=useState<Debt|'new'|null>(null),[paying,setPaying]=useState<Debt|null>(null),[version,setVersion]=useState(0);
  useEffect(()=>{let c=false;api<DebtList>('/api/debts').then(r=>{if(!c){setData(r);setError('');}}).catch(e=>{if(!c)setError(e.message);});return()=>{c=true;};},[version]);
  const reload=useCallback(()=>{setVersion(v=>v+1);onChanged();},[onChanged]);
  const closeForm=useCallback(()=>setForm(null),[]);
  const closePay=useCallback(()=>setPaying(null),[]);
  const s=data?.summary;
  const items=(data?.debts||[]).filter(d=>d.kind===kind&&(showPaid||d.status!=='paid'));
  const live=form&&form!=='new'?data?.debts.find(d=>d.id===form.id)||form:form;
  const isRecv=kind==='receivable';
  return <>
    {error&&<Message type="error">{error}</Message>}
    <div className="debt-summary">
      <button className={'debt-sum-card '+(isRecv?'selected':'')} onClick={()=>setKind('receivable')}><span>Khách còn nợ mình</span><strong className="income">{money(s?.receivable||0)}</strong>{!!s?.receivable_overdue&&<small className="expense">Quá hạn {money(s.receivable_overdue)}</small>}</button>
      <button className={'debt-sum-card '+(!isRecv?'selected':'')} onClick={()=>setKind('payable')}><span>Mình còn nợ NCC</span><strong className="expense">{money(s?.payable||0)}</strong>{!!s?.payable_overdue&&<small className="expense">Quá hạn {money(s.payable_overdue)}</small>}</button>
    </div>
    <div className="ledger-filters"><div className="chips"><button className={!showPaid?'active':''} onClick={()=>setShowPaid(false)}>Còn nợ</button><button className={showPaid?'active':''} onClick={()=>setShowPaid(true)}>Tất cả</button></div><button className="primary debt-add" onClick={()=>setForm('new')}><Plus size={16}/> {isRecv?'Thêm khoản phải thu':'Thêm khoản phải trả'}</button></div>
    {!data&&!error&&<div className="skeleton"><div/><div/></div>}
    {items.map(d=><div className={'debt-row '+d.status} key={d.id}>
      <button className="debt-main" onClick={()=>setForm(d)}><strong>{d.partner}</strong><span>{d.note||'Phát sinh '+prettyDate(d.issue_date)}</span><small className={'debt-badge '+d.status}>{dueLabel(d)}</small></button>
      <div className="debt-amount"><strong>{money(d.remaining)}</strong>{d.paid>0&&<small>Đã trả {money(d.paid)} / {money(d.amount)}</small>}{d.status!=='paid'&&<button className="debt-pay" onClick={()=>setPaying(d)}>{isRecv?'Thu tiền':'Trả tiền'}</button>}</div>
    </div>)}
    {data&&!items.length&&<div className="empty"><strong>{isRecv?'Chưa có khoản phải thu':'Chưa có khoản phải trả'}</strong><p>Nhấn nút thêm để theo dõi hạn thanh toán và nhận nhắc hạn.</p></div>}
    <p className="footnote">Khoản đến hạn trong 3 ngày hoặc quá hạn sẽ hiện ở chuông thông báo.</p>
    {form&&live&&<Sheet title={form==='new'?(isRecv?'Thêm khoản phải thu':'Thêm khoản phải trả'):'Chi tiết công nợ'} onClose={closeForm}><DebtForm debt={live} kind={kind} today={today} notify={notify} onDone={()=>{closeForm();reload();}} onChanged={reload}/></Sheet>}
    {paying&&<Sheet title={paying.kind==='receivable'?'Thu tiền khách':'Trả tiền nhà cung cấp'} subtitle={paying.partner} onClose={closePay}><PayForm debt={paying} today={today} notify={notify} onDone={()=>{closePay();reload();}}/></Sheet>}
  </>;
}

function DebtForm({debt,kind,today,notify,onDone,onChanged}:{debt:Debt|'new';kind:DebtKind;today:string;notify:(s:string)=>void;onDone:()=>void;onChanged:()=>void}){
  const ed=debt==='new'?null:debt;
  const[f,setF]=useState({partner:ed?.partner||'',phone:ed?.phone||'',amount:ed?String(ed.amount):'',issue_date:ed?.issue_date||today,due_date:ed?.due_date||addDays(today,30),note:ed?.note||''});
  const[busy,setBusy]=useState(false),[error,setError]=useState('');
  const set=(k:string)=>(e:React.ChangeEvent<HTMLInputElement>)=>setF({...f,[k]:e.target.value});
  const k=ed?ed.kind:kind;
  async function save(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');
    try{const body={kind:k,partner:f.partner.trim(),phone:f.phone.trim()||null,amount:Number(f.amount),issue_date:f.issue_date,due_date:f.due_date,note:f.note.trim()};
      if(ed)await api('/api/debts/'+ed.id,{method:'PUT',body:JSON.stringify(body)});else await post('/api/debts',body);
      notify('Đã lưu công nợ.');onDone();}
    catch(err){setError((err as Error).message);}finally{setBusy(false);}}
  async function remove(){if(!ed||!window.confirm('Xóa khoản công nợ này?'))return;setBusy(true);
    try{await api('/api/debts/'+ed.id,{method:'DELETE'});notify('Đã xóa công nợ.');onDone();}catch(err){setError((err as Error).message);setBusy(false);}}
  async function removePayment(pid:string){if(!ed||!window.confirm('Hủy lần thanh toán này? Khoản thu/chi tương ứng trong sổ cũng bị xóa.'))return;
    try{await api(`/api/debts/${ed.id}/payments/${pid}`,{method:'DELETE'});notify('Đã hủy lần thanh toán.');onChanged();onDone();}catch(err){setError((err as Error).message);}}
  return <form className="budget-form" onSubmit={save}>
    <label>{k==='receivable'?'Tên khách hàng':'Tên nhà cung cấp'}<input required maxLength={100} value={f.partner} onChange={set('partner')} placeholder={k==='receivable'?'Ví dụ: Chị Lan':'Ví dụ: Cô Hoa - bột mì'}/></label>
    <label>Số điện thoại (tùy chọn)<input type="tel" maxLength={20} value={f.phone} onChange={set('phone')}/></label>
    <label>Số tiền (VND)<input type="number" min="1" step="1" required value={f.amount} onChange={set('amount')}/></label>
    <div className="form-row"><label>Ngày phát sinh<input type="date" required max={today} value={f.issue_date} onChange={set('issue_date')}/></label><label>Hạn thanh toán<input type="date" required min={f.issue_date} value={f.due_date} onChange={set('due_date')}/></label></div>
    <label>Ghi chú<input maxLength={300} value={f.note} onChange={set('note')} placeholder="Ví dụ: 20 bao bột, đợt 1"/></label>
    {ed&&ed.payments.length>0&&<div><h3>Lịch sử thanh toán</h3>{ed.payments.map(p=><div className="debt-pay-item" key={p.id}><span>{prettyDate(p.date)} · {p.method==='cash'?'Tiền mặt':'Chuyển khoản'}</span><strong>{money(p.amount)}</strong><button type="button" className="icon-button" aria-label="Hủy lần thanh toán" onClick={()=>removePayment(p.id)}><Trash2 size={15}/></button></div>)}</div>}
    {ed?.phone&&<a className="text-link" href={'tel:'+ed.phone}><Phone size={14}/> Gọi {ed.phone}</a>}
    {error&&<Message type="error">{error}</Message>}
    <button className="primary" disabled={busy}>{busy?<Spinner/>:<Check size={18}/>} Lưu</button>
    {ed&&<button type="button" className="text-link" onClick={remove} disabled={busy}>Xóa khoản này</button>}
  </form>;
}

function PayForm({debt,today,notify,onDone}:{debt:Debt;today:string;notify:(s:string)=>void;onDone:()=>void}){
  const[amount,setAmount]=useState(String(debt.remaining)),[paidOn,setPaidOn]=useState(today),[method,setMethod]=useState<'cash'|'transfer'>('cash'),[note,setNote]=useState(''),[ledger,setLedger]=useState(true);
  const[busy,setBusy]=useState(false),[error,setError]=useState('');
  const recv=debt.kind==='receivable';
  async function save(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');
    try{await post(`/api/debts/${debt.id}/payments`,{amount:Number(amount),paid_on:paidOn,method,note:note.trim(),record_in_ledger:ledger});notify(recv?'Đã ghi nhận tiền thu.':'Đã ghi nhận tiền trả.');onDone();}
    catch(err){setError((err as Error).message);}finally{setBusy(false);}}
  return <form className="budget-form" onSubmit={save}>
    <Message>Còn lại <strong>{money(debt.remaining)}</strong> · {dueLabel(debt)}. Có thể {recv?'thu':'trả'} từng phần.</Message>
    <label>Số tiền {recv?'thu':'trả'} lần này (VND)<input type="number" min="1" max={debt.remaining} step="1" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
    <div className="form-row"><label>Ngày<input type="date" required max={today} value={paidOn} onChange={e=>setPaidOn(e.target.value)}/></label><label>Hình thức<select value={method} onChange={e=>setMethod(e.target.value as 'cash'|'transfer')}><option value="cash">Tiền mặt</option><option value="transfer">Chuyển khoản</option></select></label></div>
    <label>Ghi chú<input maxLength={300} value={note} onChange={e=>setNote(e.target.value)}/></label>
    <label className="debt-check"><input type="checkbox" checked={ledger} onChange={e=>setLedger(e.target.checked)}/> Ghi luôn vào sổ giao dịch ({recv?'tiền thu':'tiền chi'})</label>
    {error&&<Message type="error">{error}</Message>}
    <button className="primary" disabled={busy}>{busy?<Spinner/>:<Check size={18}/>} {recv?'Xác nhận đã thu':'Xác nhận đã trả'}</button>
  </form>;
}
