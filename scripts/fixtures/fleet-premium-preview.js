(function () {
  const shell = document.getElementById('cloudFleetShell');
  const badge = document.createElement('p');
  badge.className = 'pt-preview-login';
  badge.textContent = 'Συνθετικά δεδομένα · PIN δοκιμής 6289';
  document.getElementById('unlockForm').prepend(badge);
  const section = document.createElement('section');
  section.id = 'pt-preview-service';
  section.hidden = true;
  section.innerHTML = `
    <div class="pt-preview-header">
      <div><p class="pt-preview-eyebrow">ΑΠΟΜΟΝΩΜΕΝΗ ΠΡΟΕΠΙΣΚΟΠΗΣΗ</p><h2 tabindex="-1">Παρακολούθηση service</h2>
        <p>Δοκιμαστική αποστολή, παραλαβή και τιμολόγηση με συνθετικά δεδομένα.</p></div>
      <button type="button" class="pt-secondary" data-preview-action="plans">Προγραμματισμένα service</button>
    </div>
    <div class="pt-preview-grid">
      <form class="pt-preview-panel" id="pt-preview-intake">
        <h3>Αποστολή για service</h3>
        <label>Μηχανάκι<select name="machine" required></select></label>
        <label>Ζητούμενες εργασίες<textarea name="request" rows="3" required maxlength="500" placeholder="Μία εργασία ανά γραμμή"></textarea></label>
        <button class="pt-primary" type="submit">Αποστολή για service</button>
      </form>
      <div class="pt-preview-panel">
        <div class="pt-preview-panel-head"><h3>Καταχώρηση service</h3><span class="pt-preview-chip" data-preview-state>Χωρίς αποστολή</span></div>
        <div data-preview-tasks></div>
        <form id="pt-preview-receipt" hidden>
          <label>Επιβεβαιωμένες εργασίες<textarea name="work" rows="2" maxlength="500" placeholder="Προαιρετικό, μία εργασία ανά γραμμή"></textarea></label>
          <button type="submit" class="pt-primary">Παραλαβή μηχανής</button>
        </form>
        <form id="pt-preview-invoice" hidden>
          <label>Συνθετικό QR τιμολογίου
            <select name="qr"><option value="verified">Έγκυρο τιμολόγιο · 124,00 €</option><option value="unreadable">Μη αναγνώσιμο τιμολόγιο</option></select>
          </label>
          <button type="submit" class="pt-primary">Σάρωση QR</button>
          <p data-preview-queue class="pt-queue-state" role="status" aria-live="polite" hidden></p>
        </form>
        <form id="pt-preview-correction" hidden>
          <label>Χειροκίνητη διόρθωση εργασιών<textarea name="correction" rows="2" maxlength="500" required></textarea></label>
          <button type="submit" class="pt-secondary">Αποθήκευση διόρθωσης</button>
        </form>
        <p class="pt-preview-cost" data-preview-cost hidden></p>
        <p class="pt-preview-error" data-preview-error role="alert"></p>
      </div>
    </div>`;
  shell.querySelector('#app').append(section);
  const query = selector=>section.querySelector(selector);
  const intake = query('#pt-preview-intake');
  const receipt = query('#pt-preview-receipt');
  const invoice = query('#pt-preview-invoice');
  const correction = query('#pt-preview-correction');
  const tasksBlock = query('[data-preview-tasks]');
  const status = query('[data-preview-state]');
  const queueStatus = query('[data-preview-queue]');
  const cost = query('[data-preview-cost]');
  const errorText = query('[data-preview-error]');
  const scope = '/fleet-ui/api/';
  let demo, auth, currentView, watching = 0;
  const confirmed = new Map();

  async function api(route,body) {
    auth ||= await window.FleetCloudAccess.ready;
    const response = await fetch(scope+route,{
      method:body?'POST':'GET',cache:'no-store',
      headers:body?{'Content-Type':'application/json','X-Fleet-CSRF':auth.csrf}:{},
      body:body?JSON.stringify(body):undefined
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.includes('_') ? 'Η ενέργεια δεν ολοκληρώθηκε στο δοκιμαστικό Fleet.' : data.error || 'Η ενέργεια απέτυχε.');
    return data;
  }
  const rows = value=>Array.from(new Map(value.split(/[\r\n]+/).map(line=>line.trim()).filter(Boolean)
    .map(line=>[line.toLocaleLowerCase('el'),line])).values());
  const editableTasks = entry=>Array.isArray(entry.tasks)?entry.tasks:[];
  const historyRoute = id=>'sync/bike?id='+encodeURIComponent(id)+'&view=history';
  const lifecycleCommand = (bikeId,entryId,revision,action,data)=>api('admin/service-lifecycle',{
    operationId:crypto.randomUUID(),bikeId,entryId,revision,action,data
  });
  function addTasks(label,tasks) {
    const heading = document.createElement('h4');
    heading.textContent = label;
    tasksBlock.append(heading);
    if (!tasks.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Καμία καταχώρηση';
      tasksBlock.append(empty);
      return;
    }
    const list = document.createElement('ul');
    for (const task of tasks) {
      const item = document.createElement('li');
      item.textContent = task;
      list.append(item);
    }
    tasksBlock.append(list);
  }
  function render() {
    tasksBlock.replaceChildren();
    if (demo) {
      addTasks('Ζητήθηκαν',demo.requested);
      addTasks('Επιβεβαιωμένες εργασίες',demo.work);
    }
    status.textContent = !demo?'Χωρίς αποστολή':demo.entryId?'Παραλήφθηκε':'Στο συνεργείο';
    intake.querySelector('button[type="submit"]').disabled = Boolean(demo && !demo.entryId);
    receipt.hidden = !demo || Boolean(demo.entryId);
    invoice.hidden = !demo?.entryId;
    correction.hidden = !demo?.entryId;
    correction.elements.correction.value = demo?.work.join('\n') || '';
    const amounts = demo ? [...confirmed.values()].filter(item=>item.entryId===demo.entryId).map(item=>item.amount) : [];
    cost.hidden = amounts.length === 0;
    cost.textContent = amounts.length ? 'Επιβεβαιωμένο κόστος · '+new Intl.NumberFormat('el-GR',{style:'currency',currency:'EUR'}).format(amounts.reduce((a,b)=>a+b,0)) : '';
  }
  function announce(message,tone='neutral') {
    queueStatus.hidden = false;
    queueStatus.dataset.queueTone = tone;
    queueStatus.textContent = message;
  }
  async function fillMachines() {
    const {bikes} = await api('sync?view=cards');
    intake.elements.machine.replaceChildren(...bikes.map(bike=>new Option(bike.name,bike.id)));
  }
  window.addEventListener('fleet:section',event=>{
    if (event.detail === 'service' && !document.getElementById('sbServiceHub')) {
      event.preventDefault();
      currentView ||= Array.from(shell.querySelectorAll('#app > .view')).find(view=>!view.classList.contains('is-hidden'));
      if (currentView) currentView.hidden = true;
      section.hidden = false;
      section.querySelector('h2').focus({preventScroll:true});
      window.scrollTo({top:0});
      fillMachines().catch(error=>errorText.textContent=error.message);
    } else if (event.detail !== 'menu') {
      section.hidden = true;
      if (currentView) currentView.hidden = false;
      currentView = null;
    }
  });
  query('[data-preview-action="plans"]').addEventListener('click',()=>{
    shell.querySelector('[data-section="fleet"]').click();
    shell.querySelector('[data-open-operations="plans"]').click();
  });
  const note = document.createElement('span');
  note.className = 'pt-preview-badge';
  note.textContent = 'Συνθετικά δεδομένα';
  shell.querySelector('.topbar').append(note);

  function onSubmit(form,perform) {
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      errorText.textContent = '';
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try { await perform(); }
      catch (error) { errorText.textContent = error.message; }
      finally { button.disabled = form === intake && Boolean(demo && !demo.entryId); }
    });
  }
  onSubmit(intake,async ()=>{
    const requested = rows(intake.elements.request.value);
    if (!requested.length) throw new Error('Πρόσθεσε μια ζητούμενη εργασία.');
    const machineId = intake.elements.machine.value;
    const {bike,canWriteServiceLifecycle} = await api(historyRoute(machineId));
    const pendingEntryId = crypto.randomUUID();
    if (canWriteServiceLifecycle === true) {
      await lifecycleCommand(machineId,pendingEntryId,0,'send',{
        date:new Date().toISOString().slice(0,10),km:bike.currentKm,requestedWork:requested
      });
    }
    demo = {machineId,requested,work:[],pendingEntryId};
    intake.elements.request.value = "";
    watching++;
    queueStatus.hidden = true;
    receipt.reset();
    render();
  });
  onSubmit(receipt,async ()=>{
    const {bike,canWriteServiceLifecycle} = await api(historyRoute(demo.machineId));
    const work = rows(receipt.elements.work.value);
    const entry = {id:demo.pendingEntryId,type:'service',km:bike.currentKm,date:new Date().toISOString().slice(0,10),
      tasks:work,notes:work.join('\n'),oilChanged:false};
    const current = bike.history.find(item=>item.id===entry.id);
    if (canWriteServiceLifecycle === true) {
      const received = current.receivedOn ? current : (await lifecycleCommand(demo.machineId,entry.id,current.cloudRevision,'receive',{date:entry.date})).entry;
      if (work.length) await lifecycleCommand(demo.machineId,entry.id,received.cloudRevision,'edit',{tasks:work});
    } else if (!current) {
      await api('sync/bike',{bike:{...bike,history:[...bike.history,entry]}});
    }
    demo.entryId = entry.id;
    demo.work = work;
    render();
  });
  onSubmit(correction,async ()=>{
    const {bike} = await api(historyRoute(demo.machineId));
    const entry = bike.history.find(item=>item.id===demo.entryId);
    const work = rows(correction.elements.correction.value);
    if (!work.length) throw new Error('Πρόσθεσε τουλάχιστον μία εργασία.');
    const {bike:saved} = await api('admin/fleet/'+demo.machineId+'/history/'+demo.entryId+'/edit',{
      date:entry.date,km:entry.km,tasks:work,workshop:entry.workshop || '',cost:entry.cost || '',
      oilChanged:entry.oilChanged===true,majorService:entry.majorService===true,
      cloudRevision:entry.cloudRevision,cloudMachineRevision:bike.cloudRevision
    });
    demo.work = editableTasks(saved.history.find(item=>item.id===demo.entryId));
    render();
  });
  onSubmit(invoice,async ()=>{
    const {machineId,entryId} = demo;
    const ownWatch = ++watching;
    const value = 'https://invoice.fixture.invalid/'+invoice.elements.qr.value+'/'+entryId;
    let job;
    try {
      job = await api('service-documents/import-targeted-qr',{bikeId:machineId,entryId,value});
    } catch (error) {
      announce(error.message,'error');
      return;
    }
    if (ownWatch!==watching) return;
    const alreadyConfirmed = job.status === 'completed';
    if (job.queued) announce('Στην ουρά · καταχωρήθηκε στη δοκιμαστική D1');
    for (let i=0;job.status!=='completed' && job.status!=='error' && i<32;i++) {
      await new Promise(resolve=>setTimeout(resolve,400));
      if (ownWatch!==watching) return;
      job = await api('service-documents/jobs/'+encodeURIComponent(job.jobId));
      if (job.queueStatus === 'running') announce('Επεξεργασία · ανάγνωση συνθετικού PDF');
    }
    if (job.status === 'completed' && job.attachment) {
      const amount = Number(String(job.attachment.ocr?.totalAmount ?? '').replace(',','.'));
      if (Number.isFinite(amount)) confirmed.set(job.attachment.id,{amount,entryId});
      announce(alreadyConfirmed?'Ήδη καταχωρημένο · μία εγγραφή και ένα κόστος':'Ολοκληρώθηκε · αποθηκεύτηκε το συνθετικό PDF');
      const {bike} = await api(historyRoute(machineId));
      if (ownWatch!==watching) return;
      demo.work = editableTasks(bike.history.find(item=>item.id===entryId));
      render();
    } else if (job.status === 'error') announce(job.error || 'Το παραστατικό χρειάζεται έλεγχο.','error');
    else announce('Η εργασία παραμένει σε εκκρεμότητα. Δοκίμασε ξανά.');
  });
  window.FleetCloudAccess.ready.then(()=>{
    if (new URLSearchParams(location.search).get('view') === 'service') shell.querySelector('[data-section="service"]').click();
  });
})();
