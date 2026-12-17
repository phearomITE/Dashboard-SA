<script setup>
import {onMounted,onUnmounted,ref,watch} from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {Crosshair,Layers3,Minus,Plus} from 'lucide-vue-next'
import {useWorkspace} from './workspace'
import brandLogo from './assets/chip-mong-foodbev.png'
import {matchesAreaScope} from './map-area-scope'

const props=defineProps({events:{type:Array,required:true},origins:{type:Array,required:true},roadRoutes:{type:Object,default:()=>({})},areaFilters:{type:Object,default:()=>({})},selected:String,fitKey:String,focused:Number})
const emit=defineEmits(['select','focus'])
const {request}=useWorkspace()
const element=ref(null),mapType=ref('satellite'),areaError=ref(false),tileError=ref(false),showDealers=ref(true),showBoundary=ref(false),showBoundary516=ref(true)
let map,geometry,labels,points,dealersLayer,road,satellite,observer,revision=0,viewportKey='',countryAreas
let calculatedRoads=true
let areasPromise,viewportRevision=0
async function loadAreas(){
  if(countryAreas)return countryAreas
  try{
    areasPromise||=request('live-map/areas')
    countryAreas=await areasPromise
    return countryAreas
  }catch(error){areasPromise=null;throw error}
}
const cambodia=[[10.35,102.32],[14.69,107.64]]
const inCambodia=p=>Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lon))&&p.lat>=10.2&&p.lat<=14.8&&p.lon>=102.2&&p.lon<=107.8
const fills=['#b8860b','#c87d1a','#a64b2a','#9c6f18','#c05828','#8f7a1e','#b5432a','#d19a24']
const gradeFills={'A+':'#15803d',A:'#16a34a',B:'#65a30d',C:'#ca8a04',D:'#d97706',E:'#dc2626',F:'#991b1b'}
function pinIcon(value,origin=false,active=false,wrongPlan=false){
  const badge=document.createElement('span')
  badge.className='map-stop'+(origin?' depot':'')+(active?' focused':'')
  if(wrongPlan&&!origin){badge.style.background='#dc2626';badge.style.borderColor='#fff'}
  badge.textContent=String(value)
  return L.divIcon({className:'route-marker',html:badge,iconSize:[28,28],iconAnchor:[14,14]})
}
function plainLabel(text){const el=document.createElement('span');el.textContent=text;return el}
function formatDistanceKm(kmValue){
  if(kmValue==null||!Number.isFinite(Number(kmValue)))return ''
  return Number(kmValue).toLocaleString(undefined,{minimumFractionDigits:1,maximumFractionDigits:2})+' km'
}
function dealerIcon(){
  const image=document.createElement('img');image.src=brandLogo;image.alt='Dealer location'
  const badge=document.createElement('span');badge.className='dealer-logo-pin';badge.append(image)
  return L.divIcon({className:'dealer-logo-marker',html:badge,iconSize:[34,34],iconAnchor:[17,17]})
}
function repaint(){
  if(!map)return
  points.clearLayers();dealersLayer.clearLayers()
  for(const origin of props.origins){
    if(!inCambodia(origin))continue
    const coord=[origin.lat,origin.lon]
    if(showDealers.value)L.marker(coord,{icon:dealerIcon(),title:'Dealer '+origin.dealer})
      .bindTooltip(plainLabel('Dealer · '+origin.region+' / '+origin.dealer)).addTo(dealersLayer)
  }
  if(props.selected&&!calculatedRoads){
    const groups=new Map()
    for(const stop of props.events.filter(inCambodia)){
      const key=JSON.stringify([stop.region,stop.dealer])
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(stop)
    }
    for(const stops of groups.values()){
      stops.sort((a,b)=>String(a.at).localeCompare(String(b.at))||Number(a.id)-Number(b.id))
      const first=stops[0]
      const origin=props.origins.find(o=>o.region===first.region&&o.dealer===first.dealer&&inCambodia(o))
      const locations=origin?[origin,...stops]:stops
      for(let i=1;i<locations.length;i++){
        L.polyline([[locations[i-1].lat,locations[i-1].lon],[locations[i].lat,locations[i].lon]],{color:'#17715a',weight:3,opacity:.9,dashArray:'6 5'})
          .bindTooltip(plainLabel('Connection between recorded locations')).addTo(points)
      }
    }
  }
  if(props.selected && calculatedRoads && props.roadRoutes){
    for(const rr of Object.values(props.roadRoutes)){
      const currentIds=new Set(props.events.map(p=>p.id))
      if(rr&&rr.available&&rr.source!=='estimated'&&rr.eventIds?.length&&rr.eventIds.every(id=>currentIds.has(id))&&Array.isArray(rr.coordinates)&&rr.coordinates.length>=2){
        L.polyline(rr.coordinates,{color:'#17715a',weight:3.5,opacity:.92,dashArray:rr.source==='estimated'?'7 6':null,interactive:false}).addTo(points)
        // Routing engines snap GPS positions to nearby roads. Show that gap explicitly.
        for(const stop of props.events.filter(p=>rr.eventIds.includes(p.id)&&inCambodia(p))){
          const gps=L.latLng(Number(stop.lat),Number(stop.lon))
          const pixel=map.latLngToLayerPoint(gps)
          let nearest=null,distance=Infinity
          for(let i=1;i<rr.coordinates.length;i++){
            const projected=L.LineUtil.closestPointOnSegment(pixel,map.latLngToLayerPoint(rr.coordinates[i-1]),map.latLngToLayerPoint(rr.coordinates[i]))
            const coord=map.layerPointToLatLng(projected)
            const metres=gps.distanceTo(coord)
            if(metres<distance){nearest=coord;distance=metres}
          }
          if(nearest&&distance>15){
            L.polyline([[gps.lat,gps.lng],nearest],{color:'#17715a',weight:2,opacity:.7,dashArray:'3 5'})
              .bindTooltip(plainLabel('Check-in GPS to calculated road')).addTo(points)
          }
        }
      }
    }
  }
  for(const p of props.events){
    if(!inCambodia(p))continue
    const coord=[p.lat,p.lon]
    const key=JSON.stringify([p.region,p.dealer])
    const rr=props.roadRoutes?.[key]
    const roadKm=rr&&rr.available&&rr.legByEventId?.[p.id]!=null?Number(rr.legByEventId[p.id]):null
    const distText=formatDistanceKm(roadKm)
    const distLabel=distText?' · Road Distance: '+distText:''
    const wpLabel=p.wrong_plan?' · ⚠️ Wrong Plan'+(p.planned_route?' (Plan: '+String(p.planned_route).slice(0,45)+')':''):''
    const tooltipLabel=p.name+' · Outlet '+p.outlet+' · '+p.at.slice(11,16)+distLabel+wpLabel
    const marker=props.selected
      ? L.marker(coord,{icon:pinIcon(p.outlet,false,props.focused===p.id,Boolean(p.wrong_plan)),title:tooltipLabel,zIndexOffset:props.focused===p.id?1000:0})
      : L.circleMarker(coord,{radius:6,color:'#fff',weight:2,fillColor:p.wrong_plan?'#dc2626':'#167758',fillOpacity:.94})
    marker.bindTooltip(plainLabel(tooltipLabel))
      .on('click',()=>{emit('select',p.employee_id);emit('focus',p.id)}).addTo(points)
  }
}
async function fit(){
  if(!map)return
  const run=++viewportRevision
  map.invalidateSize()
  const scoped=Boolean(props.areaFilters.region||props.areaFilters.dealer)
  if(scoped&&!props.selected){
    try{
      const data=await loadAreas()
      if(!map||run!==viewportRevision)return
      const features=data.features.filter(feature=>matchesAreaScope(feature.properties,props.areaFilters))
      const bounds=L.geoJSON({type:'FeatureCollection',features}).getBounds()
      if(bounds.isValid()){
        map.fitBounds(bounds,{padding:[32,32],maxZoom:15,animate:false})
        areas()
        return
      }
    }catch{if(!map||run!==viewportRevision)return}
  }
  const coords=props.selected||scoped?[...props.events,...props.origins].filter(inCambodia).map(p=>[p.lat,p.lon]):[]
  if(!coords.length){map.fitBounds(cambodia,{animate:false});return}
  map.fitBounds(L.latLngBounds(coords),{padding:[42,42],maxZoom:15,animate:false})
}
async function areas(){
  if(!map||(!showBoundary.value&&!showBoundary516.value&&mapType.value!=='area'))return
  const run=++revision
  try{
    const allAreas=await loadAreas()
    const isAreaMode=mapType.value==='area'
    const only516=!showBoundary.value&&showBoundary516.value&&!isAreaMode
    const data={type:'FeatureCollection',features:allAreas.features.filter(feature=>(!only516||feature.properties?.p516===1)&&matchesAreaScope(feature.properties,props.areaFilters))}
    if(run!==revision || !map)return
    geometry.clearLayers();labels.clearLayers();areaError.value=false
    L.geoJSON(data,{
      pane:'boundaries',
      style:f=>{
        const pr=f.properties||{}
        const fill=pr.p516&&pr.grade&&gradeFills[pr.grade]?gradeFills[pr.grade]:fills[Number(String(pr.code||'0').slice(-2))%fills.length]
        return {
          color:isAreaMode?'#fff':'#1f2937',
          weight:isAreaMode?1.2:0.7,
          opacity:isAreaMode?.92:.7,
          fillOpacity:isAreaMode?.85:.42,
          fillColor:fill,
        }
      },
      onEachFeature:(feat,lyr)=>{
        const pr=feat.properties||{}
        const title=document.createElement('div')
        const name=document.createElement('strong');name.textContent=(pr.name||pr.commune||'')+(pr.grade?' (Grade '+pr.grade+')':'')
        title.append(name)
        const details=document.createElement('div');details.textContent=[pr.district,pr.province,pr.dealer?'Dealer: '+pr.dealer:''].filter(Boolean).join(' · ')
        title.append(details)
        lyr.bindTooltip(title,{sticky:true})
        lyr.bindPopup(title.cloneNode(true))
      }
    }).addTo(geometry)
    if(isAreaMode||map.getZoom()>=9||((props.areaFilters.region||props.areaFilters.dealer)&&map.getZoom()>=8)){
      const bounds=map.getBounds(),placed=[]
      for(const feature of data.features){
        const {center,name,district,province}=feature.properties
        if(!Array.isArray(center)||center.length<2)continue
        const coord=[center[1],center[0]], pixel=map.latLngToContainerPoint(coord)
        if(!bounds.contains(coord)||placed.some(p=>Math.abs(p.x-pixel.x)<140 && Math.abs(p.y-pixel.y)<44))continue
        placed.push(pixel)
        const label=document.createElement('div')
        const commune=document.createElement('strong');commune.textContent=name||''
        const detail=document.createElement('small');detail.textContent=[district?'District: '+district:'',province].filter(Boolean).join(' · ')
        label.append(commune,detail)
        L.marker(coord,{pane:'boundaryLabels',interactive:false,keyboard:false,icon:L.divIcon({className:'map-area-name',html:label,iconSize:[140,40],iconAnchor:[70,20]})}).addTo(labels)
      }
    }
  }catch{if(run===revision)areaError.value=true}
}
function syncBoundaryLayer(){
  if(!map)return
  if(showBoundary.value||showBoundary516.value||mapType.value==='area'){
    if(!map.hasLayer(geometry))geometry.addTo(map)
    if(!map.hasLayer(labels))labels.addTo(map)
    areas()
  }else{
    map.removeLayer(geometry);map.removeLayer(labels)
  }
}
function basemap(type){
  mapType.value=type;tileError.value=false
  map.removeLayer(geometry);map.removeLayer(labels);map.removeLayer(road);map.removeLayer(satellite)
  if(type==='street')road.addTo(map)
  else if(type==='satellite')satellite.addTo(map)
  else{labels.addTo(map)}
  syncBoundaryLayer()
}
onMounted(()=>{
  map=L.map(element.value,{zoomControl:false,minZoom:5,maxZoom:19,scrollWheelZoom:true,preferCanvas:true,attributionControl:false})
  map.createPane('boundaries').style.zIndex=210
  map.createPane('boundaryLabels').style.zIndex=230
  geometry=L.layerGroup();labels=L.layerGroup();points=L.layerGroup().addTo(map);dealersLayer=L.layerGroup().addTo(map)
  road=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,referrerPolicy:'strict-origin-when-cross-origin'})
  road.on('tileerror',()=>{tileError.value=true})
  satellite=L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxZoom:19,referrerPolicy:'strict-origin-when-cross-origin'})
  satellite.on('tileerror',()=>{tileError.value=true})
  satellite.addTo(map);fit();map.on('moveend',areas);repaint();syncBoundaryLayer()
  const routeControl=L.control({position:'bottomleft'})
  routeControl.onAdd=()=>{
    const box=L.DomUtil.create('div','map-route-control')
    const select=document.createElement('select')
    select.setAttribute('aria-label','Route display')
    for(const [value,label] of [['roads','Calculated roads'],['connections','Check-in connections']]){
      const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option)
    }
    select.addEventListener('change',()=>{calculatedRoads=select.value==='roads';repaint()})
    box.append(select);L.DomEvent.disableClickPropagation(box);L.DomEvent.disableScrollPropagation(box)
    return box
  }
  routeControl.addTo(map)
  observer=new ResizeObserver(()=>{map?.invalidateSize();if(map&&!props.selected)fit()});observer.observe(element.value)
})
watch(()=>[props.events,props.origins,props.roadRoutes,props.selected,props.focused],repaint)
watch(showDealers,repaint)
watch(showBoundary,syncBoundaryLayer)
watch(showBoundary516,syncBoundaryLayer)
watch(()=>props.fitKey,fit,{flush:'post'})
watch(()=>[props.areaFilters.region,props.areaFilters.dealer],()=>{fit();syncBoundaryLayer()},{flush:'post'})
watch(()=>props.focused,id=>{const p=props.events.find(r=>r.id===id);if(p && map)map.setView([p.lat,p.lon],Math.max(map.getZoom(),14),{animate:false})})
onUnmounted(()=>{revision++;viewportRevision++;observer?.disconnect();map?.remove();map=null})
</script>
<template><div class="field-map">
  <div ref="element" class="map-canvas" role="region" aria-label="Interactive employee check-in map"></div>
  <div class="map-style-control" role="group" aria-label="Map type"><Layers3 :size="15"/><button v-for="type in ['street','satellite','area']" :key="type" :aria-pressed="mapType===type" :class="{active:mapType===type}" @click="basemap(type)">{{type==='area'?'Areas':type[0].toUpperCase()+type.slice(1)}}</button><label><input type="checkbox" v-model="showDealers">Dealers</label><label><input type="checkbox" v-model="showBoundary">Boundary</label><label><input type="checkbox" v-model="showBoundary516">Boundary 516</label></div>
  <div class="map-controls"><button aria-label="Zoom in" @click="map.zoomIn()"><Plus/></button><button aria-label="Zoom out" @click="map.zoomOut()"><Minus/></button><button aria-label="Fit visible locations" @click="fit"><Crosshair/></button></div>
  <div v-if="areaError&&mapType==='area'" class="map-error"><button @click="areas">Reload area boundaries</button></div>
  <div v-if="mapType!=='area'&&tileError" class="map-error"><button @click="basemap('area')">Map tiles unavailable · Show areas</button></div>
  <div class="map-credit"><a v-if="mapType==='street'" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a><a v-else-if="mapType==='satellite'" href="https://www.esri.com/" target="_blank" rel="noreferrer">Esri World Imagery</a><a v-else href="https://data.humdata.org/dataset/cod-ab-khm" target="_blank" rel="noreferrer">Cambodia DoG · OCHA, 2018</a></div>
</div></template>
