<script setup>
import {computed, ref, watch} from 'vue'
import {Bell, Boxes, CalendarClock, ChevronLeft, ChevronRight, CircleHelp, Clock3, Database, Download, Layers3, MapPin,
  MoreHorizontal, Pencil, Radio, Search, ShieldCheck, SlidersHorizontal, Trash2, Upload, Users, X} from 'lucide-vue-next'
import {initials,num,useWorkspace} from './workspace'
import ProfileAvatar from './ProfileAvatar.vue'
const props=defineProps({page:String})
const {s,save,request,refresh,notify}=useWorkspace()
const query=ref(''), status=ref('All statuses'), region=ref('All regions'), dealer=ref('All dealers'), shiftFilter=ref('All working times'), controller=ref('All controllers'), currentPage=ref(1), shift=ref(0)
const uploadOpen=ref(false),masterFile=ref(null),uploadBusy=ref(false),uploadError=ref('')
const controllerGroupId=ref(s.data.controller_alert_group_id||'-1004464440125'), controllerAlertsEnabled=ref(s.data.controller_alerts_enabled),settingsBusy=ref(false),settingsError=ref('')
const breakBusy=ref(false), breakError=ref('')
const missFollowupBusy=ref(false)
async function toggleMissFollowup(){
  if(missFollowupBusy.value)return
  missFollowupBusy.value=true
  const next=s.data.missing_report_followup_enabled===false
  try{await save('monitoring/missing-report-followup','PUT',{enabled:next})}
  finally{missFollowupBusy.value=false}
}
const breakActive=computed(()=>Boolean(s.data.bot_paused_until&&new Date(s.data.bot_paused_until)>new Date(s.data.now||Date.now())))
const breakMode=ref(breakActive.value?'on':'off'), breakAmount=ref(1), breakUnit=ref('hours')
watch(breakActive,v=>{breakMode.value=v?'on':'off'})
const breakUntilLabel=computed(()=>{
  if(!breakActive.value)return ''
  const d=new Date(s.data.bot_paused_until)
  return Number.isNaN(d.getTime())?String(s.data.bot_paused_until):d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+' ('+d.toLocaleDateString()+')'
})
async function applyBotBreak(minutes){
  breakBusy.value=true;breakError.value=''
  try{await save('monitoring/break','PUT',{minutes,reason:'Dashboard Settings'})}
  catch(e){breakError.value=e.message}finally{breakBusy.value=false}
}
async function saveBotBreak(){
  if(breakMode.value==='off'){await applyBotBreak(0);return}
  const value=Number(breakAmount.value)
  if(!Number.isFinite(value)||value<=0){breakError.value='Enter a break duration greater than 0.';return}
  const minutes=Math.round(breakUnit.value==='hours'?value*60:value)
  if(minutes<1||minutes>10080){breakError.value='Enter a duration between 1 minute and 168 hours.';return}
  await applyBotBreak(minutes)
}
async function saveControllerAlerts(){
  if(!/^-\d+$/.test(controllerGroupId.value)){settingsError.value='Enter a negative Telegram group ID.';return}
  settingsBusy.value=true;settingsError.value=''
  try{await save('monitoring/controller-alerts','PUT',{enabled:controllerAlertsEnabled.value,group_id:Number(controllerGroupId.value)},'Controller alert settings saved.')}
  catch(e){settingsError.value=e.message}finally{settingsBusy.value=false}
}
const recDay=ref((s.data.now||'').slice(0,10)),recFrom=ref('06:00'),recTo=ref('23:00'),recGroup=ref(''),recBusy=ref(false),recError=ref('')
async function runTelethonRecovery(){
  recBusy.value=true;recError.value=''
  try{await save('recovery/run','POST',{day:recDay.value,from_time:recFrom.value,to_time:recTo.value,group:recGroup.value})}
  catch(e){recError.value=e.message}finally{recBusy.value=false}
}
const holidayYear=ref(String((s.data.now||'2026').slice(0,4)))
const todayIso=computed(()=>String(s.data.now||'').slice(0,10))
const holidayEditId=ref(null),holidayDate=ref(''),holidayName=ref(''),holidayBusy=ref(false),holidayError=ref('')
const allHolidays=computed(()=>s.data.bot_rules?.holidays||[])
const holidayYears=computed(()=>{
  const ys=[...new Set(allHolidays.value.map(h=>String(h.year||String(h.date||'').slice(0,4))).filter(Boolean))].sort()
  return ys.length?ys:[String((s.data.now||'2026').slice(0,4))]
})
const filteredHolidays=computed(()=>holidayYear.value==='all'?allHolidays.value:allHolidays.value.filter(h=>String(h.year||String(h.date||'').slice(0,4))===holidayYear.value))
function editHoliday(h){holidayEditId.value=h.id;holidayDate.value=h.date;holidayName.value=h.name;holidayError.value=''}
function cancelHolidayEdit(){holidayEditId.value=null;holidayDate.value='';holidayName.value='';holidayError.value=''}
async function saveHoliday(){
  if(!holidayDate.value||!holidayName.value.trim()){holidayError.value='Enter both a holiday date and name.';return}
  holidayBusy.value=true;holidayError.value=''
  try{
    const path=holidayEditId.value?`holidays/${holidayEditId.value}`:'holidays'
    const method=holidayEditId.value?'PUT':'POST'
    await save(path,method,{date:holidayDate.value,name:holidayName.value.trim()},holidayEditId.value?'Holiday updated.':'Holiday added.')
    cancelHolidayEdit()
  }catch(e){holidayError.value=e.message}finally{holidayBusy.value=false}
}
async function removeHoliday(h){
  holidayBusy.value=true;holidayError.value=''
  try{
    await save(`holidays/${h.id}`,'DELETE',undefined,'Holiday deleted.')
    if(holidayEditId.value===h.id)cancelHolidayEdit()
  }catch(e){holidayError.value=e.message}finally{holidayBusy.value=false}
}
const hermesEnabled=ref(s.data.hermes?.enabled!==false)
const hermesAutoHeal=ref(s.data.hermes?.auto_heal!==false)
const hermesTopicId=ref(s.data.hermes?.error_topic_id||'')
const hermesBusy=ref(false),hermesError=ref(''),hermesSearch=ref('')
watch(()=>s.data.hermes,h=>{
  if(!h)return
  hermesEnabled.value=h.enabled!==false
  hermesAutoHeal.value=h.auto_heal!==false
  if(!hermesBusy.value)hermesTopicId.value=h.error_topic_id||''
})
const hermesIncidents=computed(()=>{
  const list=s.data.hermes?.incidents||[]
  const term=hermesSearch.value.trim().toLowerCase()
  if(!term)return list
  return list.filter(i=>[i.component,i.signature,i.root_cause,i.playbook,i.symptoms,i.status].some(v=>String(v||'').toLowerCase().includes(term)))
})
async function saveHermesSettings(){
  const raw=String(hermesTopicId.value||'').trim()
  if(raw&&!/^\d+$/.test(raw)){hermesError.value='Enter a positive numeric Topic ID (or leave blank and run /set_error_topic in SA_Controll -> Detect Error).';return}
  hermesBusy.value=true;hermesError.value=''
  try{
    await save('hermes/settings','PUT',{enabled:hermesEnabled.value,auto_heal:hermesAutoHeal.value,error_topic_id:raw?Number(raw):null},'Hermes AI Agent settings saved.')
  }catch(e){hermesError.value=e.message}finally{hermesBusy.value=false}
}
async function runHermesCheck(){
  hermesBusy.value=true;hermesError.value=''
  try{await save('hermes/check-now','POST',{})}
  catch(e){hermesError.value=e.message}finally{hermesBusy.value=false}
}
async function sendHermesTest(){
  hermesBusy.value=true;hermesError.value=''
  try{await save('hermes/test-alert','POST',{})}
  catch(e){hermesError.value=e.message}finally{hermesBusy.value=false}
}
const lists={roster:'roster',groups:'groups',products:'products',controllers:'controllers'}
const icons={roster:Users,groups:Layers3,products:Boxes,controllers:ShieldCheck}
const labels={roster:'members',groups:'groups',products:'products',controllers:'assignments'}
const columns={roster:['Telegram ID','Employee ID','SA Name','Username','Region','Dealer','Position','Working Time','Break Alert','Group','Controller','Status'],groups:['Telegram group','Region','Members','Monitoring'],
  products:['Product','SKU','Category','Status'],controllers:['Controller','Telegram ID','Scope','Assignment']}
const rows=computed(()=>s.data[lists[props.page]]||[])
const dealerOptions=computed(()=>[...new Set(rows.value.filter(x=>region.value==='All regions'||x.region===region.value).map(x=>x.dealer).filter(Boolean))].sort())
const shiftOptions=computed(()=>[...new Set(rows.value.map(x=>x.shift).filter(Boolean))].sort())
watch(region,()=>{if(dealer.value!=='All dealers'&&!dealerOptions.value.includes(dealer.value))dealer.value='All dealers'})
const filtered=computed(()=>rows.value.filter(row=>{
  const match=Object.values(row).some(v=>String(v??'').toLocaleLowerCase().includes(query.value.toLocaleLowerCase().trim()))
  return match&&(status.value==='All statuses'||row.enabled===(status.value==='Enabled'))&&(region.value==='All regions'||row.region===region.value)
    &&(props.page!=='roster'||((dealer.value==='All dealers'||row.dealer===dealer.value)&&(shiftFilter.value==='All working times'||row.shift===shiftFilter.value)&&(controller.value==='All controllers'||row.controller===controller.value)))
}))
const pages=computed(()=>props.page==='roster'?1:Math.max(1,Math.ceil(filtered.value.length/12)))
const visible=computed(()=>props.page==='roster'?filtered.value:filtered.value.slice((currentPage.value-1)*12,currentPage.value*12))
watch([query,status,region,dealer,shiftFilter,controller],()=>{currentPage.value=1})
watch(pages,v=>{currentPage.value=Math.min(currentPage.value,v)})
function manage(row){
  const type={roster:'manageMember',products:'product',groups:'manageGroup',controllers:'manageController'}[props.page]
  s.form={type,row}
}
function edit(row){
  if(props.page==='roster')s.form={type:'editMember',row}
  else if(props.page==='products')s.form={type:'product',row}
  else if(props.page==='controllers')s.form={type:'controller',row}
}
function remove(row){
  if(props.page==='roster')s.form={type:'deleteMember',row}
  else if(props.page==='products')s.form={type:'deleteProduct',row}
  else if(props.page==='controllers')s.form={type:'unassign',row}
}
function editController(row){
  const scope=(row.region||'')+'-'+(row.dealer||'')
  const existing=s.data.controllers.find(c=>c.scope===scope)
  s.form={type:'memberController',row:{...row,controller_name:existing?.name||'',controller_telegram_id:existing?.telegram_id||'',controller_username:existing?.username||''}}
}
function exportRosterCsv(){
  const header=['Telegram ID','Employee ID','SA Name','Username','Region','Dealer','Position','Working Time','Break Alert','Group','Controller','Status']
  const lines=[header,...filtered.value.map(r=>[r.telegram_id||'',r.employee_id||'',r.name||'',r.username?('@'+r.username.replace(/^@/,'')):'',r.region||'',r.dealer||'',r.position||'',r.shift||'',r.break_alert||'12:00pm-1:00pm',r.group||'',r.controller||'',r.status||''])]
  const csv='\uFEFF'+lines.map(line=>line.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a')
  a.href=url;a.download=`sa-roster-${s.data.now.slice(0,10)}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function openUploadMaster(){masterFile.value=null;uploadError.value='';uploadOpen.value=true}
function downloadMasterTemplate(){
  const header='Telegram ID,Employee ID,SA Name,Username,Region,Dealer,Position,Working Time,Group,Controller\r\n'
  const blob=new Blob(['\uFEFF'+header],{type:'text/csv;charset=utf-8'})
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='master-sa-template.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
async function submitUploadMaster(){
  const f=masterFile.value
  if(!f||uploadBusy.value)return
  const ext=f.name.split('.').at(-1).toLowerCase()
  if(!['csv','xlsx'].includes(ext)||f.size>8000000){uploadError.value='Choose an Excel (.xlsx) or CSV (.csv) file under 8 MB.';return}
  uploadBusy.value=true;uploadError.value=''
  try{
    const res=await request('members/import?format='+ext,'POST',f)
    uploadOpen.value=false;await refresh();notify(res?.message||(res.count+' Master SA members uploaded.'))
  }catch(e){uploadError.value=e.message}finally{uploadBusy.value=false}
}
</script>
<template>
  <section v-if="lists[page]" class="panel records">
    <div class="record-tools"><label class="search-box"><Search :size="16"/><input v-model="query" :aria-label="'Search '+labels[page]" :placeholder="'Search '+labels[page]+'…'"></label>
      <select v-if="['roster','groups'].includes(page)" v-model="region" class="control" aria-label="Region"><option>All regions</option><option v-for="r in [...new Set(rows.map(x=>x.region).filter(Boolean))].sort()" :key="r">{{r}}</option></select>
      <select v-if="page==='roster'" v-model="dealer" class="control" aria-label="Dealer filter"><option>All dealers</option><option v-for="d in dealerOptions" :key="d">{{d}}</option></select>
      <select v-if="page==='roster'" v-model="shiftFilter" class="control" aria-label="Working time filter"><option>All working times</option><option v-for="wt in shiftOptions" :key="wt">{{wt}}</option></select>
      <select v-if="page==='roster'" v-model="controller" class="control" aria-label="Controller filter"><option>All controllers</option><option v-for="name in [...new Set(rows.map(x=>x.controller).filter(Boolean))].sort()" :key="name">{{name}}</option></select>
      <select v-if="page!=='controllers'" v-model="status" class="control" aria-label="Status filter"><option>All statuses</option><option>Enabled</option><option>Disabled</option></select>
      <button v-if="page==='roster'" class="btn" @click="openUploadMaster"><Upload :size="15"/>Upload Master SA</button>
      <button v-if="page==='roster'" class="btn" @click="exportRosterCsv"><Download :size="15"/>Export Master SA</button>
      <span class="record-count">{{num(filtered.length)}} {{labels[page]}}</span></div>
    <div class="table-scroll" :class="{'roster-scroll':page==='roster'}" :style="page==='roster'?{maxHeight:'calc(100vh - 275px)',overflow:'auto'}:undefined"><table :class="{'roster-table':page==='roster'}"><thead :style="page==='roster'?{position:'sticky',top:0,zIndex:2,background:'#f8fafc'}:undefined"><tr><th v-for="c in columns[page]" :key="c" :style="page==='roster'?{position:'sticky',top:0,background:'#f8fafc',zIndex:2}:undefined">{{c}}</th><th :style="page==='roster'?{position:'sticky',top:0,background:'#f8fafc',zIndex:2}:undefined"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      <tr v-for="r in visible" :key="r.id||r.scope+'-'+r.telegram_id">
        <td v-if="page==='roster'" class="roster-id">{{r.telegram_id||'—'}}</td>
        <td v-if="page==='roster'" class="roster-id">{{r.employee_id||'—'}}</td>
        <td><div class="person"><ProfileAvatar v-if="['roster','controllers'].includes(page)" :telegram-id="r.telegram_id" :name="r.name"/>
          <span v-else class="avatar" :class="page==='products'?'tone-2':'tone-0'"><component :is="icons[page]" :size="16"/></span>
          <div><strong>{{r.name}}</strong><small v-if="page==='groups'">{{r.id}}</small></div></div></td>
        <template v-if="page==='roster'"><td>{{r.username?('@'+r.username.replace(/^@/,'')):'—'}}</td><td>{{r.region||'—'}}</td><td>{{r.dealer||'—'}}</td><td>{{r.position}}</td><td>{{r.shift}}</td><td>{{r.break_alert||'12:00pm-1:00pm'}}</td><td>{{r.group}}</td><td class="controller-cell" :title="r.controller"><button class="controller-edit" :aria-label="'Edit controller for '+r.name" @click="editController(r)">{{r.controller||'Assign controller'}} <Pencil :size="12"/></button></td><td><span class="badge" :class="r.status==='Active'?'teal':r.enabled?'amber':'gray'"><i/>{{r.status}}</span></td></template>
        <template v-else-if="page==='groups'"><td>{{r.region||'—'}}</td><td>{{r.members}}</td><td><span class="badge" :class="r.enabled?'teal':'gray'"><i/>{{r.enabled?'Enabled':'Paused'}}</span></td></template>
        <template v-else-if="page==='products'"><td>{{r.sku}}</td><td>{{r.category||'—'}}</td><td><span class="badge" :class="r.enabled?'teal':'gray'"><i/>{{r.enabled?'Enabled':'Disabled'}}</span></td></template>
        <template v-else><td>{{r.telegram_id}}</td><td>{{r.scope}}</td><td>{{r.regional?'Regional':'Dealer group'}}</td></template>
        <td><div class="row-actions"><button v-if="['roster','products','controllers'].includes(page)" class="icon action-icon" :aria-label="'Edit '+r.name" title="Edit" @click="edit(r)"><Pencil :size="15"/></button><button v-if="['roster','products','controllers'].includes(page)" class="icon action-icon danger-action" :aria-label="'Delete '+r.name" title="Delete" @click="remove(r)"><Trash2 :size="15"/></button><a v-if="page==='groups'" class="btn group-al-link" :href="'#annual-leave/'+r.id"><CalendarClock :size="14"/>AL</a><button class="icon action-icon" :aria-label="'Manage '+r.name" @click="manage(r)"><MoreHorizontal :size="17"/></button></div></td>
      </tr></tbody></table></div>
      <div v-if="!visible.length" class="empty"><component :is="icons[page]"/><strong>{{rows.length?'No matching records':'No '+labels[page]+' yet'}}</strong><p>{{rows.length?'Change your search or filters.':'Use the action above to add your first record.'}}</p></div>
      <div v-if="filtered.length && page!=='roster'" class="pagination"><span>Page {{currentPage}} of {{pages}}</span><button class="icon" aria-label="Previous page" :disabled="currentPage<=1" @click="currentPage--"><ChevronLeft/></button><button class="icon" aria-label="Next page" :disabled="currentPage>=pages" @click="currentPage++"><ChevronRight/></button></div>
      <div v-else-if="filtered.length && page==='roster'" class="pagination"><span>Showing all {{num(filtered.length)}} SA members (scroll to view)</span></div>
  </section>
  <Teleport v-if="uploadOpen" to="body"><div class="dialog-overlay" @click.self="!uploadBusy&&(uploadOpen=false)"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="upload-master-title">
    <div class="dialog-head"><div><span class="dialog-context">Master SA</span><h2 id="upload-master-title">Upload Master SA</h2></div><button class="icon" aria-label="Close upload" :disabled="uploadBusy" @click="uploadOpen=false"><X :size="18"/></button></div>
    <form @submit.prevent="submitUploadMaster">
      <div class="dialog-copy">Upload an Excel (<code>.xlsx</code>) or CSV (<code>.csv</code>) file with columns: <strong>Telegram ID, Employee ID, SA Name, Username, Region, Dealer, Position, Working Time, Group, Controller</strong>.</div>
      <button type="button" class="text-link" style="display:inline-flex;align-items:center;gap:6px;margin:12px 0" @click="downloadMasterTemplate"><Download :size="14"/>Download CSV template</button>
      <label>Master SA file<input type="file" accept=".xlsx,.csv" required @change="masterFile=$event.target.files[0];uploadError=''"></label>
      <div v-if="uploadError" class="error-text" role="alert">{{uploadError}}</div>
      <div class="dialog-actions"><button type="button" class="btn" :disabled="uploadBusy" @click="uploadOpen=false">Cancel</button><button class="primary" :disabled="!masterFile||uploadBusy"><Upload :size="15"/>{{uploadBusy?'Uploading…':'Import Master SA'}}</button></div>
    </form>
  </section></div></Teleport>
  <template v-else-if="page==='schedules'">
    <section class="panel padded"><div class="panel-head"><div><h2>Shift windows</h2><p>{{s.data.workdays}} · {{s.data.timezone}}</p></div><CalendarClock class="quiet"/></div>
      <div class="shift-tabs"><button v-for="(f,i) in s.data.schedules" :key="f.key" :class="{on:shift===i}" @click="shift=i">{{f.label}}</button></div>
      <div class="windows"><div v-for="w in s.data.schedules[shift].windows" :key="w.start"><Clock3 :size="15"/><strong>{{w.start}}</strong><span>–</span>{{w.end}}</div></div>
      <a class="text-link" href="#roster">Change a member’s shift <ChevronRight :size="14"/></a>
    </section>
  </template>
  <template v-else-if="page==='settings'">
    <section v-if="s.data.master_date" class="panel padded settings-panel"><div class="panel-head"><div><h2>SA reporting workflow</h2><p>Master roster · {{s.data.master_date}}</p></div></div><p>Send the outlet report with photos, then reply to your own report with a Telegram location pin. Include your employee ID, dealer, outlet details and product quantities in the report.</p></section>
    <section class="panel padded settings-panel"><div class="panel-head"><div><h2>Alert delivery</h2><p>Control scheduled missing-report notifications across groups.</p></div><Bell class="quiet"/></div>
      <div class="setting-row"><span class="icon-tile teal"><Radio :size="19"/></span><div><strong>Scheduled alerts</strong><small>{{s.data.alerts_enabled?'Scheduled checks can send Telegram alerts.':'Scheduled notifications are paused.'}}</small></div>
        <button class="toggle" role="switch" aria-label="Scheduled alerts" :aria-checked="s.data.alerts_enabled" @click="s.form={type:'monitoring'}"><i/></button></div>
      <div class="setting-row"><span class="icon-tile teal"><Bell :size="19"/></span><div><strong>Missing Report follow-up</strong><small>{{s.data.missing_report_followup_enabled!==false?'SA missing-report follow-up alerts are active (auto-skips weekends & holidays).':'SA missing-report alerts are paused for today (auto-resumes next working day; 24/7 tracking & Hermes AI stay active).'}}</small></div>
        <button class="toggle" role="switch" aria-label="Missing Report follow-up" :aria-checked="s.data.missing_report_followup_enabled!==false" :disabled="missFollowupBusy" @click="toggleMissFollowup"><i/></button></div>
      <div class="setting-row"><span class="icon-tile violet"><Clock3 :size="19"/></span><div><strong>Bot break</strong><small>{{breakActive?`Automatic alerts paused until ${breakUntilLabel}${s.data.bot_pause_reason?' · '+s.data.bot_pause_reason:''}`:'Automatic alerts are active. Check-in photos & pins always stay saved.'}}</small></div>
        <form class="flex items-center gap-2 ml-auto" style="flex-wrap:wrap" @submit.prevent="saveBotBreak">
          <select v-model="breakMode" aria-label="Bot break option" style="border:1px solid var(--line);border-radius:7px;padding:6px 8px;font-size:12px">
            <option value="off">No break (Active)</option>
            <option value="on">Break (Pause bot)</option>
          </select>
          <template v-if="breakMode==='on'">
            <input v-model.number="breakAmount" type="number" min="0.1" step="any" required aria-label="Break duration value" placeholder="Time" style="width:86px;border:1px solid var(--line);border-radius:7px;padding:6px 8px;font-size:12px">
            <select v-model="breakUnit" aria-label="Break duration unit" style="border:1px solid var(--line);border-radius:7px;padding:6px 8px;font-size:12px">
              <option value="minutes">Minute(s)</option>
              <option value="hours">Hour(s)</option>
            </select>
          </template>
          <button class="primary" :disabled="breakBusy">{{breakBusy?'Saving…':breakMode==='on'?'Set break':(breakActive?'Resume bot':'Save')}}</button>
          <button v-if="breakActive&&breakMode==='on'" type="button" class="btn" :disabled="breakBusy" @click="applyBotBreak(0)">Resume now</button>
        </form>
      </div>
      <p v-if="breakError" class="error-text" role="alert">{{breakError}}</p>
      <div class="setting-row"><span class="icon-tile violet"><Clock3 :size="19"/></span><div><strong>Bot timezone</strong><small>{{s.data.timezone}}</small></div></div>
    </section>
    <section class="panel padded settings-panel">
      <div class="panel-head"><div><h2>Bot tracking &amp; Miss Report rules</h2><p>Live operational schedule for 24/7 check-in tracking, Mon–Fri Miss Report alerts, and Cambodia public holidays (Khmer Calendar).</p></div><Clock3 class="quiet"/></div>
      <div class="setting-row">
        <span class="icon-tile teal"><Radio :size="19"/></span>
        <div>
          <strong>Check-in, Report &amp; Location Tracking — 24/7</strong>
          <small>{{s.data.bot_rules?.tracking_mode || '24/7 (Mon–Sun, including weekends & public holidays)'}}. Every location pin, sale photo, and outlet form is always tracked for Live Map &amp; Report Daily.</small>
        </div>
        <span class="badge teal"><i></i>Active 24/7</span>
      </div>
      <div class="setting-row">
        <span class="icon-tile violet"><Clock3 :size="19"/></span>
        <div>
          <strong>Miss Report Alert Schedule — Mon to Fri only</strong>
          <small>{{s.data.bot_rules?.miss_alert_days || 'Monday – Friday (excludes Cambodia public holidays)'}} · Every {{s.data.bot_rules?.alert_interval_minutes || 20}} minutes during each SA's working shift:</small>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
            <span v-for="sh in (s.data.bot_rules?.working_shifts || ['6:30am-4:30pm','7:00am-5:00pm','7:30am-5:00pm','9:00am-8:00pm'])" :key="sh" class="badge gray" style="font-size:11.5px">{{sh}}</span>
          </div>
        </div>
      </div>
      <div class="setting-row" style="align-items:flex-start">
        <span class="icon-tile blue"><CalendarClock :size="19"/></span>
        <div style="flex:1;min-width:0">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
            <div>
              <strong>Cambodia Public Holidays (Khmer Calendar Auto-Skip)</strong>
              <small style="display:block;margin-top:2px">Showing {{filteredHolidays.length}} Cambodia public holidays ({{holidayYear==='all'?'all years':holidayYear}}). Add, edit, or remove any holiday date below — changes apply immediately to Miss Report alerts.</small>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="display:inline-flex;background:#f1f5f9;border-radius:999px;padding:3px;gap:2px">
                <button v-for="yr in holidayYears" :key="yr" type="button" class="btn" :style="holidayYear===yr?'background:#14532d;color:#ffffff;border:none;border-radius:999px;padding:5px 14px;font-size:12px;font-weight:700':'background:transparent;border:none;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:600;color:#475569'" @click="holidayYear=yr">{{yr}}</button>
                <button type="button" class="btn" :style="holidayYear==='all'?'background:#14532d;color:#ffffff;border:none;border-radius:999px;padding:5px 14px;font-size:12px;font-weight:700':'background:transparent;border:none;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:600;color:#475569'" @click="holidayYear='all'">All ({{allHolidays.length}})</button>
              </div>
              <span class="badge" :class="s.data.bot_rules?.skip_cambodia_holidays!==false?'teal':'gray'"><i></i>{{s.data.bot_rules?.skip_cambodia_holidays!==false?'Auto-skip ON':'OFF'}}</span>
            </div>
          </div>
          <form @submit.prevent="saveHoliday" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:12px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:#f8fafc">
            <label style="display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:600;color:#475569">Date
              <input v-model="holidayDate" type="date" required style="height:36px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:12.5px">
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:600;color:#475569;flex:1;min-width:220px">Holiday name
              <input v-model.trim="holidayName" type="text" required maxlength="200" placeholder="e.g. Khmer New Year (Day 1)" style="height:36px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:12.5px">
            </label>
            <button type="submit" class="primary" :disabled="holidayBusy" style="height:36px;padding:0 16px;border-radius:8px">{{holidayBusy?'Saving…':(holidayEditId?'Save changes':'+ Add holiday')}}</button>
            <button v-if="holidayEditId" type="button" class="btn" :disabled="holidayBusy" style="height:36px;border-radius:8px" @click="cancelHolidayEdit">Cancel</button>
          </form>
          <p v-if="holidayError" class="error-text" role="alert" style="margin-top:6px">{{holidayError}}</p>
          <div v-if="filteredHolidays.length" style="margin-top:14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));gap:10px">
            <div v-for="h in filteredHolidays" :key="h.id" :style="h.date===todayIso
              ?'border:1.5px solid #16a34a;border-radius:10px;padding:10px 12px;font-size:12px;background:#ecfdf5;box-shadow:0 1px 3px rgba(22,163,74,0.12);display:flex;flex-direction:column;gap:6px'
              :'border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;font-size:12px;background:#ffffff;display:flex;flex-direction:column;gap:6px'">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <strong style="color:#0f172a;font-size:12px">{{h.date}} ({{h.weekday}})</strong>
                <div style="display:flex;gap:2px;flex-shrink:0">
                  <button type="button" class="icon" title="Edit holiday" aria-label="Edit holiday" :disabled="holidayBusy" style="padding:3px;color:#64748b" @click="editHoliday(h)"><Pencil :size="13"/></button>
                  <button type="button" class="icon" title="Delete holiday" aria-label="Delete holiday" :disabled="holidayBusy" style="padding:3px;color:#64748b" @click="removeHoliday(h)"><Trash2 :size="13"/></button>
                </div>
              </div>
              <span :style="h.date===todayIso?'color:#15803d;font-weight:500;font-size:11.5px;line-height:1.35':'color:#64748b;font-size:11.5px;line-height:1.35'">{{h.name}}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
    <section class="panel padded settings-panel"><div class="panel-head"><div><h2>Controller alerts</h2><p>Send a controller-labeled copy when a missing alert is delivered to its SA group.</p></div><ShieldCheck class="quiet"/></div>
      <form class="controller-alert-settings" @submit.prevent="saveControllerAlerts"><label>SA_Controll group ID<input v-model.trim="controllerGroupId" inputmode="numeric" required aria-label="Controller alert group ID"></label>
        <label class="controller-alert-check"><input type="checkbox" v-model="controllerAlertsEnabled">Send controller copies</label>
        <button class="primary" :disabled="settingsBusy">{{settingsBusy?'Saving…':'Save controller alerts'}}</button></form>
      <p v-if="settingsError" class="error-text" role="alert">{{settingsError}}</p><p class="form-hint">The bot must be a member of the destination group. Delivery errors are logged; alerts to SA groups continue.</p>
    </section>
    <section class="panel padded settings-panel">
      <div class="panel-head">
        <div>
          <h2>Hermes AI Agent (Auto-Detect, Self-Heal &amp; Second Brain)</h2>
          <p>Automatically detects errors, executes safe self-healing playbooks, verifies 3×, records learned patterns in PostgreSQL, and alerts <strong>SA_Controll → Detect Error</strong>.</p>
        </div>
        <span class="badge" :class="(s.data.hermes?.state||'healthy')==='healthy'?'teal':(s.data.hermes?.state==='healing'?'amber':'gray')"><i></i>{{(s.data.hermes?.state||'healthy').toUpperCase()}}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:14px">
        <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc">
          <div style="font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase">Learned Patterns</div>
          <strong style="font-size:20px;color:#0f172a">{{num(s.data.hermes?.total_patterns||0)}}</strong>
        </div>
        <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc">
          <div style="font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase">Auto-Healed Runs</div>
          <strong style="font-size:20px;color:#0f5132">{{num(s.data.hermes?.auto_healed_count||0)}}</strong>
        </div>
        <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc">
          <div style="font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase">Avg Recovery</div>
          <strong style="font-size:20px;color:#0f172a">{{s.data.hermes?.avg_recovery_seconds||0}}s</strong>
        </div>
        <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc">
          <div style="font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase">Detect Error Topic</div>
          <strong style="font-size:15px;color:#0f172a">{{s.data.hermes?.error_topic_id||'Run /set_error_topic'}}</strong>
        </div>
      </div>
      <form class="controller-alert-settings" style="flex-wrap:wrap" @submit.prevent="saveHermesSettings">
        <label>Detect Error Topic ID <small>(in SA_Controll)</small><input v-model.trim="hermesTopicId" inputmode="numeric" placeholder="e.g. 412 (or send /set_error_topic)"></label>
        <label class="controller-alert-check"><input type="checkbox" v-model="hermesEnabled">Enable Hermes monitoring</label>
        <label class="controller-alert-check"><input type="checkbox" v-model="hermesAutoHeal">Enable autonomous self-healing</label>
        <button class="primary" :disabled="hermesBusy">{{hermesBusy?'Saving…':'Save Hermes settings'}}</button>
        <button type="button" class="btn" :disabled="hermesBusy" @click="runHermesCheck">Run Self-Check Now</button>
        <button type="button" class="btn" :disabled="hermesBusy" @click="sendHermesTest">Send Test Alert</button>
      </form>
      <p v-if="hermesError" class="error-text" role="alert">{{hermesError}}</p>
      <p class="form-hint">Tip: Send <code>/set_error_topic</code> inside the <strong>Detect Error</strong> topic of <strong>SA_Controll</strong> to bind the Topic ID automatically, then click <strong>Send Test Alert</strong>.</p>
      <div style="margin-top:12px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap">
          <strong style="font-size:13px">Second Brain — Incident Memory ({{hermesIncidents.length}})</strong>
          <label class="search-box" style="max-width:260px"><Search :size="14"/><input v-model="hermesSearch" placeholder="Search error, playbook, cause…"></label>
        </div>
        <div class="table-scroll" style="max-height:280px">
          <table>
            <thead><tr><th>Time</th><th>Component</th><th>Root Cause / Symptoms</th><th>Playbook</th><th>Seen</th><th>Verify</th><th>Status</th></tr></thead>
            <tbody>
              <tr v-for="inc in hermesIncidents" :key="inc.id">
                <td style="white-space:nowrap">{{(inc.detected_at||'').slice(0,16).replace('T',' ')}}</td>
                <td><strong>{{inc.component}}</strong></td>
                <td><div>{{inc.root_cause}}</div><small style="color:#64748b">{{inc.resolution || inc.symptoms}}</small></td>
                <td><code>{{inc.playbook}}</code></td>
                <td>{{inc.occurrences}}×</td>
                <td>{{inc.verified_checks}}/3{{inc.recovery_seconds!=null?` · ${inc.recovery_seconds}s`:''}}</td>
                <td><span class="badge" :class="inc.status==='resolved'?'teal':(inc.status==='escalated'?'amber':'gray')"><i></i>{{inc.status}}</span></td>
              </tr>
              <tr v-if="!hermesIncidents.length"><td colspan="7" style="text-align:center;color:#64748b;padding:14px">No incidents recorded yet — system is healthy.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
    <section class="panel padded settings-panel"><div class="panel-head"><div><h2>History recovery (Telethon)</h2><p>Backfill missed pins and reports from Telegram group history across all 65 groups.</p></div><Download class="quiet"/></div>
      <form class="flex items-end gap-2" style="flex-wrap:wrap" @submit.prevent="runTelethonRecovery">
        <label>Date<input v-model="recDay" type="date" required></label>
        <label>From<input v-model="recFrom" type="time" required></label>
        <label>To<input v-model="recTo" type="time" required></label>
        <label>Group filter <small>(optional)</small><input v-model.trim="recGroup" placeholder="All 65 groups" maxlength="120"></label>
        <button class="primary" :disabled="recBusy||!s.data.telethon_configured"><Download :size="15"/>{{recBusy?'Recovering…':'Recover missed data'}}</button>
      </form>
      <p v-if="recError" class="error-text" role="alert">{{recError}}</p>
      <p class="form-hint">{{s.data.telethon_configured?'Telethon session is configured and ready. Auto-recovery runs automatically every day at 23:00 (06:00–23:00 across all groups).':'Configure TELETHON_API_ID, TELETHON_API_HASH, and TELETHON_STRING_SESSION on the server to enable web recovery and daily 23:00 auto-recovery.'}}</p>
    </section>
    <section class="panel padded settings-panel"><div class="panel-head"><div><h2>Workspace access</h2><p>{{s.preview?'This preview uses fictional data and an isolated database.':s.authRequired?'Management administrators sign in with a private, one-time Telegram code.':'This local dashboard opens directly without a sign-in code.'}}</p></div><ShieldCheck class="quiet"/></div>
      <div class="setting-row"><span class="icon-tile blue"><Database :size="19"/></span><div><strong>{{s.preview?'Preview database':'Operations database'}}</strong><small>{{s.preview?'Changes last for this preview session.':'Roster, product, and alert changes are saved in PostgreSQL.'}}</small></div></div>
    </section>
  </template>
</template>
