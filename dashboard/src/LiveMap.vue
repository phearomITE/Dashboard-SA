<script setup>
import {computed,onMounted,onUnmounted,reactive,ref,watch} from 'vue'
import {AlertTriangle,ArrowLeft,ArrowRight,Building2,CalendarCheck2,ChevronRight,Download,FileWarning,LocateFixed,MapPin,Maximize2,Monitor,RefreshCw,Route,Search,Upload,Users,X} from 'lucide-vue-next'
import {initials,num,useWorkspace} from './workspace'
import CheckinMap from './CheckinMap.vue'
import ProfileAvatar from './ProfileAvatar.vue'
import MapMultiSelect, {filterMatches} from './MapMultiSelect'
import './live-map.css'

const {s,request,notify}=useWorkspace()
const today=ref(s.data.now.slice(0,10)),fromDate=ref(today.value),toDate=ref(today.value)
const records=ref([]),reportRecords=ref([]),missRecords=ref([]),dealers=ref([]),error=ref(''),loading=ref(false),firstLoad=ref(true)
const selected=ref(''),focused=ref(null),search=ref(''),dialog=ref(null),file=ref(null),uploadError=ref(''),uploading=ref(false)
const checkInDetailOpen=ref(false),detailSearch=ref('')
const groupDetailOpen=ref(false),groupDetailSearch=ref(''),groupStatusFilter=ref('All')
const hideFilters=ref(false),hidePanel=ref(false),tvView=ref(false),mapSectionRef=ref(null)
function toggleFullMap(){
  const el=mapSectionRef.value
  if(!el)return
  if(!document.fullscreenElement){el.requestFullscreen?.().catch(()=>{})}
  else{document.exitFullscreen?.().catch(()=>{})}
}
function toggleTvView(){
  tvView.value=!tvView.value
  if(tvView.value){hideFilters.value=true;hidePanel.value=true}
  else{hideFilters.value=false;hidePanel.value=false}
}
const reasons=ref({})
const clock=stamp=>new Date(stamp).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'})
function formatDetailDate(stamp){
  const d=new Date(stamp)
  if(Number.isNaN(d.getTime()))return String(stamp||'')
  const pad=n=>String(n).padStart(2,'0')
  const h24=d.getHours(),ampm=h24>=12?'PM':'AM',h12=h24%12||12
  return `${d.getMonth()+1}/${d.getDate()}/${d.getFullYear()} ${h12}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${ampm}`
}
const member=computed(()=>s.data.roster.find(r=>r.telegram_id===selected.value&&r.region===employee.value?.last.region&&r.dealer===employee.value?.last.dealer))
const dayUsers=computed(()=>new Set(records.value.map(p=>p.employee_id)).size)
const roadRoutes=ref({}),roadLoading=ref(false)
const roadCache=new Map()
const inCambodiaCoord=p=>p&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lon))&&Number(p.lat)>=10.2&&Number(p.lat)<=14.8&&Number(p.lon)>=102.2&&Number(p.lon)<=107.8
function roadLegKm(route,stop){
  const rr=roadRoutes.value[scope(route)]
  if(!rr||!rr.available)return null
  const val=rr.legByEventId?.[stop.id]
  return val!=null?Number(val):null
}
const routeKm=computed(()=>{
  if(!selected.value||!routes.value.length)return '—'
  if(roadLoading.value)return 'Calculating…'
  let total=0,hasAny=false,incomplete=false
  for(const r of routes.value){
    const rr=roadRoutes.value[scope(r)]
    if(!rr||!rr.available){incomplete=true;continue}
    if(rr.total_km!=null){total+=Number(rr.total_km);hasAny=true}
  }
  if(!hasAny&&incomplete)return 'Unavailable'
  return km(total)+(incomplete?' (partial)':'')
})
const filters=reactive({region:'',dealer:'',province:'',district:'',commune:''})
const fields=[['region','Region'],['dealer','Dealer'],['province','Province'],['district','District'],['commune','Commune']]
const scope=p=>JSON.stringify([p.region,p.dealer])
const km=value=>value==null?'—':Number(value).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})+' km'
const unique=values=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))
const originByScope=computed(()=>new Map(dealers.value.map(d=>[scope(d),d])))
function options(key){
  const parents={dealer:['region'],district:['province'],commune:['province','district']}[key]||[]
  const pool=key==='region'||key==='dealer'?[...records.value,...dealers.value,...(s.data?.roster||[])]:records.value
  return unique(pool.filter(p=>parents.every(k=>filterMatches(filters[k],p[k]))).map(p=>p[key]))
}
function changeFilter(key,value){
  filters[key]=value
  if(key==='region')filters.dealer=filters.dealer.split('|').filter(dealer=>options('dealer').includes(dealer)).join('|')
  if(key==='province')filters.district=''
  if(key==='province'||key==='district')filters.commune=''
  focused.value=null
}
const filtered=computed(()=>{
  const term=search.value.trim().toLocaleLowerCase()
  return records.value.filter(p=>fields.every(([k])=>filterMatches(filters[k],p[k]))
    && (!term||[p.name,p.username,p.employee_id,p.staff_employee_id,p.reported_employee_id].some(v=>String(v||'').toLocaleLowerCase().includes(term))))
})
const coverage=computed(()=>({
  provinces:new Set(filtered.value.map(p=>p.province).filter(Boolean)).size,
  districts:new Set(filtered.value.filter(p=>p.district).map(p=>[p.province,p.district].join('|'))).size,
  communes:new Set(filtered.value.filter(p=>p.commune).map(p=>[p.province,p.district,p.commune].join('|'))).size,
}))
const employees=computed(()=>{
  const found=new Map()
  for(const p of filtered.value){
    const previous=found.get(p.employee_id)
    found.set(p.employee_id,{id:p.employee_id,name:p.name,last:p,count:(previous?.count||0)+1})
  }
  return [...found.values()].sort((a,b)=>(b.count-a.count)||b.last.at.localeCompare(a.last.at)||a.name.localeCompare(b.name))
})
const rosterPool=computed(()=>{
  const term=search.value.trim().toLocaleLowerCase()
  return (s.data?.roster||[]).filter(r=>filterMatches(filters.region,r.region)&&filterMatches(filters.dealer,r.dealer)
    &&(!selected.value||r.telegram_id===selected.value)
    &&(!term||[r.name,r.username,r.telegram_id,r.employee_id].some(v=>String(v||'').toLocaleLowerCase().includes(term))))
})
const isOnLeave=r=>Boolean(r.leave_end&&r.leave_end.slice(0,10)>=fromDate.value&&(!r.leave_start||r.leave_start.slice(0,10)<=toDate.value))
const isAutoAlActive=computed(()=>{
  if(toDate.value<today.value)return true
  if(toDate.value>today.value)return false
  if(s.data?.auto_al_active)return true
  const h=Number((s.data?.now||'').slice(11,13))
  return Number.isFinite(h)?h>=16:new Date().getHours()>=16
})
const checkInSaCount=computed(()=>selected.value?(events.value.length?1:0):employees.value.length)
const alCount=computed(()=>isAutoAlActive.value?Math.max(0,rosterPool.value.length-checkInSaCount.value):rosterPool.value.filter(isOnLeave).length)
const missSaCount=computed(()=>Math.max(0,rosterPool.value.length-checkInSaCount.value-alCount.value))
const wrongPlanCount=computed(()=>events.value.filter(p=>p.wrong_plan).length)
const groupPool=computed(()=>{
  const groups=(s.data?.groups||[]).filter(g=>{
    if(!filterMatches(filters.region,g.region))return false
    if(filters.dealer){
      const name=String(g.name||'').toUpperCase()
      if(!filters.dealer.split('|').some(dealer=>name.includes(dealer.toUpperCase())))return false
    }
    return true
  })
  return groups
})
const totalGroupCount=computed(()=>groupPool.value.length)
const activeGroupCount=computed(()=>{
  const activeNames=new Set(events.value.map(p=>String(p.group||'').trim()).filter(Boolean))
  return activeNames.size
})
const groupDetailRows=computed(()=>{
  const byGroup=new Map()
  for(const p of events.value){
    const key=String(p.group||'').trim()
    if(!key)continue
    if(!byGroup.has(key))byGroup.set(key,{checkIns:0,sas:new Set()})
    const entry=byGroup.get(key)
    entry.checkIns+=1
    if(p.employee_id)entry.sas.add(p.employee_id)
  }
  const term=groupDetailSearch.value.trim().toLocaleLowerCase()
  return groupPool.value.map(g=>{
    const name=String(g.name||'').trim()
    const stats=byGroup.get(name)
    const checkIns=stats?stats.checkIns:0
    const saActive=stats?stats.sas.size:0
    const status=checkIns>0?'Active':'InActive'
    return {id:g.id||name,name,region:g.region||'—',members:g.members||0,saActive,checkIns,status}
  }).filter(r=>{
    if(groupStatusFilter.value!=='All'&&r.status!==groupStatusFilter.value)return false
    if(term&&![r.name,r.region,r.status].some(v=>String(v||'').toLocaleLowerCase().includes(term)))return false
    return true
  }).sort((a,b)=>(a.status===b.status?0:(a.status==='InActive'?-1:1))||a.region.localeCompare(b.region)||a.name.localeCompare(b.name))
})
function exportGroupDetailCsv(){
  const header=['Region','Group Name','Total SA','SA Check In','Total Check In','Status']
  const lines=[header,...groupDetailRows.value.map(r=>[r.region,r.name,r.members,r.saActive,r.checkIns,r.status])]
  const csv='\uFEFF'+lines.map(line=>line.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a')
  a.href=url;a.download=`group-status-${fromDate.value}-to-${toDate.value}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
const employee=computed(()=>employees.value.find(e=>e.id===selected.value))
const events=computed(()=>employee.value?filtered.value.filter(p=>p.employee_id===selected.value):filtered.value)
const detailOutletByEventId=computed(()=>{
  const groups=new Map()
  for(const p of filtered.value){
    const day=String(p.at||'').slice(0,10)
    const key=`${p.employee_id||''}|${day}`
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(p)
  }
  const map=new Map()
  for(const list of groups.values()){
    list.sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))||a.id-b.id)
    list.forEach((p,idx)=>{
      if(idx===0){
        const dealerLabel=p.dealer?`Dealer ${p.dealer}`:'Dealer'
        map.set(p.id,`${dealerLabel} → Outlet 1`)
      }else{
        map.set(p.id,`Outlet ${idx} → Outlet ${idx+1}`)
      }
    })
  }
  return map
})
function detailOutletLabel(p){
  return detailOutletByEventId.value.get(p.id)||'—'
}
const detailRows=computed(()=>{
  const term=detailSearch.value.trim().toLocaleLowerCase()
  return [...events.value]
    .sort((a,b)=>b.at.localeCompare(a.at)||b.id-a.id)
    .filter(p=>!term||[p.group,detailOutletLabel(p),p.name,p.province,p.district,p.commune,p.outlet_name].some(v=>String(v||'').toLocaleLowerCase().includes(term)))
})
function detailDistanceKm(p){
  const rr=roadRoutes.value[scope(p)]
  if(rr&&rr.available&&rr.legByEventId?.[p.id]!=null){
    const v=Number(rr.legByEventId[p.id])
    return v>0?v:0.01
  }
  if(p.leg_km!=null){
    const v=Number(p.leg_km)
    return v>0?v:0.01
  }
  return null
}
function exportCheckInDetailCsv(){
  const header=['Date','group','Outlet','name','latitude','longitude','isOutlet','province','district','commune','distanceKm']
  const lines=[header,...detailRows.value.map(p=>{
    const dist=detailDistanceKm(p)
    return [
      formatDetailDate(p.at),p.group||'',detailOutletLabel(p),
      p.name||'',p.lat!=null?Number(p.lat).toFixed(6):'',p.lon!=null?Number(p.lon).toFixed(6):'',
      p.is_outlet?'True':'False',p.province||'',p.district||'',p.commune||'',dist!=null?dist.toFixed(2):''
    ]
  })]
  const csv='\uFEFF'+lines.map(line=>line.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a')
  a.href=url;a.download=`check-in-detail-${fromDate.value}-to-${toDate.value}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
const routes=computed(()=>{
  const byScope=new Map()
  for(const p of events.value){
    const key=scope(p)
    if(!byScope.has(key))byScope.set(key,{region:p.region,dealer:p.dealer,origin:originByScope.value.get(key),stops:[]})
    byScope.get(key).stops.push(p)
  }
  return [...byScope.values()]
})
const origins=computed(()=>employee.value?routes.value.map(r=>r.origin).filter(Boolean):dealers.value.filter(d=>filterMatches(filters.region,d.region)&&filterMatches(filters.dealer,d.dealer)))
const fitKey=computed(()=>JSON.stringify([fromDate.value,toDate.value,selected.value,search.value,filters,events.value.length>0,origins.value]))
const hasFilters=computed(()=>search.value||Object.values(filters).some(Boolean))
function clear(){for(const [k] of fields)filters[k]='';search.value='';selected.value='';focused.value=null}
function selectEmployee(id){selected.value=id;focused.value=null}
watch(employees,list=>{if(selected.value&&!list.some(e=>e.id===selected.value))selectEmployee('')})
let serial=0,roadSerial=0,timer
async function loadRoadRoutes(){
  const run=++roadSerial
  if(!selected.value||!routes.value.length){roadRoutes.value={};roadLoading.value=false;return}
  const next={}
  const pending=[]
  for(const r of routes.value){
    const key=scope(r)
    const validStops=r.stops.filter(inCambodiaCoord)
    const hasOrigin=inCambodiaCoord(r.origin)
    const waypoints=[]
    if(hasOrigin)waypoints.push([Number(r.origin.lat),Number(r.origin.lon)])
    for(const st of validStops)waypoints.push([Number(st.lat),Number(st.lon)])
    if(waypoints.length<2){
      next[key]={available:true,coordinates:[],legs_km:[],total_km:0,legByEventId:{}}
      continue
    }
    const sig=waypoints.map(([a,b])=>`${a.toFixed(5)},${b.toFixed(5)}`).join(';')
    const cached=roadCache.get(sig)
    if(cached){
      const legByEventId={}
      validStops.forEach((st,i)=>{
        const legIdx=hasOrigin?i:i-1
        legByEventId[st.id]=legIdx>=0&&legIdx<cached.legs_km.length?cached.legs_km[legIdx]:null
      })
      next[key]={...cached,legByEventId,eventIds:validStops.map(st=>st.id)}
    }else{
      pending.push({key,sig,waypoints,validStops,hasOrigin})
    }
  }
  roadRoutes.value=next
  if(!pending.length){roadLoading.value=false;return}
  roadLoading.value=true
  try{
    await Promise.all(pending.map(async item=>{
      try{
        const data=await request('live-map/road-route','POST',{points:item.waypoints})
        if(run!==roadSerial)return
        if(data&&data.available){
          if(roadCache.size>256)roadCache.clear()
          roadCache.set(item.sig,data)
          const legByEventId={}
          item.validStops.forEach((st,i)=>{
            const legIdx=item.hasOrigin?i:i-1
            legByEventId[st.id]=legIdx>=0&&legIdx<data.legs_km.length?data.legs_km[legIdx]:null
          })
          next[item.key]={...data,legByEventId,eventIds:item.validStops.map(st=>st.id)}
        }else{
          next[item.key]={available:false,coordinates:[],legs_km:[],total_km:null,legByEventId:{}}
        }
      }catch{
        if(run===roadSerial)next[item.key]={available:false,coordinates:[],legs_km:[],total_km:null,legByEventId:{}}
      }
    }))
    if(run===roadSerial)roadRoutes.value={...next}
  }finally{
    if(run===roadSerial)roadLoading.value=false
  }
}
watch([selected,routes],loadRoadRoutes,{immediate:true,flush:'sync'})
async function load(reset=false){
  const run=++serial,f=fromDate.value,t=toDate.value
  if(reset){records.value=[];reportRecords.value=[];missRecords.value=[];firstLoad.value=true;clear()}
  if(!f||!t||f>t){error.value='Choose a valid From Date and To Date.';loading.value=false;return}
  loading.value=true;error.value=''
  try{
    const result=await request('live-map?'+new URLSearchParams({from_date:f,to_date:t}))
    if(run!==serial)return
    const current=result.now.slice(0,10),followToday=f===today.value&&t===today.value
    today.value=current
    if(followToday&&t!==current){fromDate.value=current;toDate.value=current;return}
    records.value=result.events;reportRecords.value=result.reports||[];missRecords.value=result.misses||[];dealers.value=result.dealers;reasons.value=result.reasons||{}
  }catch(e){if(run===serial)error.value=e.message}
  finally{if(run===serial){loading.value=false;firstLoad.value=false}}
}
watch([fromDate,toDate],()=>{if(fromDate.value&&toDate.value&&fromDate.value>toDate.value)fromDate.value=toDate.value;load(true)})
function poll(){if(!document.hidden&&toDate.value===today.value&&!loading.value&&!uploading.value)load()}
onMounted(()=>{load();timer=setInterval(poll,30000);document.addEventListener('visibilitychange',poll)})
onUnmounted(()=>{serial++;roadSerial++;clearInterval(timer);document.removeEventListener('visibilitychange',poll)})
function openImport(){file.value=null;uploadError.value='';dialog.value.querySelector('input').value='';dialog.value.showModal()}
async function upload(){
  const f=file.value
  if(!f)return
  const ext=f.name.split('.').at(-1).toLowerCase()
  if(!['csv','xlsx'].includes(ext)||f.size>4000000){uploadError.value='Choose a CSV or XLSX file under 4 MB.';return}
  uploading.value=true;uploadError.value=''
  try{
    const result=await request('live-map/dealers?format='+ext,'POST',f)
    dialog.value.close();await load();notify(result.count+' dealer location'+(result.count===1?'':'s')+' imported.')
  }catch(e){uploadError.value=e.message}finally{uploading.value=false}
}
function template(){
  const blob=new Blob(['\uFEFFRegion,Dealer,Latitude,Longitude\r\n'],{type:'text/csv;charset=utf-8'})
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='dealer-locations.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
</script>
<template>
  <section ref="mapSectionRef" class="live-map-section" :class="{'sa-hide-top':hideFilters,'sa-hide-panel':hidePanel,'sa-tv-mode':tvView}">
    <div v-show="!hideFilters" class="map-filter-panel panel">
      <div class="map-filter-grid"><label class="day-field">From Date<input type="date" v-model="fromDate" :max="toDate||today"></label>
        <label class="day-field">To Date<input type="date" v-model="toDate" :min="fromDate" :max="today"></label>
        <div v-for="[key,label] in fields.slice(0,2)" :key="key" class="map-filter-field"><span>{{label}}</span>
          <MapMultiSelect :label="label" :options="options(key)" :model-value="filters[key]" @update:model-value="changeFilter(key,$event)" /></div>
        <div class="map-search"><label for="employee-search">Search employee</label><div><Search :size="14"/><input id="employee-search" type="search" v-model="search" placeholder="Employee ID or name..."></div></div>
        <label v-for="[key,label] in fields.slice(2)" :key="key">{{label}}
        <select :aria-label="label" :value="filters[key]" @change="changeFilter(key,$event.target.value)"><option value="">All {{({region:'Regions',dealer:'Dealers',province:'Provinces',district:'Districts',commune:'Communes'})[key]}}</option>
          <option v-for="v in options(key)" :key="v">{{v}}</option></select></label>
        <div class="map-filter-actions">
          <button type="button" class="so-clear-btn" :disabled="!hasFilters&&!selected" @click="clear">← Clear</button>
          <button type="button" class="btn upload-dealers" title="Upload dealer locations" @click="openImport"><Upload :size="13"/></button>
        </div>
      </div>
    </div>
    <div v-show="!hideFilters" class="so-kpi-ribbon" aria-label="Filtered geographic coverage">
      <button type="button" class="so-kpi-card clickable" @click="detailSearch='';checkInDetailOpen=true">
        <span class="so-kpi-ico teal"><Users :size="15"/></span>
        <div><small>Total All SA / Check-in</small><strong>{{num(rosterPool.length)}}/{{num(checkInSaCount)}}</strong></div>
      </button>
      <button type="button" class="so-kpi-card clickable" @click="detailSearch='';checkInDetailOpen=true">
        <span class="so-kpi-ico green"><MapPin :size="15"/></span>
        <div><small>Total Check-ins</small><strong>{{num(events.length)}}</strong></div>
      </button>
      <div class="so-kpi-card">
        <span class="so-kpi-ico amber"><FileWarning :size="15"/></span>
        <div><small>Missing Report</small><strong>{{num(missSaCount)}}</strong></div>
      </div>
      <button type="button" class="so-kpi-card clickable" @click="groupDetailSearch='';groupStatusFilter='All';groupDetailOpen=true">
        <span class="so-kpi-ico blue"><Building2 :size="15"/></span>
        <div><small>Total Group / Active</small><strong>{{num(totalGroupCount)}}/{{num(activeGroupCount)}}</strong></div>
      </button>
      <div class="so-kpi-card">
        <span class="so-kpi-ico emerald"><CalendarCheck2 :size="15"/></span>
        <div><small>Annual Leave</small><strong>{{num(alCount)}}</strong></div>
      </div>
      <div class="so-kpi-card">
        <span class="so-kpi-ico red"><AlertTriangle :size="15"/></span>
        <div><small>Wrong Plan</small><strong :style="{color:wrongPlanCount>0?'#dc2626':undefined}">{{num(wrongPlanCount)}}</strong></div>
      </div>
      <div class="so-kpi-geo-card">
        <div><strong>{{coverage.provinces}} <small>/ 25</small></strong><span>Provinces</span></div>
        <div><strong>{{coverage.districts}} <small>/ 210</small></strong><span>Districts</span></div>
        <div><strong>{{coverage.communes}} <small>/ 1652</small></strong><span>Communes</span></div>
      </div>
    </div>
    <div v-if="error" class="error-banner" role="alert">{{error}} <button @click="load()">Retry</button></div>
    <section class="map-board panel" :class="{'panel-hidden':hidePanel}">
      <div class="map-pane">
        <div class="map-panel-head">
          <div class="map-heading"><MapPin :size="18"/><h2>Check-in map</h2></div>
          <div class="map-head-actions">
            <button type="button" class="so-map-pill dark" :class="{active:hideFilters}" @click="hideFilters=!hideFilters">{{hideFilters?'Show Filters':'Hide Filters'}}</button>
            <button type="button" class="so-map-pill dark" :class="{active:hidePanel}" @click="hidePanel=!hidePanel">{{hidePanel?'Show Panel':'Hide Panel'}}</button>
            <button type="button" class="so-map-pill dark" @click="toggleFullMap"><Maximize2 :size="12"/>Full Map</button>
            <button type="button" class="so-map-pill outline" :class="{active:tvView}" @click="toggleTvView"><Monitor :size="12"/>TV View</button>
            <span v-if="fromDate===today&&toDate===today" class="map-live"><i/>{{s.preview?'Sample day':'Live · 30s'}}</span>
            <span v-else class="map-historical">Saved data</span>
            <button class="icon so-refresh-btn" aria-label="Refresh check-ins" :disabled="loading" @click="load()"><RefreshCw :size="14" :class="{spin:loading}"/></button>
          </div>
        </div>
        <CheckinMap :events="events" :origins="origins" :road-routes="roadRoutes" :area-filters="filters" :selected="selected" :focused="focused" :fit-key="fitKey" @select="selectEmployee" @focus="focused=$event"/>
        <div class="map-footer">
          <span><i class="legend-stop"/>Outlet check-in</span>
          <span><i class="legend-wrong"/>Wrong plan</span>
          <span><i class="legend-dealer"/>Dealer origin</span>
          <span class="map-timezone">Esri World Imagery &nbsp;&nbsp; {{s.data.timezone}}</span>
        </div>
      </div>
      <div v-show="!hidePanel" class="route-panel">
        <template v-if="employee"><div class="route-head"><button class="map-back" @click="selectEmployee('')"><ArrowLeft :size="14"/>All employees</button><h2>{{employee.name}}</h2>
          <p v-if="employee.last.reported_employee_id">Reported employee ID {{employee.last.reported_employee_id}}</p><p>Telegram ID {{selected}} · {{member?.position||'Position unavailable'}}</p></div>
          <div class="route-scroll"><div class="route-summary"><strong>Employee route · <span :style="{color: events.length < 18 ? '#dc2626' : '#008445'}">{{events.length}} Check In</span></strong>
            <p>{{dayUsers}} employees in range · {{new Set(events.filter(p=>p.district).map(p=>p.province+'|'+p.district)).size}} districts · {{new Set(events.filter(p=>p.commune).map(p=>[p.province,p.district,p.commune].join('|'))).size}} communes</p>
            <p>Road distance · {{routeKm}}</p><p>First {{clock(events[0].at)}} · Latest {{clock(events.at(-1).at)}}</p><p>Status · Checked in</p>
            <strong>Written reasons</strong><p v-for="reason in reasons[selected]||[]" :key="reason">{{reason}}</p><p v-if="!reasons[selected]?.length">No written explanation linked for this date.</p></div>
            <div v-for="r in routes" :key="scope(r)" class="employee-route">
            <div class="route-item origin"><span class="route-number"><Building2 :size="15"/></span><div><strong>Dealer · {{r.dealer||'Unassigned'}}</strong><small>{{r.region||'Region unknown'}} · {{r.origin?'Route origin':'Coordinates missing'}}</small>
              <button v-if="!r.origin" class="map-back" @click="openImport">Upload location <ArrowRight :size="12"/></button></div></div>
            <button v-for="p in r.stops" :key="p.id" class="route-item stop" :class="{active:focused===p.id}" @click="focused=p.id">
              <span class="route-number">{{p.outlet}}</span><span><strong>{{p.outlet===1?'Dealer '+(r.dealer||''):'Outlet '+(p.outlet-1)}} → Outlet {{p.outlet}}</strong><small>{{clock(p.at)}} · {{[p.commune,p.district,p.province].filter(Boolean).join(', ')||'Outside mapped areas'}}</small>
              <strong v-if="p.outlet_name">{{p.outlet_name}}</strong><small>{{roadLoading&&roadLegKm(r,p)==null?'Calculating road distance…':km(roadLegKm(r,p))+' road distance from '+(p.outlet===1?'dealer':'previous stop')}}</small>
              <small v-if="focused===p.id">{{p.lat.toFixed(5)}}, {{p.lon.toFixed(5)}} · {{p.group}}</small><small>Show on map ↗</small></span></button>
          </div></div><div class="route-foot"><Route :size="15"/>Road distances between pins</div>
        </template>
        <template v-else><div class="route-head"><div class="map-heading"><Users :size="18"/><h2>Employees</h2><span class="count-pill">{{employees.length}}</span></div>
          <p>{{filtered.length}} check-ins · highest check-ins first</p></div>
          <div v-if="employees.length" class="route-scroll"><button v-for="e in employees" :key="e.id" class="map-employee" @click="selectEmployee(e.id)">
            <ProfileAvatar class="map-avatar" :telegram-id="e.id" :name="e.name"/><span class="employee-label"><strong>{{e.name}}</strong><small>{{e.last.region}} · {{e.last.dealer||'Unassigned'}} · <strong :style="{color: e.count < 18 ? '#dc2626' : '#008445', fontWeight: 700}">{{e.count}} Check In</strong></small></span>
            <span class="map-employee-end"><time>{{e.last.at.slice(11,16)}}</time><ChevronRight :size="13"/></span></button></div>
          <div v-else class="map-empty"><LocateFixed :size="26"/><strong>{{firstLoad&&loading?'Loading check-ins…':error?'Check-ins unavailable':'No matching check-ins'}}</strong><button v-if="hasFilters" class="map-back" @click="clear">Clear filters</button></div>
        </template>
      </div>
    </section>
  </section>
  <Teleport v-if="groupDetailOpen" to="body"><div class="dialog-overlay" @click.self="groupDetailOpen=false"><section class="dialog detail-modal" role="dialog" aria-modal="true" aria-labelledby="group-detail-title">
    <div class="dialog-head"><div><span class="dialog-context">{{num(totalGroupCount)}} Total · {{num(activeGroupCount)}} Active · {{num(Math.max(0,totalGroupCount-activeGroupCount))}} InActive · {{fromDate}} to {{toDate}}</span><h2 id="group-detail-title">Group Status Detail</h2></div>
      <div class="detail-head-actions">
        <select v-model="groupStatusFilter" aria-label="Filter group status" style="height:34px;border:1px solid var(--line);border-radius:7px;padding:0 10px;font-size:12px;background:#fff">
          <option value="All">All ({{num(totalGroupCount)}})</option>
          <option value="Active">Active ({{num(activeGroupCount)}})</option>
          <option value="InActive">InActive ({{num(Math.max(0,totalGroupCount-activeGroupCount))}})</option>
        </select>
        <label class="detail-search"><Search :size="14"/><input type="search" v-model="groupDetailSearch" placeholder="Search group or region..."></label>
        <button type="button" class="btn" @click="exportGroupDetailCsv"><Download :size="14"/>Export CSV</button>
        <button type="button" class="icon" aria-label="Close group detail" @click="groupDetailOpen=false"><X :size="18"/></button></div></div>
    <div class="detail-table-wrap"><table><thead><tr><th>#</th><th>Region</th><th>Group Name</th><th>SA Check In</th><th>Total Check In</th><th>Status</th></tr></thead>
      <tbody><tr v-for="(g,idx) in groupDetailRows" :key="g.id"><td>{{idx+1}}</td><td><strong>{{g.region}}</strong></td><td>{{g.name}}</td><td>{{num(g.saActive)}}</td><td>{{num(g.checkIns)}}</td><td><span class="badge" :style="g.status==='Active'?'background:#ecfdf5;color:#008445;border-color:#bbf7d0':'background:#fef2f2;color:#dc2626;border-color:#fecaca'"><i :style="g.status==='Active'?'background:#008445':'background:#dc2626'"/>{{g.status}}</span></td></tr>
        <tr v-if="!groupDetailRows.length"><td colspan="6" class="miss-empty">No groups match the selected filter.</td></tr></tbody></table></div>
  </section></div></Teleport>
  <Teleport v-if="checkInDetailOpen" to="body"><div class="dialog-overlay" @click.self="checkInDetailOpen=false"><section class="dialog detail-modal" role="dialog" aria-modal="true" aria-labelledby="checkin-detail-title">
    <div class="dialog-head"><div><span class="dialog-context">{{employee?employee.name:'All filtered employees'}} · {{fromDate}} to {{toDate}}</span><h2 id="checkin-detail-title">check in detail</h2></div>
      <div class="detail-head-actions"><label class="detail-search"><Search :size="14"/><input type="search" v-model="detailSearch" placeholder="Search group, outlet, name, location..."></label>
        <button type="button" class="btn" @click="exportCheckInDetailCsv"><Download :size="14"/>Export CSV</button>
        <button type="button" class="icon" aria-label="Close check in detail" @click="checkInDetailOpen=false"><X :size="18"/></button></div></div>
    <div class="detail-table-wrap"><table><thead><tr><th>Date</th><th>group</th><th>Outlet</th><th>name</th><th>latitude</th><th>longitude</th><th>isOutlet</th><th>province</th><th>district</th><th>commune</th><th>Distance</th></tr></thead>
      <tbody><tr v-for="p in detailRows" :key="p.id"><td>{{formatDetailDate(p.at)}}</td><td>{{p.group||'—'}}</td><td>{{detailOutletLabel(p)}}</td><td><strong>{{p.name||'—'}}</strong></td><td>{{p.lat!=null?Number(p.lat).toFixed(6):'—'}}</td><td>{{p.lon!=null?Number(p.lon).toFixed(6):'—'}}</td><td><span class="badge" :class="p.is_outlet?'teal':'gray'"><i/>{{p.is_outlet?'True':'False'}}</span></td><td>{{p.province||'—'}}</td><td>{{p.district||'—'}}</td><td>{{p.commune||'—'}}</td><td>{{km(detailDistanceKm(p))}}</td></tr>
        <tr v-if="!detailRows.length"><td colspan="11" class="miss-empty">No check-in detail rows for the selected filters.</td></tr></tbody></table></div>
  </section></div></Teleport>
  <dialog ref="dialog" class="dealer-dialog" @cancel="uploading&&$event.preventDefault()">
    <form @submit.prevent="upload"><div class="dialog-head"><h2>Upload dealer locations</h2><button type="button" class="icon" aria-label="Close upload" :disabled="uploading" @click="dialog.close()"><X :size="18"/></button></div>
      <p>Upload a CSV or Excel workbook with Region, Dealer, Latitude, and Longitude. Matching region and dealer codes update the existing origin.</p>
      <button type="button" class="map-back" @click="template"><Download :size="14"/>Download CSV template</button>
      <label>Dealer location file<input type="file" accept=".csv,.xlsx" required @change="file=$event.target.files[0];uploadError=''"></label>
      <div v-if="uploadError" class="error-text" role="alert">{{uploadError}}</div>
      <div class="dialog-actions"><button type="button" class="btn" :disabled="uploading" @click="dialog.close()">Cancel</button><button class="primary" :disabled="!file||uploading"><Upload :size="15"/>{{uploading?'Importing…':'Import locations'}}</button></div>
    </form>
  </dialog>
</template>
