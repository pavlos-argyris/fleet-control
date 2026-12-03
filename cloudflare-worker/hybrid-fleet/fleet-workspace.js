const root='/fleet-cloud';
const page=`<!doctype html>
<html lang="el"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Μηχανάκια · Fleet Control</title>
<link rel="stylesheet" href="/fleet-cloud/fleet.css"><script defer src="/fleet-cloud/fleet.js"></script>
</head><body>
<header><div><span class="brand">Fleet Control</span><button type="button" class="secondary" id="logout" hidden>Αποσύνδεση</button></div></header>
<main>
  <h1>Μηχανάκια</h1>
  <p id="status" role="status" aria-live="polite"></p>
  <form id="login" hidden><label for="pin">PIN πρόσβασης</label>
    <input id="pin" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" type="password" autocomplete="current-password" required>
    <button>Σύνδεση</button><a href="/fleet-cloud/setup">Ρυθμίσεις πρόσβασης</a>
  </form>
  <div class="workspace" id="workspace" hidden>
    <section aria-label="Λίστα μηχανών"><button id="add-machine" class="more" hidden>Νέο μηχανάκι</button><div class="cards" id="machines"></div><button id="more-machines" class="secondary" hidden>Περισσότερα μηχανάκια</button></section>
    <section class="detail" id="detail" hidden aria-labelledby="selected">
      <h2 id="selected"></h2><p id="notes"></p><p id="next-service"></p>
      <button id="edit-machine" class="secondary" hidden>Αλλαγή στοιχείων</button>
      <div class="tabs" role="group" aria-label="Ιστορικό"><button id="service">Σέρβις</button><button id="mileage">Χιλιόμετρα</button></div>
      <button id="add-history" class="more" hidden>Νέα καταχώριση</button>
      <div id="history"></div><button id="more-history" class="secondary" hidden>Περισσότερες καταχωρίσεις</button>
    </section>
  </div>
  <dialog id="editor" aria-labelledby="edit-title"><form id="edit-form">
    <h2 id="edit-title"></h2><div id="edit-fields"></div><p id="edit-error" role="status"></p>
    <div class="tabs"><button id="save">Αποθήκευση</button><button id="cancel" class="secondary" type="button">Κλείσιμο</button></div>
  </form></dialog>
  <dialog id="invoice-editor" aria-labelledby="scan-title"><form id="invoice-form">
    <h2 id="scan-title">Τιμολόγιο από QR</h2>
    <label for="invoice-code">Σύνδεσμος QR</label><input id="invoice-code" type="url" required maxlength="4096" autocomplete="off">
    <button id="camera" type="button" class="secondary" hidden>Σάρωση με κάμερα</button>
    <video id="invoice-camera" autoplay muted playsinline hidden></video>
    <p id="scan-status" role="status"></p>
    <div class="tabs"><button id="send-scan">Καταχώριση στην ουρά</button><button id="close-scan" class="secondary" type="button">Κλείσιμο</button></div>
  </form></dialog>
</main></body></html>`;

const css=`:root{color-scheme:light;--ink:#172033;--muted:#69758b;--line:#dce3ec;--canvas:#f2f6f8;--surface:#fff;--dark:#111827;--teal:#07917f;--teal-soft:#e5faf6;--shadow:0 7px 22px rgba(23,32,51,.07);font:16px Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;color:var(--ink);background:var(--canvas)}
header{background:var(--dark);color:white}header>div,main{max-width:1180px;margin:auto;padding:16px clamp(16px,4vw,36px)}
header>div{display:flex;align-items:center;justify-content:space-between;min-height:56px}.brand{font-weight:750}
h1{font-size:clamp(26px,4vw,36px);margin:18px 0 12px}h2,h3{margin:0 0 8px}p{overflow-wrap:anywhere;white-space:pre-line}
button,input{font:inherit}button{padding:10px 14px;cursor:pointer;border:1px solid transparent;border-radius:10px;color:white;background:var(--teal);font-weight:650}
button:disabled{opacity:.55;cursor:default}button:focus-visible,a:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #5576f6;outline-offset:3px}
.secondary{background:var(--surface);color:var(--ink);border-color:var(--line)}
a{color:#057665;font-weight:600;overflow-wrap:anywhere}.workspace{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.35fr);align-items:start;gap:16px}
.cards,#history{display:grid;gap:10px}.machine,.detail,.entry,#login{background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:16px}
.machine{display:grid;gap:4px;width:100%;text-align:left;color:var(--ink)}.machine[aria-pressed=true],.tabs>button[aria-pressed=true]{border-color:var(--teal);background:var(--teal-soft)}
.machine small,.entry p,#status{color:var(--muted)}.tabs{display:flex;gap:8px;margin:12px 0}
.tabs>button{padding:8px 12px;background:var(--surface);color:var(--ink);border-color:var(--line)}.entry{box-shadow:none}.entry button{margin:8px 0 0}
.files{display:grid;gap:10px;margin-top:12px}.files p{margin:0}.more{margin-top:8px}#more-machines,#more-history{margin-top:12px}
#login{display:grid;gap:12px;max-width:330px}#login input{padding:10px;border:1px solid var(--line);border-radius:8px;width:100%}
#add-history,#add-machine{margin:0 0 12px}.entry-actions{display:flex;flex-wrap:wrap;gap:8px}
#editor,#invoice-editor{max-width:min(94vw,530px);width:100%;padding:20px;border:1px solid var(--line);border-radius:16px;color:var(--ink);box-shadow:var(--shadow)}
dialog::backdrop{background:rgba(17,24,39,.45)}#edit-fields,#invoice-form{display:grid;gap:12px}
#edit-fields label{display:grid;gap:5px;font-weight:600}#edit-fields input:not([type=checkbox]),#edit-fields textarea,#invoice-code{font:inherit;width:100%;border:1px solid var(--line);border-radius:8px;padding:8px}
#invoice-camera{border-radius:10px;width:100%;max-height:40vh}
@media(max-width:700px){.workspace{grid-template-columns:1fr}.cards{grid-template-columns:repeat(auto-fit,minmax(136px,1fr))}}
`;

function workspace() {
  const api='/api/fleet-web/v1';
  const byId=id=>document.getElementById(id);
  const status=message=>{byId('status').textContent=message;};
  const number=new Intl.NumberFormat('el-GR');
  const km=value=>Number.isSafeInteger(value)&&value>=0?number.format(value)+' χλμ.':'';
  const node=(name,text,kind)=>{
    const element=document.createElement(name);
    if (kind) element.className=kind;
    if (text) element.textContent=text;
    return element;
  };
  const messages={invalid_pin:'Το PIN δεν είναι σωστό.',trusted_device_required:'Η συσκευή χρειάζεται έγκριση.',
    pin_temporarily_blocked:'Οι προσπάθειες σύνδεσης ξεπέρασαν το όριο. Δοκίμασε αργότερα.',
    fleet_data_unverified:'Η επαλήθευση των νέων καταχωρίσεων εκκρεμεί. Δοκίμασε αργότερα.',
    session_required:'Η συνεδρία έληξε. Συνδέσου ξανά.',
    fleet_record_changed:'Η εγγραφή άλλαξε. Κλείσε τη φόρμα και άνοιξέ την ξανά για τα νεότερα στοιχεία.',
    fleet_history_edit_limit:'Το ιστορικό έχει φτάσει το όριο των 500 εγγραφών.',
    invalid_fleet_edit:'Έλεγξε τα στοιχεία που συμπλήρωσες.',
    invalid_targeted_scan:'Ο σύνδεσμος QR δεν υποστηρίζεται.',
    invoice_attached_elsewhere:'Το ίδιο τιμολόγιο συνδέεται ήδη με άλλο σέρβις.'};
  let csrf='',view=0,machine='',kind='service',historyAfter=null,machineAfter=null;
  let canEdit=false,selected=null,edit=null;
  let scan=null,camera=null;
  const forms={
    machine:[['name','Πινακίδα','text',true],['brand','Μάρκα','text'],['model','Μοντέλο','text'],
      ['intervalKm','Διάστημα σέρβις σε χλμ.','number',true],['notes','Σημειώσεις','textarea']],
    mileage:[['date','Ημερομηνία','date',true],['km','Χιλιόμετρα','number',true],['notes','Σημειώσεις','textarea']],
    service:[['date','Ημερομηνία','date',true],['km','Χιλιόμετρα','number',true],
      ['workshop','Συνεργείο','text'],['tasks','Εργασίες, μία ανά γραμμή','textarea'],
      ['notes','Σημειώσεις','textarea'],['cost','Κόστος','text'],['oilChanged','Αλλαγή λαδιών','checkbox'],
      ['majorService','Μεγάλο σέρβις','checkbox']]
  };
  const query=(route,values)=>route+'?'+new URLSearchParams(Object.entries(values).filter(([,v])=>v!==null));
  async function get(route,body) {
    const response=await fetch(api+route,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      ...(body?{headers:{'Content-Type':'application/json','X-Fleet-CSRF':csrf},body:JSON.stringify(body)}:{})});
    const result=await response.json();
    if (!response.ok) {
      if (result.error==='session_required') signedOut();
      throw new Error(messages[result.error]||'Η ενέργεια δεν ολοκληρώθηκε. Δοκίμασε ξανά.');
    }
    return result;
  }
  const showError=error=>status(error.message||'Η ενέργεια δεν ολοκληρώθηκε.');
  function signedOut() {
    view++;
    csrf='';machine='';machineAfter=historyAfter=null;canEdit=false;selected=edit=null;
    if (byId('editor').open) byId('editor').close();
    if (byId('invoice-editor').open) byId('invoice-editor').close();
    byId('logout').hidden=byId('workspace').hidden=byId('detail').hidden=true;
    byId('machines').replaceChildren();byId('history').replaceChildren();
    byId('login').hidden=false;
  }
  function addMachine(row) {
    const button=node('button','', 'machine');
    button.type='button';button.value=row.id;button.setAttribute('aria-pressed','false');
    button.append(node('strong',row.data.name||row.id));
    const description=[row.data.brand,row.data.model].filter(Boolean).join(' ');
    if (description) button.append(node('small',description));
    const distance=km(row.data.currentKm);
    if (distance) button.append(node('small',distance));
    button.onclick=()=>selectMachine(row).catch(showError);
    byId('machines').append(button);
  }
  async function loadMachines() {
    const result=await get(query('/machines',{after:machineAfter}));
    for (const row of result.rows) addMachine(row);
    machineAfter=result.after;
    byId('more-machines').hidden=!machineAfter;
    if (!byId('machines').children.length) status('Δεν υπάρχουν διαθέσιμα μηχανάκια.');
  }
  function today() { return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Athens'}).format(new Date()); }
  function openEditor(type,row,machineId) {
    if (!canEdit) return;
    const recordId=row?.id||crypto.randomUUID();
    edit={kind:type,machineId:type==='machine'?recordId:machineId,recordId,revision:row?.revision||0,sent:null};
    const values=row?.data||{date:today(),km:selected?.data.currentKm,intervalKm:1000};
    const title={machine:'μηχανής',service:'σέρβις',mileage:'χιλιομέτρων'};
    byId('edit-title').textContent=(row?'Αλλαγή ':'Καταχώριση ')+title[type];
    byId('edit-error').textContent='';
    const fields=byId('edit-fields');fields.replaceChildren();
    for (const [name,text,type,required] of forms[edit.kind]) {
      const label=node('label',text),input=node(type==='textarea'?'textarea':'input');
      input.name=name;if (type!=='textarea') input.type=type;
      input.required=Boolean(required);
      if (type==='number') {input.min=name==='intervalKm'?'1':'0';input.step='1';}
      if (type==='checkbox') input.checked=values[name]===true;
      else if (values[name]!==undefined&&values[name]!==null) input.value=Array.isArray(values[name])?values[name].join('\n'):values[name];
      label.append(input);fields.append(label);
    }
    byId('editor').showModal();
  }
  async function saveEdit(event) {
    event.preventDefault();
    if (!edit||!canEdit) return;
    const target=edit,data={},fields=event.currentTarget.elements;
    for (const [name,,type] of forms[target.kind]) {
      const input=fields[name];
      data[name]=type==='number'?Number(input.value):type==='checkbox'?input.checked:
        name==='tasks'?input.value.split('\n').map(line=>line.trim()).filter(Boolean):input.value.trim();
    }
    const {sent,...identity}=target, key=JSON.stringify(data);
    if (!sent||sent.key!==key) target.sent={key,operationId:crypto.randomUUID()};
    const button=byId('save');button.disabled=true;byId('edit-error').textContent='';
    try {
      await get('/changes',{...identity,operationId:target.sent.operationId,data});
      byId('editor').close();
      const row=await get(query('/machine',{machineId:target.machineId}));
      machineAfter=null;byId('machines').replaceChildren();
      await loadMachines();await selectMachine(row);
      status('Η καταχώριση αποθηκεύτηκε.');
    } catch (error) {
      if (byId('editor').open) byId('edit-error').textContent=error.message;
      else showError(error);
    } finally {button.disabled=false;}
  }
  async function selectMachine(row) {
    machine=row.id;const stamp=++view;
    byId('detail').hidden=false;
    byId('selected').textContent=row.data.name||row.id;
    byId('notes').textContent='';
    byId('history').replaceChildren();
    for (const button of byId('machines').querySelectorAll('button')) button.setAttribute('aria-pressed',String(button.value===machine));
    const details=get(query('/machine',{machineId:machine})).then(value=>{
      if (machine!==row.id) return;
      selected=value;
      byId('notes').textContent=value.data.notes||'';
      const serviceKm=km(value.data.nextServiceKm);
      byId('next-service').textContent=serviceKm?'Επόμενο σέρβις στα '+serviceKm:'';
      byId('edit-machine').hidden=!canEdit;
      byId('add-history').hidden=!canEdit;
    });
    await Promise.all([details,loadHistory(stamp,true)]);
    if (stamp===view&&innerWidth<=700) byId('detail').scrollIntoView({block:'start'});
  }
  async function renderDocuments(machineId,serviceId,section,button) {
    const target={machineId,serviceId};
    const download=(title,source,id,filename)=>{
      const link=node('a',title);
      link.href=api+query('/document',{...target,source,id});link.download=filename||title;
      return link;
    };
    async function addPage(route,after,list,render) {
      const data=await get(query(route,{...target,after}));
      for (const row of data.rows) list.append(...render(row));
      if (data.after) {
        const more=node('button','Περισσότερα αρχεία','secondary more');
        more.onclick=()=>operate(more,async()=>{await addPage(route,data.after,list,render);more.remove();});
        list.append(more);
      }
    }
    section.replaceChildren();
    const invoices=node('div','', 'files'),original=node('div','', 'files');
    const [queue]=await Promise.all([
      get(query('/invoice-queue',target)),
      addPage('/invoices',null,invoices,row=>{
        const invoice=row.data;
        const label=[invoice.invoiceNumber,invoice.invoiceDate,invoice.supplier].filter(Boolean).join(' · ');
        const line=node('p',invoice.totalAmount?label+' · '+invoice.totalAmount+' €':label);
        const link=download(invoice.name||'Λήψη τιμολογίου','invoice',row.id,invoice.name||'Τιμολόγιο.pdf');
        return [line,link,...(invoice.sourceSha256?[download('Αρχική φωτογραφία','photo',row.id)]:[])];
      }),
      addPage('/documents',null,original,row=>[download(row.id.split('/').at(-1)||'Αρχικό αρχείο','original',row.id)])
    ]);
    section.append(invoices,original);
    for (const {status,count} of queue.counts) {
      const state={queued:'Σε αναμονή',running:'Υπό επεξεργασία',review:'Χρειάζεται έλεγχο'}[status];
      if (state) section.append(node('p',state+' · '+count));
    }
    if (!invoices.children.length&&!original.children.length) section.append(node('p','Δεν υπάρχουν συνημμένα.'));
    button.setAttribute('aria-expanded','true');
  }
  function appendHistory(row,machineId) {
    const data=row.data,entry=node('article','', 'entry'),service=kind==='service';
    entry.append(node('h3',[data.date,km(data.km)].filter(Boolean).join(' · ')||(service?'Σέρβις':'Καταχώριση χιλιομέτρων')));
    const value=[data.workshop,data.notes,...(Array.isArray(data.tasks)?data.tasks:[]),data.cost?data.cost+' €':''].filter(Boolean).join('\n');
    if (value) entry.append(node('p',value));
    if (canEdit) {
      const editButton=node('button','Διόρθωση','secondary');
      editButton.type='button';editButton.onclick=()=>openEditor(service?'service':'mileage',row,machineId);
      entry.append(editButton);
    }
    if (service) {
      const button=node('button','Τιμολόγια και αρχεία','secondary'),files=node('div');
      button.setAttribute('aria-expanded','false');
      button.onclick=()=>operate(button,async()=>{
        if (button.getAttribute('aria-expanded')==='true') {
          files.hidden=true;button.setAttribute('aria-expanded','false');
        } else {
          files.hidden=false;await renderDocuments(machineId,row.id,files,button);
        }
      });
      entry.append(button,files);
      if (canEdit) {
        const scanButton=node('button','Προσθήκη QR','secondary');
        scanButton.type='button';scanButton.onclick=()=>openScan(machineId,row.id);
        entry.append(scanButton);
      }
    }
    byId('history').append(entry);
  }
  async function loadHistory(stamp,reset) {
    if (reset) {
      byId('history').replaceChildren();historyAfter=null;
      byId('more-history').hidden=true;
    }
    for (const name of ['service','mileage']) byId(name).setAttribute('aria-pressed',String(kind===name));
    const machineId=machine,result=await get(query('/history',{machineId,kind,after:historyAfter}));
    if (stamp!==view) return;
    for (const row of result.rows) appendHistory(row,machineId);
    historyAfter=result.after;
    byId('more-history').hidden=!historyAfter;
    if (!byId('history').children.length) byId('history').append(node('p','Δεν υπάρχουν καταχωρίσεις.'));
  }
  async function operate(button,action) {
    button.disabled=true;status('');
    try { await action(); } catch (error) { showError(error); }
    finally { button.disabled=false; }
  }
  async function signedIn(session) {
    csrf=session.csrf;byId('login').hidden=true;
    byId('workspace').hidden=byId('logout').hidden=false;
    canEdit=(await get('/status')).canEdit===true;
    byId('add-machine').hidden=!canEdit;
    await loadMachines();
  }
  function openScan(machineId,serviceId) {
    scan={machineId,serviceId,key:'',operationId:''};
    byId('invoice-code').value='';
    byId('scan-status').textContent='';
    byId('camera').hidden=typeof BarcodeDetector!=='function'||!navigator.mediaDevices?.getUserMedia;
    byId('invoice-editor').showModal();
  }
  function stopCamera() {
    camera?.getTracks().forEach(track=>track.stop());
    camera=null;
    const video=byId('invoice-camera');video.srcObject=null;video.hidden=true;
  }
  async function startCamera() {
    if (!scan||camera) return;
    const current=scan,detector=new BarcodeDetector({formats:['qr_code']});
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if (scan!==current) {stream.getTracks().forEach(track=>track.stop());return;}
    camera=stream;
    const video=byId('invoice-camera');video.srcObject=stream;video.hidden=false;
    const read=async()=>{
      if (camera!==stream) return;
      try {
        const result=video.readyState>=2?(await detector.detect(video))[0]:null;
        if (result?.rawValue&&camera===stream) {
          byId('invoice-code').value=result.rawValue;
          stopCamera();return;
        }
      } catch {
        byId('scan-status').textContent='Μπορείς να επικολλήσεις τον σύνδεσμο του QR.';
        stopCamera();return;
      }
      if (camera===stream) setTimeout(read,250);
    };
    await video.play();
    await read();
  }
  byId('invoice-form').onsubmit=async event=>{
    event.preventDefault();
    if (!scan||!canEdit) return;
    const qrValue=byId('invoice-code').value.trim(),button=byId('send-scan');
    if (scan.key!==qrValue) {scan.key=qrValue;scan.operationId=crypto.randomUUID();}
    const {machineId,serviceId,operationId}=scan;
    button.disabled=true;
    try {
      const {jobs:[job]}=await get('/scan',{machineId,serviceId,operationId,qrValue});
      byId('invoice-editor').close();
      status(job.status==='already_confirmed'||job.status==='completed'?'Το τιμολόγιο υπάρχει στο σέρβις.':
        job.status==='review'?'Το τιμολόγιο καταγράφηκε για έλεγχο.':'Το τιμολόγιο μπήκε στην ουρά.');
    } catch (error) {byId('scan-status').textContent=error.message;}
    finally {button.disabled=false;}
  };
  byId('camera').onclick=()=>startCamera().catch(()=>{
    stopCamera();byId('scan-status').textContent='Μπορείς να επικολλήσεις τον σύνδεσμο του QR.';
  });
  byId('invoice-editor').onclose=()=>{scan=null;stopCamera();};
  byId('close-scan').onclick=()=>byId('invoice-editor').close();
  byId('add-machine').onclick=()=>openEditor('machine',null,'');
  byId('edit-machine').onclick=()=>{if(selected)openEditor('machine',selected,machine);};
  byId('add-history').onclick=()=>openEditor(kind,null,machine);
  byId('edit-form').onsubmit=saveEdit;
  byId('cancel').onclick=()=>byId('editor').close();
  byId('login').onsubmit=event=>{
    event.preventDefault();
    const form=event.currentTarget,pin=new FormData(form).get('pin');
    form.reset();operate(form.querySelector('button'),async()=>signedIn(await get('/login',{pin})));
  };
  byId('logout').onclick=()=>operate(byId('logout'),async()=>{await get('/logout',{});signedOut();});
  byId('more-machines').onclick=()=>operate(byId('more-machines'),loadMachines);
  byId('more-history').onclick=()=>operate(byId('more-history'),()=>loadHistory(view,false));
  for (const name of ['service','mileage']) byId(name).onclick=()=>operate(byId(name),async()=>{kind=name;await loadHistory(++view,true);});
  get('/session').then(signedIn).catch(error=>{if (!csrf) signedOut();else showError(error);});
}

export function routeFleetWorkspace(request,env) {
  const path=new URL(request.url).pathname;
  if (env.FLEET_WEB_READ_ENABLED!=='1'||!['/','/fleet-cloud',root+'/fleet.js',root+'/fleet.css'].includes(path)) return null;
  if (request.method!=='GET') return new Response(null,{status:405});
  const file=path.endsWith('.js')?['application/javascript','('+workspace.toString()+')();']:
    path.endsWith('.css')?['text/css',css]:['text/html',page];
  return new Response(file[1],{headers:{'Content-Type':file[0]+'; charset=utf-8','Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Permissions-Policy':'camera=(self), microphone=()'}});
}
