(function () {
  const root = document.documentElement;
  const shell = document.getElementById('cloudFleetShell');
  if (!shell) return;
  const $ = (selector, within = document) => within.querySelector(selector);
  const make = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  };
  const icons = {
    fleet:'M3 6h7v5H3z M14 6h7v5h-7z M3 15h7v5H3z M14 15h7v5h-7z',
    service:'M14 6a4 4 0 0 0-5 5l-5 5a2.1 2.1 0 0 0 3 3l5-5a4 4 0 0 0 5-5l-3 3-3-3z',
    invoices:'M6 3h9l3 3v15H6z M9 11h6m-6 4h6',
    deadlines:'M5 6h14v14H5z M8 3v6m8-6v6M5 10h14m-10 5h5',
    menu:'M4 6h16M4 12h16M4 18h16',
    collapse:'M4 5h16v14H4zM9 5v14m6-9-2 2 2 2',
    plus:'M12 5v14M5 12h14',
    mileage:'M4 18a8 8 0 0 1 16 0M12 16l4-4'
  };
  const icon = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path = document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',icons[name]);
    svg.append(path);
    return svg;
  };
  function button(label, name, className = '') {
    const control = make('button',className);
    control.type = 'button';
    if (name) control.append(icon(name));
    control.append(make('span','',label));
    return control;
  }
  function preference(key, value) {
    try {
      if (value !== undefined) localStorage.setItem('fleet-premium:'+key,value);
      return localStorage.getItem('fleet-premium:'+key);
    } catch { return null; }
  }

  const sectionNames = {fleet:'Στόλος',service:'Service',invoices:'Τιμολόγια',deadlines:'Λήξεις',menu:'Μενού'};
  const sidebar = make('aside','pt-sidebar');
  const brand = make('div','pt-brand');
  brand.append(make('span','pt-brand-mark','FC'),make('strong','','Fleet Control'));
  sidebar.append(brand);
  const nav = make('nav','pt-nav');
  nav.setAttribute('aria-label','Κύρια πλοήγηση Fleet');
  sidebar.append(nav);
  const collapse = button('Σύμπτυξη μενού','collapse','pt-collapse');
  collapse.setAttribute('aria-controls','pt-navigation');
  nav.id = 'pt-navigation';
  function setCollapsed(collapsed) {
    root.dataset.fleetSidebar = collapsed ? 'compact' : 'full';
    collapse.setAttribute('aria-expanded',String(!collapsed));
    collapse.setAttribute('aria-label',collapsed?'Ανάπτυξη μενού':'Σύμπτυξη μενού');
    preference('sidebar',collapsed?'compact':'full');
  }
  collapse.addEventListener('click',()=>setCollapsed(root.dataset.fleetSidebar !== 'compact'));
  setCollapsed(preference('sidebar') === 'compact');
  sidebar.append(collapse);
  shell.prepend(sidebar);

  const selector = make('select','pt-theme-control');
  selector.setAttribute('aria-label','Εμφάνιση');
  for (const [value,label] of [['auto','Αυτόματο'],['light','Φωτεινό'],['dark','Σκούρο']]) selector.append(new Option(label,value));
  const supportedThemes = new Set(['auto','light','dark']);
  const themeQuery = new URLSearchParams(location.search).get('theme');
  const storedTheme = preference('theme');
  selector.value = supportedThemes.has(themeQuery) ? themeQuery : supportedThemes.has(storedTheme) ? storedTheme : 'auto';
  root.dataset.fleetTheme = selector.value;
  selector.addEventListener('change',()=>{
    root.dataset.fleetTheme = selector.value;
    preference('theme',selector.value);
  });
  const topbar = $('.topbar',shell);
  const crumb = make('span','pt-crumb','Στόλος');
  topbar.insertBefore(crumb,$('.topbar-actions',topbar));
  $('.topbar-actions',topbar).prepend(selector);

  const menu = make('dialog','pt-dialog');
  const title = make('h2','','Μενού Fleet');
  title.id = 'pt-menu-title';
  menu.setAttribute('aria-labelledby',title.id);
  const close = button('Κλείσιμο',null,'pt-secondary');
  close.addEventListener('click',()=>menu.close());
  const head = make('div','pt-dialog-head');
  head.append(title,close);
  menu.append(head);
  const deadlines = make('section','pt-deadlines');
  deadlines.hidden = true;
  const deadlineTitle = make('h2','','Λήξεις και συντήρηση');
  deadlineTitle.tabIndex = -1;
  deadlines.append(deadlineTitle);
  const deadlineActions = make('div','pt-deadline-actions');
  const needsAttention = [
    ['Εκπρόθεσμα service','overdue','#overdueCount'],
    ['Service που πλησιάζουν','attention','#attentionCount']
  ];
  for (const [label,filter] of needsAttention) {
    const control = button(label,'service','pt-secondary');
    const count = make('strong','pt-deadline-count');
    control.append(count);
    control.addEventListener('click',()=>{
      markSection('fleet');
      showHome();
      $(`[data-overview-filter="${filter}"]`).click();
    });
    deadlineActions.append(control);
  }
  deadlines.append(deadlineActions);
  const policies = make('section','pt-deadline-info');
  policies.append(make('h3','','Ασφάλειες και ΚΤΕΟ'),make('p','','Δεν υπάρχουν διαθέσιμα στοιχεία λήξης.'));
  deadlines.append(policies);
  $('#app',shell).append(deadlines);
  function showHome() {
    if (!deadlines.hidden) {
      deadlines.hidden = true;
      $('#homeView').hidden = false;
    }
    const back = ['#detailBackButton','#quickCheckBackButton','#serviceOrderBackButton']
      .map(id=>$(id)).find(control=>control && control.closest('.view') && !control.closest('.view').classList.contains('is-hidden'));
    if (back) back.click();
  }
  function tool(target) {
    if (current !== 'fleet') markSection('fleet');
    showHome();
    $(target)?.click();
  }
  for (const [label,target] of [
    ['Έλεγχος ιστορικού χιλιομέτρων','[data-open-followup="mileage"]'],
    ['Οργάνωση και εργαλεία στόλου','.ui-fleet-tools summary'],
    ['Σειρά τελευταίων service','#serviceOrderButton'],
    ['Συγκεντρωτικό PDF στόλου','#exportFleetButton'],
    ['Νέο μηχανάκι','#addBikeButton']
  ]) {
    const action = button(label,null,'pt-secondary pt-menu-action');
    action.addEventListener('click',()=>{
      menu.close();
      if (target.endsWith('summary')) {
        showHome();
        const tools = $(target)?.parentElement;
        if (tools) {
          tools.open = true;
          tools.scrollIntoView({block:'start'});
          $(target).focus({preventScroll:true});
        }
      } else tool(target);
    });
    menu.append(action);
  }
  shell.append(menu);

  let current = 'fleet';
  function markSection(section) {
    current = section;
    crumb.textContent = sectionNames[section];
    for (const control of nav.children) {
      if (control.dataset.section === current) control.setAttribute('aria-current','page');
      else control.removeAttribute('aria-current');
    }
  }
  for (const [name,label] of Object.entries(sectionNames)) {
    const control = button(label,name,'pt-nav-button');
    control.dataset.section = name;
    control.setAttribute('aria-label',label);
    control.title = label;
    control.addEventListener('click',()=>{
      if (!window.dispatchEvent(new CustomEvent('fleet:section',{detail:name,cancelable:true}))) {
        markSection(name);
        return;
      }
      if (name === 'fleet') {
        markSection(name);
        showHome();
        $('#homeView h2')?.focus({preventScroll:true});
        window.scrollTo({top:0});
      } else if (name === 'menu') menu.showModal();
      else if (name === 'invoices') tool('[data-open-followup="pending"]');
      else if (name === 'service') tool('[data-open-operations="plans"]');
      else {
        showHome();
        needsAttention.forEach(([, , source],index)=>{
          $('.pt-deadline-count',deadlineActions.children[index]).textContent = $(source).textContent;
        });
        $('#homeView').hidden = true;
        deadlines.hidden = false;
        markSection(name);
        window.scrollTo({top:0});
        deadlineTitle.focus({preventScroll:true});
      }
    });
    nav.append(control);
  }
  markSection(current);

  const intro = $('.fleet-page-intro',shell);
  const introTitle = $('h2',intro);
  introTitle.textContent = 'Στόλος μηχανών';
  introTitle.tabIndex = -1;
  const actions = make('div','pt-intro-actions');
  for (const [label,name,target] of [
    ['Ενημέρωση χλμ.','mileage','#openQuickCheckButton'],
    ['Νέο μηχανάκι','plus','#addBikeButton']
  ]) {
    const control = button(label,name,name==='plus'?'pt-primary':'pt-secondary');
    const original = $(target);
    control.addEventListener('click',()=>original.click());
    if (original) new MutationObserver(()=>{control.disabled = original.disabled;})
      .observe(original,{attributes:true,attributeFilter:['disabled']});
    actions.append(control);
  }
  intro.append(actions);

  const list = $('#bikeList');
  const wrap = make('div','pt-table-wrap');
  wrap.hidden = true;
  const table = make('table','pt-table');
  const caption = make('caption','pt-sr-only','Λίστα μηχανών');
  const headers = table.createTHead().insertRow();
  for (const label of ['Μηχανάκι','Χιλιόμετρα','Επόμενο service','Κατάσταση']) {
    const th = make('th','',label);
    th.scope = 'col';
    headers.append(th);
  }
  table.prepend(caption);
  const rows = table.createTBody();
  wrap.append(table);
  list.after(wrap);
  const views = make('div','pt-view-switch');
  views.setAttribute('role','group');
  views.setAttribute('aria-label','Προβολή στόλου');
  $('.list-heading-actions').append(views);
  let display = 'cards';
  const savedRows = new Map();
  function updateTable() {
    if (display !== 'table') return;
    const visible = new Set();
    let position = 0;
    for (const card of list.children) {
      if (card.dataset.uiFiltered === 'true' || card.hidden) continue;
      const id = card.dataset.bikeId;
      if (!id) continue;
      visible.add(id);
      let row = savedRows.get(id);
      if (!row) {
        row = document.createElement('tr');
        const action = button('');
        action.addEventListener('click',()=>Array.from(list.children).find(item=>item.dataset.bikeId===id)?.click());
        row.insertCell().append(action);
        for (let i = 0; i < 3; i++) row.insertCell();
        savedRows.set(id,row);
      }
      const metrics = card.querySelectorAll('.bike-mini-metric strong');
      const values = [$('h3',card)?.textContent,metrics[0]?.textContent,metrics[1]?.textContent,$('.status-pill',card)?.textContent];
      $('button span',row).textContent = values[0] || '';
      for (let i = 1; i < values.length; i++) row.cells[i].textContent = values[i] || '—';
      if (rows.children[position] !== row) rows.insertBefore(row,rows.children[position] || null);
      position++;
    }
    for (const [id,row] of savedRows) if (!visible.has(id)) {
      row.remove();
      savedRows.delete(id);
    }
    wrap.hidden = !visible.size;
  }
  function setDisplay(value) {
    display = value;
    list.dataset.fleetDisplay = value;
    for (const control of views.children) control.setAttribute('aria-pressed',String(control.dataset.display === value));
    if (value === 'cards') wrap.hidden = true;
    else updateTable();
    preference('view',value);
  }
  for (const [value,label] of [['cards','Κάρτες'],['table','Πίνακας']]) {
    const control = button(label);
    control.dataset.display = value;
    control.addEventListener('click',()=>setDisplay(value));
    views.append(control);
  }
  setDisplay(preference('view') === 'table' ? 'table' : 'cards');
  new MutationObserver(updateTable).observe(list,{childList:true,subtree:true,attributes:true,attributeFilter:['data-ui-filtered','hidden']});

  const history = $('#detailHistory');
  const expanded = new Set();
  const historyMarkup = new WeakMap();
  let lastHistory = '';
  window.FleetPremiumHistory = (target, markup) => {
    if (lastHistory === markup && target.firstElementChild?.matches('[data-history-entry]')) return;
    lastHistory = markup;
    const template = document.createElement('template');
    template.innerHTML = markup;
    const existing = new Map(Array.from(target.children).map(entry=>[entry.dataset.historyEntry,entry]));
    Array.from(template.content.children).forEach((entry,index)=>{
      const previous = existing.get(entry.dataset.historyEntry);
      existing.delete(entry.dataset.historyEntry);
      const source = entry.outerHTML;
      let current = previous;
      if (!previous || historyMarkup.get(previous) !== source) {
        const focused = previous?.contains(document.activeElement) ? document.activeElement : null;
        const action = focused && Array.from(focused.attributes).find(attr=>attr.name.startsWith('data-'));
        current = entry;
        if (previous) previous.replaceWith(current);
        historyMarkup.set(current,source);
        if (focused) {
          const next = action && Array.from(current.querySelectorAll('button')).find(control=>control.getAttribute(action.name)===action.value);
          if (!next) current.tabIndex = -1;
          (next || current).focus({preventScroll:true});
        }
      }
      if (target.children[index] !== current) target.insertBefore(current,target.children[index] || null);
    });
    for (const entry of existing.values()) entry.remove();
    enhanceHistory();
  };
  function enhanceHistory() {
    for (const entry of history.querySelectorAll('[data-history-entry]')) {
      const tasks = $('.service-task-list',entry);
      if (tasks && !tasks.parentElement.matches('.pt-history-tasks')) {
        const detail = make('details','pt-history-tasks');
        const id = entry.dataset.historyEntry;
        detail.open = expanded.has(id);
        detail.append(make('summary','','Επιβεβαιωμένες εργασίες · '+tasks.children.length));
        tasks.before(detail);
        detail.append(tasks);
        detail.addEventListener('toggle',()=>detail.open?expanded.add(id):expanded.delete(id));
      }
      for (const control of entry.querySelectorAll('[data-delete-history], [data-delete-document]')) {
        if (control.parentElement.matches('.pt-history-manage')) continue;
        const manage = make('details','pt-history-manage');
        manage.append(make('summary','pt-secondary','Διαχείριση'));
        control.before(manage);
        manage.append(control);
      }
    }
  }
  new MutationObserver(enhanceHistory).observe(history,{childList:true,subtree:true});

  const lifecycleCommands = new WeakMap();
  history.addEventListener('submit', async event => {
    const form = event.target.closest('form[data-service-lifecycle]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    const values = new FormData(form);
    const {bikeId,entryId,revision,serviceLifecycle:action} = form.dataset;
    const data = {date:values.get('date')};
    if (action === 'send') data.km = Number(values.get('km'));
    const signature = JSON.stringify(data);
    const previous = lifecycleCommands.get(form);
    const operationId = previous?.signature === signature ? previous.operationId : crypto.randomUUID();
    lifecycleCommands.set(form,{signature,operationId});
    button.disabled = true;
    try {
      await window.FleetPremiumWriteLifecycle({bikeId,entryId,revision:Number(revision),operationId,action,data});
    } catch (error) {
      window.FleetFollowupAdapter.toast(error.message || 'Η αλλαγή service δεν αποθηκεύτηκε.');
    } finally {
      button.disabled = false;
    }
  });

  function confirmedWorkMarkup(rows,escape) {
    const groups = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row?.label !== 'string' || !row.label.trim()) continue;
      const key = row.label.normalize('NFC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('el');
      if (!groups.has(key)) groups.set(key,{label:row.label,ids:new Set(),sources:new Map()});
      const {ids,sources} = groups.get(key);
      if (row.id) ids.add(row.id);
      const provenance = Array.isArray(row.provenance) ? row.provenance : [];
      for (const source of provenance) {
        if (source?.source === 'invoice' && source.invoiceId && source.documentId) {
          const identity = JSON.stringify([source.invoiceId,source.documentId,source.lineIndex]);
          sources.set(identity,source);
        }
      }
      if (row.manual === true || provenance.some(source=>source?.source === 'manual')) sources.set('manual',null);
    }
    if (!groups.size) return '';
    const bullets = Array.from(groups.values(),({label,ids,sources})=>{
      const evidence = Array.from(sources.values(),source=>{
        if (!source) return '<li>Χειροκίνητη καταχώρηση</li>';
        const line = Number.isSafeInteger(source.lineIndex) && source.lineIndex >= 0 ? ' · γραμμή '+(source.lineIndex+1) : '';
        const quantity = source.quantity ? ' · ποσότητα '+escape(String(source.quantity)) : '';
        return '<li data-invoice-id="'+escape(source.invoiceId)+'" data-document-id="'+escape(source.documentId)+
          '">Τιμολόγιο'+line+quantity+'</li>';
      }).join('');
      return '<li data-confirmed-work="'+escape(JSON.stringify([...ids]))+'">'+escape(label)+
        (evidence ? '<details class="pt-work-evidence"><summary>Πηγές</summary><ul>'+evidence+'</ul></details>' : '')+'</li>';
    }).join('');
    return '<p><strong>Επιβεβαιωμένες εργασίες</strong></p><ul class="pt-confirmed-work">'+bullets+'</ul>';
  }

  window.FleetPremiumLifecycle = (entry,escape,{bikeId,canWrite} = {}) => {
    if (!Object.hasOwn(entry,'lifecycle')) return '';
    const phases = {planned:'Προγραμματίστηκε',in_workshop:'Στο συνεργείο',
      received:'Παραλήφθηκε · αναμονή τιμολογίου',completed:'Ολοκληρώθηκε'};
    const phase = Object.hasOwn(phases,entry.lifecycle) ? phases[entry.lifecycle] : '';
    const work = (label,rows) => {
      if (!Array.isArray(rows)) return '';
      const items = rows.filter(row=>typeof row==='string' && row.trim()).map(row=>'<li>'+escape(row)+'</li>').join('');
      return items ? '<p><strong>'+label+'</strong></p><ul>'+items+'</ul>' : '';
    };
    const recordedDate = (label,value) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
      const [year,month,day] = value.slice(0,10).split('-');
      return '<p>'+label+' <time datetime="'+escape(value.slice(0,10))+'">'+day+'/'+month+'/'+year+'</time></p>';
    };
    const send = entry.workshopPhase === 'planned';
    const receive = entry.workshopPhase === 'in_workshop';
    const control = canWrite === true && bikeId && entry.id && Number.isSafeInteger(entry.cloudRevision) && (send || receive)
      ? '<form class="pt-lifecycle-form" data-service-lifecycle="'+(send?'send':'receive')+'" data-bike-id="'+escape(bikeId)+
        '" data-entry-id="'+escape(entry.id)+'" data-revision="'+entry.cloudRevision+'">'+
        '<label>Ημερομηνία '+(send?'αποστολής':'παραλαβής')+' <input name="date" type="date" required></label>'+
        (send ? '<label>Χιλιόμετρα <input name="km" type="number" min="0" max="2000000000" required></label>' : '')+
        '<button type="submit" class="pt-secondary">'+(send?'Καταχώρηση αποστολής':'Καταχώρηση παραλαβής')+'</button></form>' : '';
    const details = recordedDate('Αποστολή στο συνεργείο',entry.sentOn)+recordedDate('Παραλαβή',entry.receivedOn)+
      recordedDate('Καταχώρηση τιμολογίου',entry.invoiceRecordedAt)+work('Ζητήθηκαν',entry.requestedWork)+
      confirmedWorkMarkup(entry.confirmedWork,escape)+control;
    if (!phase && !details) return '';
    return '<div class="pt-lifecycle">'+(phase ? '<p><strong>'+phase+'</strong></p>' : '')+
      (details ? '<details class="pt-history-tasks"><summary>Εργασίες service</summary>'+details+'</details>' : '')+'</div>';
  };

  window.FleetPremiumQueue = Object.freeze({
    history(data,retry,escape) {
      const failed = ['error','cancelled','delayed'].includes(data.qrProcessingStatus);
      const stage = data.qrProcessingError || data.qrProcessingStage || 'Στην ουρά';
      return '<div class="pt-queue-state" data-queue-tone="'+(failed?'error':'neutral')+'"><strong>'+
        (failed?'Χρειάζεται έλεγχος':'Κατάσταση τιμολογίου')+'</strong><span>'+
        escape(stage)+'</span>'+retry+'</div>';
    }
  });
})();
