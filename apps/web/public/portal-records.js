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
  const floorFilter = document.createElement('select');
  const wingFilter = document.createElement('select');
  floorFilter.setAttribute('aria-label','Filter hospital directory by floor');
  wingFilter.setAttribute('aria-label','Filter hospital directory by wing');
  for (const [select,label,values] of [[floorFilter,'All floors',rows.map(row=>row.floor_label)],[wingFilter,'All wings',rows.map(row=>row.zone_wing)]]) {
    select.append(new Option(label,''));
    [...new Set(values.filter(Boolean))].sort().forEach(value=>select.append(new Option(value,value)));
  }
  filters.append(floorFilter,wingFilter);
  target.append(filters);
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
  for (const [category,entries] of categories) {
    const section = disclosure(category, entries.length + ' departments & services');
    section.classList.add('directory-category');
    if (!target.querySelector('.directory-category')) section.open = true;
    const grid = document.createElement('div');
    grid.className = 'directory-grid';
    for (const [departmentId,{name,locations}] of entries) {
      const group = disclosure(name, locations.length + (locations.length === 1 ? ' location' : ' locations'));
      group.classList.add('directory-department');
      group.dataset.floors = JSON.stringify(locations.map(row=>row.floor_label));
      group.dataset.wings = JSON.stringify(locations.map(row=>row.zone_wing));
      const summary = group.querySelector('summary');
      summary.replaceChildren();
      summary.append(element('span',category.toUpperCase()));
      summary.append(element('strong',name));
      const tags = document.createElement('span');
      tags.className = 'directory-tags';
      for (const value of [...new Set(locations.flatMap(row=>[row.floor_label,row.zone_wing]).filter(Boolean))].slice(0,2)) tags.append(element('small',value));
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
          const format = new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
          times.textContent = slots.length ? slots.length+' available times (IST)' : 'No available appointments.';
          const list = document.createElement('ul');
          list.className = 'directory-times';
          slots.forEach(slot=>list.append(element('li',format.format(new Date(slot.startsAt)))));
          availability.append(list);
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
  function applyFilters() {
    for (const section of target.querySelectorAll('.directory-category')) {
      let visible = 0;
      for (const card of section.querySelectorAll('.directory-department')) {
        const floors=JSON.parse(card.dataset.floors),wings=JSON.parse(card.dataset.wings);
        card.hidden=!!((floorFilter.value&&!floors.includes(floorFilter.value))||(wingFilter.value&&!wings.includes(wingFilter.value)));
        if (!card.hidden) visible++;
      }
      section.hidden=!visible;
      if (floorFilter.value||wingFilter.value) section.open=!!visible;
    }
  }
  floorFilter.onchange=applyFilters;
  wingFilter.onchange=applyFilters;
}

async function read(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error('Could not load hospital records. Refresh to try again.');
  return response.json();
}

export async function loadPatientRecord() {
  const profile = document.querySelector('#patient-details dl');
  const directory = document.querySelector('#patient-directory > div');
  try {
    const record = await read('/auth/profile');
    profile.replaceChildren();
    for (const [label,key] of [['Full name','name'],['Patient ID','patientId'],['Age','age'],['Sex / gender','gender'],['Phone','mobile']]) {
      const field = document.createElement('div');
      field.append(element('dt',label),element('dd',record[key]));
      profile.append(field);
    }
  } catch (error) { profile.nextElementSibling.setAttribute('role','alert'); profile.nextElementSibling.textContent=error.message; }
  try {
    const [rows,departments,doctors] = await Promise.all([read('/hospital-directory'),read('/patient-api/directory/departments'),read('/patient-api/directory/doctors')]);
    renderDirectory(directory, rows, departments, doctors);
  } catch (error) { directory.setAttribute('role','alert'); directory.textContent=error.message; }
}
