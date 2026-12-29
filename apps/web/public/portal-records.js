function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function disclosure(title, count) {
  const details = document.createElement('details');
  details.className = 'record-group';
  const summary = element('summary', title);
  summary.append(element('small', count));
  details.append(summary);
  return details;
}

export function renderDirectory(target, rows, departments, doctors = []) {
  target.replaceChildren();
  const filters = document.createElement('div');
  filters.className = 'directory-filters';
  const search=document.createElement('input');search.type='search';search.placeholder='Department, location or doctor…';search.setAttribute('aria-label','Search hospital directory');
  const searchLabel=element('label','Find a place or person');searchLabel.append(search);filters.append(searchLabel);
  const floorFilter = document.createElement('select');
  const wingFilter = document.createElement('select');
  floorFilter.setAttribute('aria-label','Filter hospital directory by floor');
  wingFilter.setAttribute('aria-label','Filter hospital directory by wing');
  for (const [select,label,values] of [[floorFilter,'All floors',rows.map(row=>row.floor_label)],[wingFilter,'All wings',rows.map(row=>row.zone_wing)]]) {
    select.append(new Option(label,''));
    [...new Set(values.filter(Boolean))].sort().forEach(value=>select.append(new Option(value,value)));
  }
  for(const [select,text] of [[floorFilter,'Floor'],[wingFilter,'Wing']]){const label=element('label',text);label.append(select);filters.append(label);}
  target.append(filters);
  const resultCount=element('p','');resultCount.className='directory-result-count';resultCount.setAttribute('role','status');target.append(resultCount);
  const empty=element('div','No matching locations. Try a different search, floor or wing.');empty.className='empty-state';empty.hidden=true;target.append(empty);
  const groups = new Map(departments.map(d => [d.departmentId, {name:d.name, locations:[]}]));
  for (const row of rows) {
    if (!groups.has(row.department_slug)) groups.set(row.department_slug, {name:row.department_slug.replaceAll('-', ' '), locations:[]});
    groups.get(row.department_slug).locations.push(row);
  }
  const categories = new Map();
  const categoryFor = area => {
    if (/Outpatient|Emergency/.test(area)) return 'Outpatient & emergency';
    if (/Critical|Inpatient|Surgical/.test(area)) return 'Inpatient & critical care';
    if (/Diagnostics|Sample Collection/.test(area)) return 'Diagnostics & imaging';
    if (/Clinical Support|Pharmacy|Rehabilitation|Maternal/.test(area)) return 'Treatment & patient support';
    return 'Visitor services & facilities';
  };
  for (const [departmentId,department] of groups) {
    const category = categoryFor(department.locations[0]?.area_type ?? 'Outpatient');
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push([departmentId,department]);
  }
  const categorySlug = category => {
    if (category === 'Outpatient & emergency') return 'outpatient';
    if (category === 'Inpatient & critical care') return 'inpatient';
    if (category === 'Diagnostics & imaging') return 'diagnostics';
    if (category === 'Treatment & patient support') return 'support';
    return 'visitor';
  };
  for (const [category,entries] of categories) {
    const slug = categorySlug(category);
    const section = disclosure(category, entries.length + ' departments & services');
    section.classList.add('directory-category');
    section.dataset.category = slug;
    if (!target.querySelector('.directory-category')) section.open = true;
    const grid = document.createElement('div');
    grid.className = 'directory-grid';
    for (const [departmentId,{name,locations}] of entries) {
      const group = disclosure(name, locations.length + (locations.length === 1 ? ' location' : ' locations'));
      group.classList.add('directory-department');
      group.dataset.category = slug;
      if (/emergency/i.test(name)) group.dataset.emergency = 'true';
      group.dataset.floors = JSON.stringify(locations.map(row=>row.floor_label));
      group.dataset.wings = JSON.stringify(locations.map(row=>row.zone_wing));
      const summary = group.querySelector('summary');
      summary.replaceChildren();
      summary.append(element('span',category.toUpperCase()));
      summary.append(element('strong',name));
      const tags = document.createElement('span');
      tags.className = 'directory-tags';
      const seenTags = new Set();
      for (const row of locations) {
        for (const [kind, value] of [['floor', row.floor_label], ['wing', row.zone_wing]]) {
          if (!value || seenTags.has(kind + ':' + value) || seenTags.size >= 2) continue;
          seenTags.add(kind + ':' + value);
          const pill = element('small', value);
          pill.dataset.tag = kind;
          tags.append(pill);
        }
      }
      summary.append(tags);
      summary.append(element('small',locations.length+' '+(locations.length===1?'location':'locations')+' · View details'));
      for (const row of locations) {
        const location = disclosure(row.name, [row.floor_label,row.zone_wing].filter(Boolean).join(' · '));
        location.classList.add('directory-location');
        const facts = document.createElement('dl');
        for (const [label,value] of [['Floor',row.floor_label],['Wing',row.zone_wing],['Capacity / rooms',row.capacity_or_beds],['Hours',row.shift_hours],['Assigned doctors',row.assigned_doctors],['Access',row.accessibility_notes]]) {
          if (!value) continue;
          const pair = document.createElement('div');
          pair.append(element('dt',label),element('dd',value));
          facts.append(pair);
        }
        location.append(facts);
        group.append(location);
      }
      if (!locations.length) group.append(element('p', 'Location details pending.'));
    for (const doctor of doctors.filter(d=>d.departmentId===departmentId)) {
      const availability = disclosure(doctor.name,'Available appointments');
      availability.classList.add('directory-doctor');
      availability.addEventListener('toggle',async () => {
        if (!availability.open || availability.dataset.loaded) return;
        availability.dataset.loaded = 'loading';
        const times = element('p','Loading available times…');
        times.setAttribute('role','status');
        availability.append(times);
        try {
          const slots = await read('/patient-api/slots?doctorId='+encodeURIComponent(doctor.doctorId));
          times.textContent = slots.length ? slots.length+' available times (IST)' : 'No available appointments.';
          const days=Object.groupBy(slots,slot=>new Date(slot.startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'full'}));
          for(const [date,daySlots] of Object.entries(days)){
            const day=disclosure(date,daySlots.length+' available times');day.classList.add('directory-day');
            const list=document.createElement('ul');list.className='directory-times';
            daySlots.forEach(slot=>list.append(element('li',new Date(slot.startsAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'})+' IST')));
            day.append(list);availability.append(day);
          }
        } catch(error) {
          delete availability.dataset.loaded;
          times.setAttribute('role','alert');
          times.textContent = error.message;
          availability.addEventListener('toggle',()=>times.remove(),{once:true});
        }
      });
      group.append(availability);
    }
      grid.append(group);
    }
    section.append(grid);
    target.append(section);
  }
  let wasFiltering=false;
  function applyFilters() {
    let total=0;const query=search.value.trim().toLocaleLowerCase();const filtering=!!(floorFilter.value||wingFilter.value||query);
    for (const section of target.querySelectorAll('.directory-category')) {
      let visible = 0;
      for (const card of section.querySelectorAll('.directory-department')) {
        const floors=JSON.parse(card.dataset.floors),wings=JSON.parse(card.dataset.wings);
        card.hidden=!!((floorFilter.value&&!floors.includes(floorFilter.value))||(wingFilter.value&&!wings.includes(wingFilter.value))||(query&&!card.textContent.toLocaleLowerCase().includes(query)));
        if (!card.hidden) visible++;
      }
      section.hidden=!visible;
      if (filtering) section.open=!!visible;else if(wasFiltering)section.open=false;
      const count=section.querySelector(':scope>summary>small');if(count)count.textContent=visible+' departments & services';
      total+=visible;
    }
    resultCount.textContent=total+' departments & services'+(filtering?' match your filters':' · Open a category to explore');empty.hidden=total>0;wasFiltering=filtering;
  }
  search.oninput=applyFilters;
  floorFilter.onchange=applyFilters;
  wingFilter.onchange=applyFilters;
  applyFilters();
}

async function read(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error('Could not load hospital records. Refresh to try again.');
  return response.json();
}

const BLOOD_GROUPS = [['', 'Select blood group'], ['A+', 'A+'], ['A-', 'A−'], ['B+', 'B+'], ['B-', 'B−'], ['AB+', 'AB+'], ['AB-', 'AB−'], ['O+', 'O+'], ['O-', 'O−'], ['Unknown', 'Unknown']];
const LANGUAGES = ['English', 'Hindi', 'Bengali', 'Tamil', 'Telugu', 'Marathi', 'Gujarati', 'Kannada', 'Malayalam', 'Other'];
const RELATIONS = [['', 'Select relationship'], ['Spouse', 'Spouse'], ['Parent', 'Parent'], ['Child', 'Child'], ['Sibling', 'Sibling'], ['Guardian', 'Guardian'], ['Friend', 'Friend'], ['Other', 'Other']];

function makeField({ tag = 'input', label, name, type = 'text', value = '', placeholder = '', options = null, span2 = false, min, max, step, maxLength }) {
  const wrap = document.createElement('label');
  wrap.className = 'profile-field' + (span2 ? ' is-wide' : '');
  wrap.append(element('span', label));
  let control;
  if (tag === 'select') {
    control = document.createElement('select');
    for (const opt of options) {
      const [val, text] = Array.isArray(opt) ? opt : [opt, opt];
      control.append(new Option(text, val, false, String(val) === String(value ?? '')));
    }
  } else if (tag === 'textarea') {
    control = document.createElement('textarea');
    control.rows = 2;
    control.value = value ?? '';
    if (placeholder) control.placeholder = placeholder;
    if (maxLength) control.maxLength = maxLength;
  } else {
    control = document.createElement('input');
    control.type = type;
    control.value = value ?? '';
    if (placeholder) control.placeholder = placeholder;
    if (min !== undefined) control.min = String(min);
    if (max !== undefined) control.max = String(max);
    if (step !== undefined) control.step = String(step);
    if (maxLength) control.maxLength = maxLength;
  }
  control.name = name;
  wrap.append(control);
  return wrap;
}

function makeToggle({ label, hint, name, checked }) {
  const row = document.createElement('label');
  row.className = 'profile-toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.name = name;
  input.checked = Boolean(checked);
  const copy = document.createElement('span');
  copy.append(element('strong', label), element('small', hint));
  row.append(input, copy);
  return row;
}

function buildDisplayRow(label, value) {
  const row = document.createElement('div');
  row.className = 'profile-kv';
  const hasValue = value !== null && value !== undefined && String(value).trim() !== '';
  const val = element('dd', hasValue ? String(value) : 'Not added');
  if (!hasValue) val.classList.add('is-empty');
  row.append(element('dt', label), val);
  return row;
}

function computeCompleteness(record) {
  const checks = [
    record.name, record.mobile, record.dateOfBirth,
    record.email, record.addressLine, record.city, record.postalCode,
    record.emergencyContactName, record.emergencyContactPhone,
    record.bloodGroup, record.allergies, record.insuranceProvider,
  ];
  return Math.round((checks.filter(v => v !== null && v !== undefined && String(v).trim() !== '').length / checks.length) * 100);
}

function profilePayloadFrom(record, overrides = {}) {
  return {
    email: record.email ?? '',
    preferredLanguage: record.preferredLanguage || 'English',
    addressLine: record.addressLine ?? '',
    city: record.city ?? '',
    state: record.state ?? '',
    postalCode: record.postalCode ?? '',
    emergencyContactName: record.emergencyContactName ?? '',
    emergencyContactRelation: record.emergencyContactRelation ?? '',
    emergencyContactPhone: record.emergencyContactPhone ?? '',
    bloodGroup: record.bloodGroup ?? '',
    heightCm: record.heightCm ?? '',
    weightKg: record.weightKg ?? '',
    allergies: record.allergies ?? '',
    chronicConditions: record.chronicConditions ?? '',
    currentMedications: record.currentMedications ?? '',
    pastSurgeries: record.pastSurgeries ?? '',
    insuranceProvider: record.insuranceProvider ?? '',
    insurancePolicyNumber: record.insurancePolicyNumber ?? '',
    abhaId: record.abhaId ?? '',
    smsOptIn: Boolean(record.smsOptIn),
    whatsappOptIn: Boolean(record.whatsappOptIn),
    ...overrides,
  };
}

function renderProfileSummary(profile, record) {
  profile.replaceChildren();
  for (const [label, key] of [['Full name', 'name'], ['Patient ID', 'patientId'], ['Age', 'age'], ['Sex / gender', 'gender'], ['Phone', 'mobile']]) {
    const field = document.createElement('div');
    field.append(element('dt', label), element('dd', String(record[key] ?? 'Not recorded')));
    profile.append(field);
  }
}

function renderProfileEditor(container, initial, { activeSection = null, feedback = '' } = {}) {
  container.querySelector('.profile-editor')?.remove();
  const root = document.createElement('div');
  root.className = 'profile-editor';

  const progressRow = document.createElement('div');
  progressRow.className = 'profile-completeness-row';
  const pct = computeCompleteness(initial);
  const labelRow = document.createElement('div');
  labelRow.className = 'profile-completeness-label';
  labelRow.append(element('span', 'Profile completeness'), element('strong', pct + '%'));
  const track = document.createElement('div');
  track.className = 'profile-completeness-track';
  const fill = document.createElement('div');
  fill.className = 'profile-completeness-fill';
  fill.style.width = pct + '%';
  track.append(fill);
  progressRow.append(labelRow, track);
  root.append(progressRow);

  const grid = document.createElement('div');
  grid.className = 'profile-sections';

  const formatAddress = r => [r.addressLine, r.city, r.state, r.postalCode].map(s => String(s ?? '').trim()).filter(Boolean).join(', ');
  const formatEmergency = r => r.emergencyContactName ? [r.emergencyContactName, r.emergencyContactRelation].filter(Boolean).join(' · ') : '';
  const formatMeasurements = r => [r.heightCm ? `${r.heightCm} cm` : '', r.weightKg ? `${r.weightKg} kg` : ''].filter(Boolean).join(' · ');
  const formatAlerts = r => [r.smsOptIn ? 'SMS' : '', r.whatsappOptIn ? 'WhatsApp' : ''].filter(Boolean).join(', ') || 'Off';

  const saveSection = async (overrides, statusEl, saveBtn, cancelBtn) => {
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    statusEl.className = 'profile-save-status';
    statusEl.textContent = 'Saving…';
    try {
      const payload = profilePayloadFrom(initial, overrides);
      for (const key of ['smsOptIn', 'whatsappOptIn']) {
        if (!Object.hasOwn(overrides, key)) delete payload[key];
      }
      const response = await fetch('/auth/profile', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...(window.swagatCsrf ? { 'x-csrf-token': window.swagatCsrf } : {}),
        },
        body: JSON.stringify(payload),
      });
      const updated = await response.json();
      if (!response.ok) throw Error(updated.message || 'Could not save changes.');
      renderProfileSummary(container.querySelector('dl'), updated);
      renderProfileEditor(container, updated, { activeSection: null, feedback: 'Changes saved to your hospital record.' });
    } catch (error) {
      statusEl.className = 'profile-save-status is-error';
      statusEl.textContent = error.message;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
    }
  };

  const defs = [
    {
      id: 'contact',
      title: 'Contact & address',
      viewRows: [['Email', initial.email], ['Preferred language', initial.preferredLanguage || 'English'], ['Address', formatAddress(initial)]],
      buildForm(form) {
        const g = document.createElement('div');
        g.className = 'profile-section-grid';
        g.append(
          makeField({ label: 'Email address', name: 'email', type: 'email', value: initial.email ?? '', placeholder: 'name@example.com', maxLength: 120 }),
          makeField({ tag: 'select', label: 'Preferred language', name: 'preferredLanguage', value: initial.preferredLanguage || 'English', options: LANGUAGES }),
          makeField({ label: 'Street address', name: 'addressLine', value: initial.addressLine ?? '', placeholder: 'House no., street, locality', maxLength: 200, span2: true }),
          makeField({ label: 'City', name: 'city', value: initial.city ?? '', placeholder: 'City', maxLength: 80 }),
          makeField({ label: 'State', name: 'state', value: initial.state ?? '', placeholder: 'State', maxLength: 80 }),
          makeField({ label: 'PIN / postal code', name: 'postalCode', value: initial.postalCode ?? '', placeholder: 'e.g. 400001', maxLength: 20 }),
        );
        form.append(g);
        return () => {
          const fd = new FormData(form);
          return { email: fd.get('email'), preferredLanguage: fd.get('preferredLanguage'), addressLine: fd.get('addressLine'), city: fd.get('city'), state: fd.get('state'), postalCode: fd.get('postalCode') };
        };
      },
    },
    {
      id: 'emergency',
      title: 'Emergency contact',
      viewRows: [['Contact', formatEmergency(initial)], ['Phone number', initial.emergencyContactPhone]],
      buildForm(form) {
        const g = document.createElement('div');
        g.className = 'profile-section-grid';
        g.append(
          makeField({ label: 'Contact full name', name: 'emergencyContactName', value: initial.emergencyContactName ?? '', placeholder: 'Full name', maxLength: 120, span2: true }),
          makeField({ tag: 'select', label: 'Relationship', name: 'emergencyContactRelation', value: initial.emergencyContactRelation ?? '', options: RELATIONS }),
          makeField({ label: 'Phone number', name: 'emergencyContactPhone', type: 'tel', value: initial.emergencyContactPhone ?? '', placeholder: '+91 98765 43210', maxLength: 30 }),
        );
        form.append(g);
        return () => {
          const fd = new FormData(form);
          return { emergencyContactName: fd.get('emergencyContactName'), emergencyContactRelation: fd.get('emergencyContactRelation'), emergencyContactPhone: fd.get('emergencyContactPhone') };
        };
      },
    },
    {
      id: 'medical',
      title: 'Medical summary',
      viewRows: [['Blood group', initial.bloodGroup], ['Height · weight', formatMeasurements(initial)], ['Allergies', initial.allergies], ['Conditions', initial.chronicConditions], ['Medications', initial.currentMedications], ['Past surgeries', initial.pastSurgeries]],
      buildForm(form) {
        const g = document.createElement('div');
        g.className = 'profile-section-grid';
        g.append(
          makeField({ tag: 'select', label: 'Blood group', name: 'bloodGroup', value: initial.bloodGroup ?? '', options: BLOOD_GROUPS }),
          makeField({ label: 'Height (cm)', name: 'heightCm', type: 'number', value: initial.heightCm ?? '', placeholder: 'e.g. 170', min: 30, max: 260, step: 0.1 }),
          makeField({ label: 'Weight (kg)', name: 'weightKg', type: 'number', value: initial.weightKg ?? '', placeholder: 'e.g. 68', min: 1, max: 400, step: 0.1 }),
          makeField({ tag: 'textarea', label: 'Known allergies', name: 'allergies', value: initial.allergies ?? '', placeholder: 'Medications, food — or "None known"', maxLength: 400, span2: true }),
          makeField({ tag: 'textarea', label: 'Ongoing conditions', name: 'chronicConditions', value: initial.chronicConditions ?? '', placeholder: 'e.g. Hypertension, diabetes', maxLength: 400, span2: true }),
          makeField({ tag: 'textarea', label: 'Current medications', name: 'currentMedications', value: initial.currentMedications ?? '', placeholder: 'Name and dosage if known', maxLength: 400, span2: true }),
          makeField({ tag: 'textarea', label: 'Past surgeries', name: 'pastSurgeries', value: initial.pastSurgeries ?? '', placeholder: 'Procedure and year', maxLength: 400, span2: true }),
        );
        form.append(g);
        return () => {
          const fd = new FormData(form);
          return { bloodGroup: fd.get('bloodGroup'), heightCm: fd.get('heightCm'), weightKg: fd.get('weightKg'), allergies: fd.get('allergies'), chronicConditions: fd.get('chronicConditions'), currentMedications: fd.get('currentMedications'), pastSurgeries: fd.get('pastSurgeries') };
        };
      },
    },
    {
      id: 'coverage',
      title: 'Insurance & updates',
      viewRows: [['ABHA / Health ID', initial.abhaId], ['Insurance provider', initial.insuranceProvider], ['Policy number', initial.insurancePolicyNumber], ['Appointment alerts', formatAlerts(initial)]],
      buildForm(form) {
        const g = document.createElement('div');
        g.className = 'profile-section-grid';
        g.append(
          makeField({ label: 'ABHA / Health ID (optional)', name: 'abhaId', value: initial.abhaId ?? '', placeholder: '14-digit ABHA ID', maxLength: 40, span2: true }),
          makeField({ label: 'Insurance provider', name: 'insuranceProvider', value: initial.insuranceProvider ?? '', placeholder: 'Insurer / TPA name', maxLength: 120 }),
          makeField({ label: 'Policy number', name: 'insurancePolicyNumber', value: initial.insurancePolicyNumber ?? '', placeholder: 'Policy ID', maxLength: 80 }),
        );
        const toggles = document.createElement('div');
        toggles.className = 'profile-toggles';
        toggles.append(
          makeToggle({ label: 'SMS updates', hint: 'Reminders & schedule changes', name: 'smsOptIn', checked: initial.smsOptIn }),
          makeToggle({ label: 'WhatsApp updates', hint: 'Confirmations & delay alerts', name: 'whatsappOptIn', checked: initial.whatsappOptIn }),
        );
        form.append(g, toggles);
        return () => {
          const fd = new FormData(form);
          return { abhaId: fd.get('abhaId'), insuranceProvider: fd.get('insuranceProvider'), insurancePolicyNumber: fd.get('insurancePolicyNumber'), smsOptIn: form.querySelector('input[name="smsOptIn"]').checked, whatsappOptIn: form.querySelector('input[name="whatsappOptIn"]').checked };
        };
      },
    },
  ];

  for (const def of defs) {
    const isEditing = activeSection === def.id;
    const card = document.createElement('section');
    card.className = 'profile-section' + (isEditing ? ' is-editing' : '');
    const head = document.createElement('header');
    head.className = 'profile-section-head';
    head.append(element('h3', def.title));
    if (!isEditing) {
      const editBtn = element('button', 'Edit');
      editBtn.type = 'button';
      editBtn.className = 'profile-edit-btn';
      editBtn.onclick = () => renderProfileEditor(container, initial, { activeSection: def.id });
      head.append(editBtn);
    }
    card.append(head);
    if (isEditing) {
      const form = document.createElement('form');
      form.className = 'profile-section-form';
      form.noValidate = true;
      const collect = def.buildForm(form);
      const bar = document.createElement('div');
      bar.className = 'profile-inline-actions';
      const status = element('span', '');
      status.className = 'profile-save-status';
      status.setAttribute('role', 'status');
      const btns = document.createElement('div');
      btns.className = 'profile-save-actions';
      const cancel = element('button', 'Cancel');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.onclick = () => renderProfileEditor(container, initial, { activeSection: null });
      const save = element('button', 'Save');
      save.type = 'submit';
      btns.append(cancel, save);
      bar.append(status, btns);
      form.append(bar);
      form.addEventListener('submit', event => {
        event.preventDefault();
        void saveSection(collect(), status, save, cancel);
      });
      card.append(form);
    } else {
      const dl = document.createElement('dl');
      dl.className = 'profile-kv-list';
      for (const [label, value] of def.viewRows) dl.append(buildDisplayRow(label, value));
      card.append(dl);
    }
    grid.append(card);
  }
  root.append(grid);

  const foot = element('p', feedback || 'Name, date of birth, and registered phone are verified by reception. Select Edit on any card to update your details.');
  foot.className = 'profile-footnote' + (feedback ? ' is-saved' : '');
  root.append(foot);
  container.append(root);
}

export async function loadPatientRecord() {
  const container = document.querySelector('#patient-details');
  const profile = document.querySelector('#patient-details dl');
  const directory = document.querySelector('#patient-directory > div');
  try {
    const record = await read('/auth/profile');
    renderProfileSummary(profile, record);
    renderProfileEditor(container, record);
  } catch (error) { profile.nextElementSibling.setAttribute('role','alert'); profile.nextElementSibling.textContent=error.message; }
  try {
    const [rows,departments,doctors] = await Promise.all([read('/hospital-directory'),read('/patient-api/directory/departments'),read('/patient-api/directory/doctors')]);
    renderDirectory(directory, rows, departments, doctors);
  } catch (error) { directory.setAttribute('role','alert'); directory.textContent=error.message; }
}
