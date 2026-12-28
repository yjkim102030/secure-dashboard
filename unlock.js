'use strict';
(()=>{
 const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const statusNode=document.getElementById('status'),button=document.getElementById('unlock'),input=document.getElementById('password'),remember=document.getElementById('remember');
 const dbName='sixth-dashboard-login:'+new URL('.',location.href).pathname;
 let busy=false;
 async function storage(action,value){
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(dbName,1);r.onupgradeneeded=()=>r.result.createObjectStore('login');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  try{return await new Promise((resolve,reject)=>{
   const tx=db.transaction('login',action==='get'?'readonly':'readwrite'),store=tx.objectStore('login');
   const req=action==='get'?store.get('password-key'):action==='put'?store.put(value,'password-key'):store.delete('password-key');
   let result;req.onsuccess=()=>{result=req.result};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('로그인 저장 실패'));
  });}finally{db.close();}
 }
 async function forget(){await storage('delete');await window.DashboardRemember?.clear();}
 window.dashboardLogout=async()=>{
  try{await forget();location.reload();}
  catch{alert('자동 로그인 정보를 삭제하지 못했습니다. 브라우저의 이 사이트 데이터 삭제 후 다시 접속해 주세요.');}
 };
 function addLogout(){
  if(document.getElementById('forgetDashboardLogin'))return;
  const b=document.createElement('button');b.id='forgetDashboardLogin';b.textContent='자동 로그인 해제 · 로그아웃';b.type='button';
  b.style.cssText='position:fixed;right:14px;bottom:12px;z-index:2147483647;width:auto;margin:0;padding:8px 12px;background:#fffaf5;color:#79523e;border:1px solid #d8c8b9;border-radius:6px;font:12px system-ui;cursor:pointer';
  b.onclick=()=>window.dashboardLogout();document.body.append(b);
  for(const frame of document.querySelectorAll('iframe')){
   const bind=()=>{try{frame.contentDocument?.addEventListener('click',e=>{const target=e.target.closest?.('button');if(target?.textContent.trim()==='잠금'){e.preventDefault();e.stopImmediatePropagation();window.dashboardLogout();}},true);}catch{}};
   frame.addEventListener('load',bind);bind();
  }
 }
 async function unlock(savedKey){
  if(busy)return;
  if(!savedKey&&!input.value){statusNode.textContent='접속 비밀번호를 입력하세요.';return;}
  busy=true;button.disabled=true;statusNode.textContent=savedKey?'저장된 로그인으로 자료를 열고 있습니다…':'암호화된 자료를 확인하고 있습니다…';
  let verified=false;
  try{
   const mr=await fetch('manifest.json',{cache:'no-store'});if(!mr.ok)throw Error('자료를 불러올 수 없습니다.');const m=await mr.json();
   if(m.version!==1||m.algorithm!=='AES-256-GCM'||m.kdf!=='PBKDF2-SHA256'||m.payload!=='dashboard.enc'||m.iterations!==600000)throw Error('지원하지 않는 자료 형식입니다.');
   const passwordKey=savedKey||await crypto.subtle.importKey('raw',new TextEncoder().encode(input.value),'PBKDF2',false,['deriveKey']);input.value='';
   // Persist a non-extractable key, never a plaintext password. Re-derive for
   // each snapshot's salt so normal data publications retain automatic login.
   const key=await crypto.subtle.deriveKey({name:'PBKDF2',salt:decode(m.salt),iterations:m.iterations,hash:'SHA-256'},passwordKey,{name:'AES-GCM',length:256},false,['decrypt']);
   const names=m.parts||[m.payload];
   if(!Array.isArray(names)||!names.length||names.some(name=>!/^dashboard(?:[.]part[0-9]+)?[.]enc$/.test(name)))throw Error('지원하지 않는 자료 형식입니다.');
   let received=0;
   async function fetchPart(name){
    let failure;
    for(let attempt=0;attempt<3;attempt++){
     try{
      const response=await fetch(name+'?v='+encodeURIComponent(m.nonce),{cache:'no-store'});
      if(!response.ok)throw Error('암호화 자료를 불러올 수 없습니다.');
      const bytes=await response.arrayBuffer();
      statusNode.textContent='암호화 자료 '+(++received)+' / '+names.length+' 불러오는 중…';
      return bytes;
     }catch(error){failure=error;}
    }
    throw failure;
   }
   const chunks=await Promise.all(names.map(fetchPart));
   const encrypted=await new Blob(chunks).arrayBuffer();
   const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(m.nonce),additionalData:new TextEncoder().encode('dashboard-v1')},key,encrypted);
   statusNode.textContent='자료를 펼치고 있습니다…';
   async function readPayload(kind,progress){
    const decoded=new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'));
    if(m.format!=='jsonl-v1')return await new Response(decoded).json();
    const result={};let fragments=[],records=0,lastPaint=performance.now();
    const reader=decoded.pipeThrough(new TextDecoderStream()).getReader();
    const skipPrefix='{"p":["data","'+(kind==='sales'?'transport':'sales')+'"';
    function applyRecord(line){
     if(line.startsWith(skipPrefix))return;
     const record=JSON.parse(line),path=record.p;
     if(!path.length)return;
     if(path.some(p=>['__proto__','constructor','prototype'].includes(p)))throw Error('지원하지 않는 자료 경로입니다.');
     let parent=result;for(const part of path.slice(0,-1))parent=parent[part];
     const name=path[path.length-1];
     if(record.t)parent[name]=record.t==='o'?{}:[];
     else if('i' in record){
      if(parent[name].length!==record.i)throw Error('자료 순서를 확인할 수 없습니다.');
      for(const row of record.v)parent[name].push(row);
     }else parent[name]=record.v;
    }
    async function paint(){
     if(performance.now()-lastPaint>80){
      progress.textContent=(kind==='sales'?'발매':'운송')+' 자료를 펼치고 있습니다… '+records.toLocaleString()+'개 묶음 처리';
      await new Promise(resolve=>setTimeout(resolve,0));lastPaint=performance.now();
     }
    }
    while(true){
     const chunk=await reader.read();if(chunk.done)break;
     const lines=chunk.value.split('\n');
     for(let index=0;index<lines.length-1;index++){
      const line=fragments.length?fragments.concat(lines[index]).join(''):lines[index];fragments=[];
      if(line){applyRecord(line);records++;await paint();}
     }
     if(lines[lines.length-1])fragments.push(lines[lines.length-1]);
     await paint();
    }
    if(fragments.length)applyRecord(fragments.join(''));
    return result;
   }
   let payload=await readPayload('sales',statusNode);
   window.__loadDashboardKind=async kind=>{
    if(!['sales','transport'].includes(kind))throw Error('지원하지 않는 화면입니다.');
    if(window.__DASHBOARD_DATA__?.[kind])return;
    const progress=document.createElement('p');progress.style.cssText='padding:32px;font:15px system-ui;color:#79523e';
    progress.textContent=(kind==='sales'?'발매':'운송')+' 자료를 준비하고 있습니다…';
    document.body.replaceChildren(progress);window.__DASHBOARD_DATA__={};
    await new Promise(resolve=>setTimeout(resolve,0));
    const next=await readPayload(kind,progress);window.__DASHBOARD_DATA__=next.data;
   };
   payload.html=payload.html.replace('window.showDashboard=(kind,view)=>{','window.showDashboard=async(kind,view)=>{await window.__loadDashboardKind(kind);');
   verified=true;
   let saved=true;
   if(!savedKey){try{if(remember?.checked){await storage('put',passwordKey);await window.DashboardRemember?.save(passwordKey);}else await forget();}catch{saved=false;}}
   window.__DASHBOARD_DATA__=payload.data;payload.data=null;document.open();document.write(payload.html);document.close();
   addLogout();new MutationObserver(addLogout).observe(document.body,{childList:true});
   if(!saved)alert('대시보드는 열렸지만 이 브라우저에서 자동 로그인을 저장할 수 없습니다. 다음 접속 때 비밀번호를 입력해 주세요.');
  }catch(error){
   if(savedKey&&!verified&&error.name==='OperationError'){try{await forget();}catch{}statusNode.textContent='저장된 로그인으로 열 수 없습니다. 접속 비밀번호를 다시 입력해 주세요.';}
   else statusNode.textContent=error.name==='OperationError'?'비밀번호가 맞지 않거나 자료가 손상되었습니다.':error.message;
   input.value='';button.disabled=false;input.focus();
  }finally{busy=false;}
 }
 button.addEventListener('click',()=>unlock());input.addEventListener('keydown',e=>{if(e.key==='Enter')unlock();});
 (async()=>{button.disabled=true;try{const key=await storage('get')||await window.DashboardRemember?.get();if(key)await unlock(key);}catch{}finally{if(!busy)button.disabled=false;}})();
})();
