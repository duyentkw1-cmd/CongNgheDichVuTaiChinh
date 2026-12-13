import {useState,useEffect,useRef} from 'react';
import {ShieldCheck,Mic,Camera,PenLine,Sparkles,Upload,ArrowRight,Check,ChevronLeft,Square,Trash2,ImagePlus,History,ChevronDown} from 'lucide-react';
import type {Draft,DraftItem,EntryMode,Meta,Transaction,Kind} from './types';
import {api,post,ApiError,money,prettyDate,newRequestId} from './api';
import {Sheet,Message,Spinner} from './ui';
import {startListening,stopListening,stopSpeaking,isSpeechSupported,speakVietnamese} from './speechToText';
// Phone photos are often 3–5 MB at 4000px; the server only needs ~1800px to read
// a receipt. Shrinking here cuts upload time and server work. Falls back to the
// original file if the browser cannot decode it.
// Without explicit width/height, browsers open the camera at 640x480, which is
// too small for OCR; the camera request below asks for up to 2560x1920.
const MAX_IMAGE_SIDE=2000;
type QuickConfirmDecision='confirm'|'reject'|null;
function classifyQuickConfirmation(rawTranscript:string):QuickConfirmDecision{
 const cleanNoPunct=rawTranscript.trim().toLowerCase().replace(/[.,!?…]/g,' ').replace(/\s+/g,' ').trim();
 if(!cleanNoPunct)return null;
 const hasAccentedDungNeg=/\bđừng\b/i.test(cleanNoPunct);
 const folded=cleanNoPunct.replace(/\bđừng\b/gi,'dung_neg').replace(/đ/g,'d').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().replace(/(^|\s)0(?=\s|$)/g,'$1khong').trim();
 const hasCorrectionCue=/\d|\bk\b|\b(?:nghin|ngan|trieu|cu|chai|chuc|lit|xi|lop|tram|sua|doi|chuyen|sang|thanh|nham thanh|nham sang|bot)\b/i.test(folded);
 if(hasCorrectionCue)return null;
 const hasNegation=hasAccentedDungNeg||/\b(?:khong|no|nope|ko|k|chua|thoi|huy|nham|sai|bo|dung_neg)\b/i.test(folded);
 const isPureConfirm=/^(?:(?:o|a|um|uhm)\s+)?(co|co a|co chu|co nha|co nhe|co roi|co di|co luu|co ghi|co muon|co co|u|uh|um|vang|vang a|da|da co|da vang|da dung|da luu|da ghi|ok|oke|okay|ok luu di|ok ghi di|luu|luu di|luu luon|luu nhe|luu lai|luu vao so|ghi|ghi di|ghi luon|ghi nhe|ghi lai|ghi vao so|chuan|chuan roi|chuan luon|dung|dung roi|chinh xac|duoc|duoc roi|roi|dong y|yes|yep|yeah|chot|chot di)$/i.test(folded);
 if(isPureConfirm&&!hasNegation)return 'confirm';
 const isPureReject=/^(?:(?:o|a|um|uhm)\s+)?(khong|khong a|khong chu|khong nha|khong nhe|khong dau|khong co|khong phai|khong dung|chua dung|khong luu|khong luu dau|khong ghi|khong ghi dau|khong ghi lai|khong muon|khong can|khong khong|khong di|hong|hong a|hong nha|no|nope|ko|k|nham|nham roi|thoi|thoi bo|thoi huy|thoi khong luu|huy|huy di|huy bo|sai|sai roi|bo|bo di|bo qua|bo qua di|noi lai|noi lai di|noi lai tu dau|lam lai|lam lai di|thu lai|ghi lai tu dau|dung_neg|dung_neg luu|dung_neg ghi|dung_neg luu nua|dung_neg ghi nua)$/i.test(folded);
 if(isPureReject)return 'reject';
 return null;
}
function formatSpokenVndClient(amount:number|null|undefined):string{
 if(amount==null||amount<=0)return '';
 const ty=Math.floor(amount/1_000_000_000),remTy=amount%1_000_000_000;
 const trieu=Math.floor(remTy/1_000_000),remTrieu=remTy%1_000_000;
 const nghin=Math.floor(remTrieu/1_000),dong=remTrieu%1_000;
 const parts:string[]=[];
 if(ty>0)parts.push(`${ty} tỷ`);
 if(trieu>0)parts.push(ty>0&&trieu<100?`${String(trieu).padStart(2,'0')} triệu`:`${trieu} triệu`);
 if(nghin>0)parts.push((ty>0||trieu>0)&&nghin<100?`${String(nghin).padStart(2,'0')} nghìn`:`${nghin} nghìn`);
 if(dong>0)parts.push(`${dong} đồng`);
 else if(parts.length)parts[parts.length-1]+=' đồng';
 return parts.join(' ');
}
async function shrinkImage(input:File):Promise<File>{
 try{
  const bmp=await createImageBitmap(input,{imageOrientation:'from-image'});
  const ratio=Math.min(1,MAX_IMAGE_SIDE/Math.max(bmp.width,bmp.height));
  if(ratio===1&&input.size<1024*1024){bmp.close();return input;}
  const c=document.createElement('canvas');c.width=Math.round(bmp.width*ratio);c.height=Math.round(bmp.height*ratio);
  const ctx=c.getContext('2d');if(!ctx){bmp.close();return input;}
  ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bmp,0,0,c.width,c.height);bmp.close();
  const blob=await new Promise<Blob|null>(r=>c.toBlob(r,'image/jpeg',.85));
  if(!blob||blob.size>=input.size)return input;
  return new File([blob],input.name.replace(/\.\w+$/,'')+'.jpg',{type:'image/jpeg'});
 }catch{return input;}
}
type Props={mode:EntryMode;editing:Transaction|null;meta:Meta;onClose:()=>void;onSaved:(message:string)=>void};
export default function Entry({mode,editing,meta,onClose,onSaved}:Props){
 const blank=():Draft=>({kind:'expense',amount:null,description:'',category:'materials',date:meta.today,payment:'cash',scope:'business',source:'manual',raw_text:'',attachment_id:null});
 const[tab,setTab]=useState<EntryMode>(mode==='manual'?'text':mode),[step,setStep]=useState<'input'|'review'>(editing||mode==='manual'?'review':'input');
 const[draft,setDraft]=useState<Draft>(editing?{...editing}:blank()),[items,setItems]=useState<DraftItem[]>([]),[text,setText]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const[confirmStatus,setConfirmStatus]=useState('');
 const[isListeningConfirm,setIsListeningConfirm]=useState(false);
 const[file,setFile]=useState<File|null>(null),[preview,setPreview]=useState(''),[keepImage,setKeepImage]=useState(false);
 const[recording,setRecording]=useState(false),[seconds,setSeconds]=useState(0),[audio,setAudio]=useState<Blob|null>(null),[audioUrl,setAudioUrl]=useState('');
 const[camera,setCamera]=useState(false),[duplicate,setDuplicate]=useState(false),[allowDuplicate,setAllowDuplicate]=useState(false),[confirmDelete,setConfirmDelete]=useState(false);
 const[history,setHistory]=useState<{action:string;at:string;detail:string}[]|null>(null);
 const recorder=useRef<MediaRecorder|null>(null),micStream=useRef<MediaStream|null>(null),camStream=useRef<MediaStream|null>(null),video=useRef<HTMLVideoElement>(null);
 const requestId=useRef(newRequestId()),uploadId=useRef<string|null>(null);
 const mountedRef=useRef(true),savedRef=useRef(false),voiceFlowSeqRef=useRef(0),busyRef=useRef(false),confirmInterimTimerRef=useRef<number|null>(null),recordRef=useRef<(forceStart?:boolean,retryCount?:number)=>Promise<void>>(async()=>{});
 busyRef.current=busy;

 function clearConfirmInterimTimer(){
  if(confirmInterimTimerRef.current!==null){
   window.clearTimeout(confirmInterimTimerRef.current);
   confirmInterimTimerRef.current=null;
  }
 }

 function cancelVoiceFlow(){
  voiceFlowSeqRef.current+=1;
  clearConfirmInterimTimer();
  stopListening();
  stopSpeaking();
  setIsListeningConfirm(false);
  setConfirmStatus('');
 }

 useEffect(()=>{
  mountedRef.current=true;
  return()=>{
   mountedRef.current=false;
   voiceFlowSeqRef.current+=1;
   clearConfirmInterimTimer();
   stopListening();
   if(!savedRef.current)stopSpeaking();
   if(recorder.current?.state==='recording')recorder.current.stop();
   micStream.current?.getTracks().forEach(t=>t.stop());
   camStream.current?.getTracks().forEach(t=>t.stop());
  };
 },[]);
 useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);},[file]);
 useEffect(()=>{if(!audio)return;const url=URL.createObjectURL(audio);setAudioUrl(url);return()=>URL.revokeObjectURL(url);},[audio]);
 useEffect(()=>{if(!recording)return;const timer=setInterval(()=>setSeconds(s=>{if(s>=29){stopListening();if(recorder.current?.state==='recording')recorder.current.stop();return 30;}return s+1;}),1000);return()=>clearInterval(timer);},[recording]);
 useEffect(()=>{if(!camera)return;let active=true;async function open(){try{if(!navigator.mediaDevices?.getUserMedia)throw new Error('Camera cần trình duyệt Chrome/Edge trên localhost hoặc HTTPS.');const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:2560},height:{ideal:1920}},audio:false});if(!active){stream.getTracks().forEach(t=>t.stop());return;}camStream.current=stream;if(video.current){video.current.srcObject=stream;await video.current.play();}}catch{setError('Chưa mở được camera. Hãy cấp quyền hoặc chọn Tải ảnh lên.');setCamera(false);}}void open();return()=>{active=false;camStream.current?.getTracks().forEach(t=>t.stop());};},[camera]);

 function switchTab(next:EntryMode){
  cancelVoiceFlow();
  if(recording){recorder.current?.stop();setRecording(false);}
  setCamera(false);setTab(next);setStep('input');setError('');setDuplicate(false);setConfirmDelete(false);
 }

 function goBackToInput(restartVoice=false){
  cancelVoiceFlow();
  setStep('input');
  setError('');
  if(restartVoice){
   setTab('voice');
   setText('');
   const retrySeq=++voiceFlowSeqRef.current;
   setConfirmStatus('Đã nhận "Không" — Vâng, mời bạn nói lại từ đầu nhé...');
   speakVietnamese('Vâng, mời bạn nói lại từ đầu nhé.',()=>{
    if(!mountedRef.current||voiceFlowSeqRef.current!==retrySeq)return;
    setTimeout(()=>{
     if(mountedRef.current&&voiceFlowSeqRef.current===retrySeq)void recordRef.current(true,0);
    },150);
   });
  }
 }

 function review(result:Draft,source:EntryMode){
  const seq=++voiceFlowSeqRef.current;
  stopListening();
  stopSpeaking();
  setIsListeningConfirm(false);
  const newDraft:Draft={...blank(),...result,source};
  const newItems=result.items||[];
  setDraft(newDraft);
  setItems(newItems);
  setStep('review');
  setError('');
  setDuplicate(false);
  setAllowDuplicate(false);
  if(result.confirmation_message){
   setConfirmStatus('Trợ lý đang đọc lời nhắc...');
   speakVietnamese(result.confirmation_message,()=>{
    if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
    if(source==='voice'&&isSpeechSupported()){
     setTimeout(()=>{
      if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
      listenForConfirmation(newDraft,newItems,0);
     },160);
    }else{
     setConfirmStatus('Đã đọc xong lời nhắc. Bạn kiểm tra và bấm lưu.');
    }
   });
  }else{
   setConfirmStatus('');
  }
 }

 function listenForConfirmation(currentDraft:Draft,currentItems:DraftItem[]=items,retryCount=0){
  if(!isSpeechSupported()||!mountedRef.current)return;
  const seq=voiceFlowSeqRef.current;
  clearConfirmInterimTimer();
  stopListening();
  stopSpeaking();
  setIsListeningConfirm(true);
  setConfirmStatus(
   currentItems.length>1
    ?'Đang lắng nghe: Bạn nói "Có" để lưu cả danh sách, hoặc "Không" để nói lại...'
    :'Đang lắng nghe: Bạn nói "Có" để lưu ngay, "Không" để nói lại, hoặc đọc số tiền muốn sửa...'
  );

  let processed=false;
  let latestTranscript='';

  const handleTranscript=async(transcript:string)=>{
   if(processed||!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
   const clean=transcript.trim().toLowerCase();
   if(!clean)return;

   processed=true;
   clearConfirmInterimTimer();
   setIsListeningConfirm(false);
   stopListening();

   const quick=classifyQuickConfirmation(transcript);

   if(currentItems.length>1){
    if(quick==='confirm'){
     setConfirmStatus(`Đang lưu ${currentItems.length} giao dịch vào sổ...`);
     const ok=await saveAllItems(currentItems,currentDraft);
     if(ok){
      speakVietnamese(`Đã lưu ${currentItems.length} giao dịch vào sổ.`);
     }else if(mountedRef.current){
      setConfirmStatus('Chưa lưu được danh sách giao dịch. Bạn kiểm tra lỗi bên dưới.');
      speakVietnamese('Chưa lưu được danh sách giao dịch. Bạn kiểm tra lại bên dưới nhé.');
     }
     return;
    }
    if(quick==='reject'){
     goBackToInput(true);
     return;
    }
    setConfirmStatus('Bạn kiểm tra danh sách bên dưới hoặc nói "Có" để lưu, "Không" để nói lại.');
    speakVietnamese('Bạn nói Có để lưu cả danh sách, hoặc Không để nói lại từ đầu nhé.',()=>{
     if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
     setTimeout(()=>{
      if(mountedRef.current&&voiceFlowSeqRef.current===seq)listenForConfirmation(currentDraft,currentItems,0);
     },160);
    });
    return;
   }

   if(quick==='confirm'){
    setConfirmStatus('Đã xác nhận. Đang lưu vào sổ...');
    const ok=await save(currentDraft);
    if(ok){
     const spokenAmt=formatSpokenVndClient(currentDraft.amount);
     const kindLabel=currentDraft.kind==='income'?'thu':'chi';
     speakVietnamese(spokenAmt?`Đã lưu khoản ${kindLabel} ${spokenAmt} vào sổ.`:`Đã lưu khoản ${kindLabel} vào sổ.`);
    }else if(mountedRef.current){
     setConfirmStatus('Chưa lưu được. Bạn kiểm tra lại thông tin bên dưới.');
     speakVietnamese('Chưa lưu được vào sổ. Bạn kiểm tra lại thông tin bên dưới nhé.');
    }
    return;
   }

   if(quick==='reject'){
    goBackToInput(true);
    return;
   }

   setConfirmStatus(`Bạn vừa nói: "${transcript}"`);
   try{
    const pending={
     type:currentDraft.kind==='income'?'thu':'chi',
     amount:currentDraft.amount,
     item_summary:currentDraft.description||'giao dịch'
    };
    const res=await post<{
     action:'CONFIRM_SAVE'|'RETRY_SPEAK'|'UPDATE_AND_CONFIRM'|'UNCLEAR';
     reply_message:string;
     updated_draft?:{type:'thu'|'chi';amount:number;item_summary:string};
    }>('/api/ai/market-assistant/confirm',{
     confirmation_transcript:transcript,
     pending_draft:pending,
     use_llm:false
    });
    if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;

    if(res.action==='CONFIRM_SAVE'){
     setConfirmStatus('Đã xác nhận. Đang lưu vào sổ...');
     const ok=await save(currentDraft);
     if(ok){
      speakVietnamese(res.reply_message||'Đã lưu vào sổ.');
     }else if(mountedRef.current){
      setConfirmStatus('Chưa lưu được. Bạn kiểm tra lại thông tin bên dưới.');
      speakVietnamese('Chưa lưu được vào sổ. Bạn kiểm tra lại thông tin bên dưới nhé.');
     }
    }else if(res.action==='RETRY_SPEAK'){
     goBackToInput(true);
    }else if(res.action==='UPDATE_AND_CONFIRM'&&res.updated_draft){
     const updatedKind:Kind=res.updated_draft.type==='thu'?'income':'expense';
     const kindChanged=updatedKind!==currentDraft.kind;
     const updatedDesc=res.updated_draft.item_summary&&res.updated_draft.item_summary!=='giao dịch'
      ?res.updated_draft.item_summary
      :currentDraft.description;
     const updatedDraft:Draft={
      ...currentDraft,
      kind:updatedKind,
      category:kindChanged?(updatedKind==='income'?'sales':'materials'):currentDraft.category,
      description:updatedDesc,
      amount:res.updated_draft.amount,
      confirmation_message:res.reply_message
     };
     setDraft(updatedDraft);
     setConfirmStatus(res.reply_message);
     speakVietnamese(res.reply_message,()=>{
      if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
      setTimeout(()=>{
       if(mountedRef.current&&voiceFlowSeqRef.current===seq)listenForConfirmation(updatedDraft,[],0);
      },160);
     });
    }else{
     const unclearMsg=res.reply_message||'Tôi chưa nghe rõ. Bạn nói Có để lưu hoặc Không để nói lại nhé.';
     setConfirmStatus(unclearMsg);
     speakVietnamese(unclearMsg,()=>{
      if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
      setTimeout(()=>{
       if(mountedRef.current&&voiceFlowSeqRef.current===seq)listenForConfirmation(currentDraft,currentItems,0);
      },160);
     });
    }
   }catch{
    if(mountedRef.current&&voiceFlowSeqRef.current===seq){
     setConfirmStatus('Không phân tích được phản hồi. Bạn có thể bấm nút trên màn hình.');
    }
   }
  };

  startListening(
   (transcript,isFinal)=>{
    if(!mountedRef.current||voiceFlowSeqRef.current!==seq||processed)return;
    latestTranscript=transcript.trim();
    if(!latestTranscript)return;
    clearConfirmInterimTimer();
    if(isFinal){
     void handleTranscript(latestTranscript);
     return;
    }
    setConfirmStatus(`Đang nghe: "${latestTranscript}"...`);
    const quickInterim=classifyQuickConfirmation(latestTranscript);
    const delayMs=quickInterim==='confirm'?260:quickInterim==='reject'?420:1100;
    confirmInterimTimerRef.current=window.setTimeout(()=>{
     if(mountedRef.current&&voiceFlowSeqRef.current===seq&&!processed&&latestTranscript){
      void handleTranscript(latestTranscript);
     }
    },delayMs);
   },
   (err)=>{
    clearConfirmInterimTimer();
    if(!mountedRef.current||voiceFlowSeqRef.current!==seq||processed)return;
    if(latestTranscript){
     void handleTranscript(latestTranscript);
     return;
    }
    if((err?.error==='no-speech'||err?.error==='aborted')&&retryCount<2){
     setConfirmStatus('Chưa nghe thấy bạn trả lời, đang lắng nghe lại...');
     window.setTimeout(()=>{
      if(mountedRef.current&&voiceFlowSeqRef.current===seq&&!processed){
       listenForConfirmation(currentDraft,currentItems,retryCount+1);
      }
     },160);
     return;
    }
    setIsListeningConfirm(false);
    if(err?.error==='not-allowed'||err?.error==='service-not-allowed'){
     setConfirmStatus('Trình duyệt chưa cấp quyền micro. Bạn cấp quyền mic hoặc bấm nút Lưu bên dưới.');
    }else if(err?.error==='network'){
     setConfirmStatus('Mất kết nối nhận diện giọng nói của trình duyệt. Bạn bấm "Bật mic nói Có / Không" hoặc bấm nút bên dưới.');
    }else if(err?.error==='audio-capture'){
     setConfirmStatus('Không tìm thấy micro đang hoạt động. Bạn kiểm tra micro hoặc bấm nút bên dưới.');
    }else{
     setConfirmStatus('Chưa nghe rõ phản hồi. Bạn bấm "Bật mic nói Có / Không" hoặc bấm nút Lưu.');
    }
   },
   ()=>{
    clearConfirmInterimTimer();
    if(!mountedRef.current||voiceFlowSeqRef.current!==seq||processed)return;
    if(latestTranscript){
     void handleTranscript(latestTranscript);
     return;
    }
    setIsListeningConfirm(false);
    setConfirmStatus('Đã tắt mic nghe xác nhận. Bạn bấm "Bật mic nói Có / Không" hoặc bấm nút Lưu.');
   }
  );
 }

 async function analyze(value=text,sample=false,source:EntryMode=tab){setBusy(true);setError('');try{const result=await post<Draft>('/api/ai/text',{text:value,sample});if(mountedRef.current)review(result,source==='manual'?'text':source);}catch(e){if(mountedRef.current)setError((e as Error).message);}finally{if(mountedRef.current)setBusy(false);}}
 async function uploadAnalysis(kind:'image'|'voice'){const payload=kind==='image'?file:audio;if(!payload)return;setBusy(true);setError('');try{const form=new FormData();form.append('file',payload,kind==='image'?'receipt.jpg':audio?.type.includes('mp4')?'recording.mp4':'recording.webm');const result=await api<Draft>('/api/ai/'+kind,{method:'POST',body:form});if(mountedRef.current)review(result,kind);}catch(e){if(mountedRef.current)setError((e as Error).message);}finally{if(mountedRef.current)setBusy(false);}}
 async function selectImage(input:File|undefined){if(!input)return;setError('');setCamera(false);uploadId.current=null;if(!['image/jpeg','image/png','image/webp'].includes(input.type)){setError('Hãy chọn ảnh JPG, PNG hoặc WebP.');return;}const small=await shrinkImage(input);if(small.size>5*1024*1024){setError('Ảnh tối đa 5 MB. Vui lòng chọn ảnh nhỏ hơn.');return;}setFile(small);setKeepImage(false);}
 async function capture(){const v=video.current;if(!v||!v.videoWidth){setError('Camera chưa sẵn sàng.');return;}const c=document.createElement('canvas');const ratio=Math.min(1,MAX_IMAGE_SIDE/Math.max(v.videoWidth,v.videoHeight));c.width=v.videoWidth*ratio;c.height=v.videoHeight*ratio;c.getContext('2d')?.drawImage(v,0,0,c.width,c.height);c.toBlob(b=>{if(b)void selectImage(new File([b],'anh-chung-tu.jpg',{type:'image/jpeg'}));},'image/jpeg',.85);}

 async function startLocalRecorder(){
  try{
   if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw new Error();
   const stream=await navigator.mediaDevices.getUserMedia({audio:true});
   micStream.current=stream;
   const mime=['audio/webm;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
   const rec=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);
   recorder.current=rec;
   const chunks:BlobPart[]=[];
   rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
   rec.onstop=()=>{setAudio(new Blob(chunks,{type:rec.mimeType}));setRecording(false);stream.getTracks().forEach(t=>t.stop());};
   setSeconds(0);setAudio(null);setAudioUrl('');rec.start();setRecording(true);
  }catch{
   setError('Chưa truy cập được micro. Hãy cấp quyền trên Chrome/Edge ở localhost hoặc dùng câu mẫu / nhập tay.');
  }
 }

 async function record(forceStart=false,retryCount=0){
  setError('');
  if(recording&&!forceStart){
   stopListening();
   recorder.current?.stop();
   setRecording(false);
   return;
  }
  stopSpeaking();
  const seq=++voiceFlowSeqRef.current;
  setConfirmStatus('');
  if(isSpeechSupported()){
   setRecording(true);
   setSeconds(0);
   let latestVoiceTranscript='';
   let voiceHandled=false;
   startListening(
    (transcript,isFinal)=>{
     if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
     latestVoiceTranscript=transcript;
     setText(transcript);
     if(isFinal&&!voiceHandled){
      voiceHandled=true;
      setRecording(false);
      void analyze(transcript,false,'voice');
     }
    },
    (err)=>{
     if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
     setRecording(false);
     if((err?.error==='network'||err?.error==='service-not-allowed')&&meta.ai.voice){
      void startLocalRecorder();
      return;
     }
     if((err?.error==='aborted'||err?.error==='no-speech')&&forceStart&&retryCount<2){
      setConfirmStatus('Đang bật lại micro để bạn nói từ đầu...');
      window.setTimeout(()=>{
       if(mountedRef.current&&voiceFlowSeqRef.current===seq){
        void recordRef.current(true,retryCount+1);
       }
      },220);
      return;
     }
     if(err?.error==='no-speech'){
      setError('Chưa nghe thấy bạn nói. Hãy chạm micro và nói lại nhé.');
      return;
     }
     const msg=err?.error==='not-allowed'?'Chưa cấp quyền micro trên trình duyệt.':(err?.message||'Lỗi nhận diện giọng nói.');
     setError(msg);
    },
    ()=>{
     if(!mountedRef.current||voiceFlowSeqRef.current!==seq)return;
     setRecording(false);
     if(!voiceHandled&&latestVoiceTranscript.trim()){
      voiceHandled=true;
      void analyze(latestVoiceTranscript,false,'voice');
     }
    },
    {continuous:true,silenceMs:1800}
   );
   return;
  }
  await startLocalRecorder();
 }
 recordRef.current=record;

 function setKind(kind:Kind){setDraft(d=>({...d,kind,category:kind==='income'?'sales':'materials'}));}

 async function save(customDraft?:Draft):Promise<boolean>{
  if(busyRef.current)return false;
  voiceFlowSeqRef.current+=1;
  clearConfirmInterimTimer();
  stopListening();
  setIsListeningConfirm(false);
  const rawTarget=customDraft||draft;
  const safeDescription=(rawTarget.description||'').trim()||(rawTarget.kind==='income'?'Khoản thu':'Khoản chi');
  const target:Draft={...rawTarget,description:safeDescription};
  if(target.amount==null||target.amount<=0){
   setError('Vui lòng nhập số tiền hợp lệ trước khi lưu.');
   return false;
  }
  setBusy(true);busyRef.current=true;setError('');
  try{
   let attachmentId=target.attachment_id;
   if(file&&keepImage){
    if(!uploadId.current){
     const f=new FormData();f.append('file',file);
     uploadId.current=(await api<{id:string}>('/api/attachments',{method:'POST',body:f})).id;
    }
    attachmentId=uploadId.current;
   }
   const payload={...target,request_id:requestId.current,allow_duplicate:allowDuplicate,attachment_id:attachmentId};
   await api('/api/transactions'+(editing?'/'+editing.id:''),{method:editing?'PUT':'POST',body:JSON.stringify(payload)});
   savedRef.current=true;
   onSaved(editing?'Đã cập nhật giao dịch.':'Đã ghi vào sổ. Báo cáo đã được cập nhật.');
   onClose();
   return true;
  }catch(e){
   setError((e as Error).message);
   if(e instanceof ApiError&&e.status===409)setDuplicate(true);
   return false;
  }finally{
   busyRef.current=false;
   if(mountedRef.current)setBusy(false);
  }
 }

 function updateItem(idx:number,patch:Partial<DraftItem>){setItems(prev=>prev.map((it,i)=>i===idx?{...it,...patch}:it));}
 function removeItem(idx:number){setItems(prev=>prev.filter((_,i)=>i!==idx));}

 async function saveAllItems(customItems?:DraftItem[],customDraft?:Draft):Promise<boolean>{
  const list=customItems||items;
  const base=customDraft||draft;
  if(busyRef.current||!list.length)return false;
  voiceFlowSeqRef.current+=1;
  stopListening();
  setIsListeningConfirm(false);
  setBusy(true);busyRef.current=true;setError('');
  try{
   let attachmentId=base.attachment_id;
   if(file&&keepImage){
    if(!uploadId.current){
     const f=new FormData();f.append('file',file);
     uploadId.current=(await api<{id:string}>('/api/attachments',{method:'POST',body:f})).id;
    }
    attachmentId=uploadId.current;
   }
   for(const it of list){
    const payload={kind:it.kind,amount:it.amount,description:it.description,category:it.category,date:base.date,payment:base.payment,scope:'business' as const,source:base.source,raw_text:base.raw_text,request_id:newRequestId(),allow_duplicate:true,attachment_id:attachmentId};
    await api('/api/transactions',{method:'POST',body:JSON.stringify(payload)});
   }
   savedRef.current=true;
   onSaved(`Đã ghi ${list.length} giao dịch vào sổ. Báo cáo đã được cập nhật.`);
   onClose();
   return true;
  }catch(e){
   setError((e as Error).message);
   return false;
  }finally{
   busyRef.current=false;
   if(mountedRef.current)setBusy(false);
  }
 }

 async function remove(){if(!editing)return;setBusy(true);try{await api('/api/transactions/'+editing.id,{method:'DELETE'});onSaved('Đã xóa giao dịch khỏi sổ và báo cáo.');onClose();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function loadHistory(){if(!editing)return;try{setHistory(await api('/api/transactions/'+editing.id+'/history'));}catch(e){setError((e as Error).message);}}
 const sampleVoice='Hôm nay mua nguyên liệu hết sáu trăm nghìn, trả tiền mặt.';

 const assistantBanner=!editing&&draft.confirmation_message?(
  <div style={{background:'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',border:'1px solid #86efac',borderRadius:12,padding:'12px 14px',marginBottom:14}}>
   <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:4}}>
    <div style={{display:'flex',alignItems:'center',gap:6,color:'#15803d',fontWeight:600,fontSize:13}}>
     <Sparkles size={16}/> Trợ lý giọng nói tiểu thương chợ:
    </div>
    {isListeningConfirm&&<span style={{fontSize:12,color:'#dc2626',fontWeight:600,display:'flex',alignItems:'center',gap:5}}>
     <span style={{display:'inline-block',width:8,height:8,borderRadius:'50%',background:'#dc2626'}}/> Đang nghe bạn nói "Có" / "Không"...
    </span>}
   </div>
   <div style={{fontSize:13.5,color:'#1e293b',lineHeight:1.45,fontWeight:500}}>
    “{draft.confirmation_message}”
   </div>
   {confirmStatus&&<div style={{fontSize:12,color:isListeningConfirm?'#dc2626':'#15803d',marginTop:6,fontStyle:'italic',fontWeight:isListeningConfirm?600:400}}>
    {confirmStatus}
   </div>}
   <div style={{display:'flex',flexWrap:'wrap',gap:8,marginTop:10}}>
    {items.length>1?(
     <button type="button" className="primary" style={{padding:'6px 14px',fontSize:12,borderRadius:8}} onClick={()=>{void saveAllItems();}}>
      <Check size={14}/> Đúng rồi, ghi cả {items.length} khoản!
     </button>
    ):(
     <button type="submit" className="primary" style={{padding:'6px 14px',fontSize:12,borderRadius:8}}>
      <Check size={14}/> Đúng rồi, ghi vào sổ!
     </button>
    )}
    {isSpeechSupported()&&!isListeningConfirm&&<button type="button" className="secondary" style={{padding:'6px 14px',fontSize:12,borderRadius:8,display:'flex',alignItems:'center',gap:4}} onClick={()=>listenForConfirmation(draft,items)}>
     <Mic size={14}/> Bật mic nói Có / Không
    </button>}
    <button type="button" className="secondary" style={{padding:'6px 14px',fontSize:12,borderRadius:8}} onClick={()=>goBackToInput(false)}>
     Nói lại từ đầu
    </button>
   </div>
  </div>
 ):null;

 return <Sheet title={editing?'Chi tiết giao dịch':step==='review'?'Kiểm tra & xác nhận':'Ghi một khoản mới'} subtitle={editing?prettyDate(editing.date):step==='review'?'Xem lại số tiền trước khi ghi vào sổ.':'Chọn cách thuận tiện nhất cho bạn.'} onClose={onClose}>
 {!editing&&<div className="entry-tabs">{([['voice','Giọng nói',Mic],['image','Hình ảnh',Camera],['text','Tự nhập',PenLine]] as const).map(([k,label,Icon])=><button key={k} disabled={busy} className={tab===k?'selected':''} onClick={()=>switchTab(k)}><Icon size={18}/>{label}</button>)}</div>}
 {step==='input'&&<>
 {tab==='voice'&&<><div className={'voice-panel '+(recording?'recording':'')}><div className="voice-waves">{Array.from({length:19},(_,i)=><i key={i} style={{height:(10+Math.abs(Math.sin(i*2))*35)+'px',animationDelay:i*.06+'s'}}/>)}</div><button className="record-button" onClick={()=>void record()} aria-label={recording?'Dừng ghi âm':'Bắt đầu ghi âm'}>{recording?<Square size={26} fill="currentColor"/>:<Mic size={30}/>}</button><h3>{recording?`Đang nghe… ${seconds}s`:(confirmStatus||'Chạm micro và nói')}</h3><p>“Mua nguyên liệu 600 nghìn,<br/>trả bằng tiền mặt.”</p><small>{isSpeechSupported()?'Tự động nhận diện chữ & phân loại khi ngừng nói':'Ghi tối đa 30 giây · Xin quyền micro khi chạm'}</small></div><label className="secondary audio-upload"><Upload size={16}/> Hoặc tải bản ghi<input type="file" accept="audio/*,.webm,.m4a,.wav,.mp3" onChange={e=>{const f=e.target.files?.[0];if(f){if(f.size>5*1024*1024){setError('Bản ghi tối đa 5 MB và 30 giây.');}else{setAudio(f);setSeconds(0);setError('');}}e.target.value='';}}/></label>{audioUrl&&<div className="audio-preview"><audio controls src={audioUrl}/><p>{seconds?`Đã ghi ${seconds} giây.`:'Đã chọn bản ghi.'} Bạn có thể nghe lại.</p>{meta.ai.voice&&<button className="primary" disabled={busy} onClick={()=>uploadAnalysis('voice')}>{busy?<Spinner/>:<Sparkles size={18}/>} Nhận dạng bản ghi</button>}</div>}{!meta.ai.voice&&!isSpeechSupported()&&<Message>Chưa có bộ nhận giọng nói. Xem AI trên máy trong Tài khoản. Bạn vẫn có thể ghi âm, nghe lại hoặc nhập bản chép.</Message>}<button className="sample-button" disabled={busy||recording} onClick={()=>{setText(sampleVoice);void analyze(sampleVoice,true,'voice');}}><Sparkles size={17}/> Thử câu mẫu (văn bản) <ArrowRight size={16}/></button><label>Bản chép / chỉnh lại lời nói<textarea value={text} onChange={e=>setText(e.target.value)} placeholder="Nhập câu bạn muốn ghi nhận hoặc nói qua micro…" rows={3}/></label><button className="primary" style={{marginTop:'12px',width:'100%'}} disabled={!text.trim()||busy||!meta.ai.text} onClick={()=>analyze()}>{busy?<Spinner/>:<Sparkles size={18}/>} Phân tích dữ liệu giọng nói</button></>}
 {tab==='image'&&<>{camera?<div className="camera-view"><video ref={video} playsInline muted/><button className="primary" onClick={capture}><Camera size={20}/> Chụp ảnh</button><button className="text-link" onClick={()=>setCamera(false)}>Đóng camera</button></div>:preview?<div className="receipt-preview"><img src={preview} alt="Ảnh chứng từ bạn đã chọn"/><button className="icon-button" aria-label="Bỏ ảnh" onClick={()=>{setFile(null);uploadId.current=null;}}><Trash2 size={18}/></button></div>:<div className="upload-placeholder"><span><ImagePlus size={32}/></span><h3>Ghi nhanh từ chứng từ</h3><p>Chụp rõ nội dung và tổng tiền.<br/>JPG, PNG, WebP · tối đa 5 MB</p></div>}<div className="image-actions"><button className="secondary" onClick={()=>setCamera(true)}><Camera size={18}/> Chụp ảnh</button><label className="secondary upload-label"><Upload size={18}/> Tải ảnh lên<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{void selectImage(e.target.files?.[0]);e.target.value='';}}/></label></div>{file&&<label className="checkbox"><input type="checkbox" checked={keepImage} onChange={e=>setKeepImage(e.target.checked)}/><span>Lưu ảnh kèm giao dịch sau khi xác nhận</span></label>}{file&&meta.ai.image&&<button className="primary" disabled={busy} onClick={()=>uploadAnalysis('image')}>{busy?<Spinner/>:<Sparkles size={18}/>} Đọc thông tin từ ảnh</button>}{!meta.ai.image&&<Message>Chưa có bộ đọc ảnh. Xem AI trên máy trong Tài khoản để cài Tesseract; hoặc nhập nội dung chứng từ.</Message>}<button className="sample-button" disabled={busy} onClick={async()=>{setBusy(true);try{const res=await fetch('/sample-receipt.png');if(!res.ok)throw new Error('Không mở được ảnh mẫu.');const blob=await res.blob();await selectImage(new File([blob],'chung-tu-mau.png',{type:'image/png'}));setText('');if(!meta.ai.image)throw new Error('Cần cài Tesseract để đọc ảnh mẫu. Xem mục AI trên máy.');const form=new FormData();form.append('file',blob,'chung-tu-mau.png');review(await api<Draft>('/api/ai/image',{method:'POST',body:form}),'image');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><Sparkles size={17}/> Thử chứng từ mẫu <ArrowRight size={16}/></button><label>Nội dung trên chứng từ<textarea rows={3} placeholder="Ví dụ: Mua nguyên liệu 650.000 đồng…" value={text} onChange={e=>setText(e.target.value)}/></label>{text.trim()&&<button className="secondary" onClick={()=>analyze()} disabled={busy||!meta.ai.text}>Phân tích nội dung đã nhập</button>}</>}
 {tab==='text'&&<><div className="text-intro"><span className="sparkle-box"><Sparkles size={21}/></span><div><h3>Ghi theo cách bạn nói</h3><p>Một câu ngắn, đầy đủ số tiền và nội dung.</p></div></div><textarea className="quick-text" aria-label="Nội dung thu chi" value={text} onChange={e=>setText(e.target.value)} placeholder="Ví dụ: Hôm nay thu tiền bán hàng 2 triệu, chuyển khoản." rows={5}/><div className="example-chips"><button onClick={()=>setText('Mua nguyên liệu 800 nghìn, trả tiền mặt')}>Mua nguyên liệu 800 nghìn</button><button onClick={()=>setText('Thu tiền bán hàng 2 triệu, chuyển khoản')}>Thu tiền bán hàng 2 triệu</button></div><button className="primary" disabled={!text.trim()||busy||!meta.ai.text} onClick={()=>analyze()}>{busy?<Spinner/>:<Sparkles size={18}/>} Phân tích & phân loại</button><button className="manual-link" onClick={()=>{setDraft({...blank(),description:text});setStep('review');}}><PenLine size={16}/> Hoặc điền biểu mẫu trực tiếp</button>{!meta.ai.text&&<Message>Thiếu mô hình phân loại. Mở Tài khoản → AI trên máy để xem hướng dẫn.</Message>}<p className="footnote">Phân tích trên máy. Bạn kiểm tra trước khi lưu.</p></>}
 <p className="local-privacy"><ShieldCheck size={14}/> Dữ liệu được xử lý trên máy của bạn.</p>
 </>}
 {step==='review'&&items.length>1&&<div className="review-form">
  {assistantBanner}
  <div className="analysis-label"><Sparkles size={15}/>AI phát hiện danh sách {items.length} giao dịch<span>Kiểm tra & xác nhận</span></div>
  <div style={{display:'flex',flexDirection:'column',gap:10,marginBottom:15}}>
   {items.map((it,idx)=>(
    <div key={idx} style={{border:'1px solid #dce4d4',background:'#fff',borderRadius:14,padding:12}}>
     <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
      <div className="kind-toggle" style={{display:'inline-flex',gap:3,padding:3,borderRadius:8}}>
       <button type="button" className={it.kind==='expense'?'expense selected':''} style={{padding:'4px 10px',fontSize:11,borderRadius:6}} onClick={()=>updateItem(idx,{kind:'expense',category:it.kind==='income'?'materials':it.category})}>− Chi</button>
       <button type="button" className={it.kind==='income'?'income selected':''} style={{padding:'4px 10px',fontSize:11,borderRadius:6}} onClick={()=>updateItem(idx,{kind:'income',category:it.kind==='expense'?'sales':it.category})}>+ Thu</button>
      </div>
      <button type="button" className="icon-button" style={{width:28,height:28}} onClick={()=>removeItem(idx)} aria-label="Xóa dòng"><Trash2 size={15}/></button>
     </div>
     <div style={{display:'grid',gridTemplateColumns:'1fr 110px',gap:8,marginBottom:8}}>
      <input value={it.description} onChange={e=>updateItem(idx,{description:e.target.value})} placeholder="Nội dung giao dịch" style={{fontSize:12,padding:'8px 10px'}} maxLength={300}/>
      <div style={{position:'relative',display:'flex',alignItems:'center'}}>
       <input type="text" inputMode="numeric" value={it.amount==null?'':it.amount.toLocaleString('vi-VN')} onChange={e=>{const v=e.target.value.replace(/[^0-9]/g,'');updateItem(idx,{amount:v?Number(v):0});}} style={{fontSize:12,padding:'8px 20px 8px 8px',textAlign:'right'}}/>
       <span style={{position:'absolute',right:6,fontSize:11,color:'#888',pointerEvents:'none'}}>₫</span>
      </div>
     </div>
     <select value={it.category} onChange={e=>updateItem(idx,{category:e.target.value})} style={{fontSize:11,padding:'6px 8px'}}>
      {meta.categories.filter(c=>c.kind===it.kind).map(c=><option value={c.id} key={c.id}>{c.label}</option>)}
     </select>
    </div>
   ))}
  </div>
  <div className="form-row">
   <label>Ngày phát sinh<input type="date" required max={meta.today} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label>
   <label>Hình thức thanh toán<select value={draft.payment} onChange={e=>setDraft({...draft,payment:e.target.value as 'cash'|'transfer'})}><option value="cash">Tiền mặt</option><option value="transfer">Chuyển khoản</option></select></label>
  </div>
  {file&&<label className="checkbox" style={{marginTop:10}}><input type="checkbox" checked={keepImage} onChange={e=>setKeepImage(e.target.checked)}/><span>Lưu ảnh kèm các giao dịch</span></label>}
  <button className="primary" type="button" disabled={busy} onClick={()=>{void saveAllItems();}} style={{marginTop:16}}>
   {busy?<Spinner/>:<Check size={19}/>} Xác nhận & lưu cả {items.length} giao dịch vào sổ
  </button>
  <button className="manual-link" type="button" onClick={()=>goBackToInput(false)}><ChevronLeft size={16}/> Quay lại nội dung nhập</button>
 </div>}
 {step==='review'&&items.length<=1&&<form className="review-form" onSubmit={e=>{e.preventDefault();void save();}}>
 {assistantBanner}
 {!editing&&draft.engine&&!draft.confirmation_message&&<div className="analysis-label"><Sparkles size={15}/>AI trên máy đã gợi ý<span>Bạn là người xác nhận</span></div>}
 <div className="kind-toggle"><button type="button" className={draft.kind==='expense'?'expense selected':''} onClick={()=>setKind('expense')}>− Khoản chi</button><button type="button" className={draft.kind==='income'?'income selected':''} onClick={()=>setKind('income')}>+ Khoản thu</button></div>
 <label className="amount-label">Số tiền (VND)<div><input type="text" inputMode="numeric" aria-label="Số tiền VND" value={draft.amount==null?'':draft.amount.toLocaleString('vi-VN')} onChange={e=>{const value=e.target.value.replace(/[^0-9]/g,'');setDraft({...draft,amount:value?Number(value):null});}} placeholder="0" required/><span>₫</span></div></label>
 <label>Nội dung<input required maxLength={300} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})} placeholder="Khoản thu / chi này là gì?"/></label>
 {!!draft.receipt_items?.length&&<details className="source-details receipt-items"><summary>Xem {draft.receipt_items.length} món trên hóa đơn <ChevronDown size={15}/></summary><ul>{draft.receipt_items.map((it,i)=><li key={i}><span>{it.name}</span><b>{it.amount==null?'—':money(it.amount)}</b></li>)}</ul><small>Tên món và giá do máy đọc từ ảnh, có thể sai.</small></details>}
 <div className="form-row"><label>Nhóm phân loại<select value={draft.category} onChange={e=>setDraft({...draft,category:e.target.value})}>{meta.categories.filter(c=>c.kind===draft.kind).map(c=><option value={c.id} key={c.id}>{c.label}</option>)}</select></label><label>Ngày phát sinh<input type="date" required max={meta.today} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label></div>
 <div className="form-row"><label>Hình thức thanh toán<select value={draft.payment} onChange={e=>setDraft({...draft,payment:e.target.value as 'cash'|'transfer'})}><option value="cash">Tiền mặt</option><option value="transfer">Chuyển khoản</option></select></label></div>
 {draft.category==='capital'&&<Message>Khoản này được tính vào tổng thu, không tính vào doanh thu bán hàng.</Message>}
 {draft.classification&&<div className="model-score">Điểm gợi ý danh mục: {Math.round(draft.classification.score*100)}% · {draft.classification.needs_review?'Cần kiểm tra kỹ':'Có thể chỉnh lại'}<small>Điểm của mô hình, không phải cam kết chính xác.</small></div>}
 {(draft.raw_text||editing)&&<details className="source-details"><summary>Nội dung gốc & lịch sử <ChevronDown size={15}/></summary>{draft.raw_text&&<p>{draft.raw_text}</p>}{draft.attachment_id&&<img src={'/api/attachments/'+draft.attachment_id} alt="Ảnh chứng từ đã lưu"/>}{preview&&<img src={preview} alt="Ảnh chứng từ đang kiểm tra"/>}{editing&&<><button type="button" className="text-link" onClick={loadHistory}><History size={15}/> Xem lịch sử</button>{history&&<ul>{history.length?history.map((h,i)=><li key={i}>{{create:'Tạo giao dịch',edit:'Chỉnh sửa',delete:'Xóa'}[h.action]||h.action} · {new Date(h.at).toLocaleString('vi-VN')}{h.action==='edit'&&<small> Có lưu bản trước và sau chỉnh sửa tại máy chủ.</small>}</li>):<li>Giao dịch được tạo từ dữ liệu mẫu.</li>}</ul>}</>}</details>}
 {file&&<label className="checkbox"><input type="checkbox" checked={keepImage} onChange={e=>setKeepImage(e.target.checked)}/><span>Lưu ảnh kèm giao dịch</span></label>}
 {duplicate&&<label className="checkbox"><input type="checkbox" checked={allowDuplicate} onChange={e=>setAllowDuplicate(e.target.checked)}/><span>Tôi đã kiểm tra, đây là một giao dịch khác.</span></label>}
 <button className="primary" disabled={busy||(duplicate&&!allowDuplicate)}>{busy?<Spinner/>:<Check size={19}/>} {editing?'Lưu thay đổi':'Xác nhận & lưu vào sổ'}</button>
 {!editing&&<button className="manual-link" type="button" onClick={()=>goBackToInput(false)}><ChevronLeft size={16}/> Quay lại nội dung nhập</button>}
 {editing&&!confirmDelete&&<button type="button" className="delete-link" onClick={()=>setConfirmDelete(true)}><Trash2 size={16}/> Xóa giao dịch</button>}
 {confirmDelete&&<div className="delete-confirm"><p>Xóa khoản {money(draft.amount||0)} này? Báo cáo sẽ được cập nhật.</p><button type="button" className="danger" disabled={busy} onClick={remove}>Xác nhận xóa</button><button type="button" className="text-link" onClick={()=>setConfirmDelete(false)}>Giữ lại</button></div>}
 </form>}
 {busy&&step==='input'&&<div className="loading-line"><Spinner/> Đang xử lý thông tin…</div>}
 {error&&<Message type="error">{error}</Message>}
 </Sheet>;
}
