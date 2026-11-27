<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Download, FileSpreadsheet, RefreshCw, Search } from 'lucide-vue-next'
import { num, useWorkspace } from './workspace'
import './report-daily.css'

const { s, request } = useWorkspace()
const today = ref(s.data.now.slice(0, 10))
const fromDate = ref(today.value)
const toDate = ref(today.value)
const regionFilter = ref('')
const dealerFilter = ref('')
const search = ref('')
const subPage = ref('outlet') // 'outlet' = Performance Outlet | 'product' = Performance Product
const viewMode = ref('all')
const productViewMode = ref('all') // 'all' | 'outlet' | 'commune'

const payload = ref(null)
const productPayload = ref(null)
const loading = ref(false)
const error = ref('')

const skus = computed(() => payload.value?.skus || [])
const allRegions = computed(() => payload.value?.regions || [])
const allDealers = computed(() => payload.value?.dealers || [])
const allIndividuals = computed(() => payload.value?.individuals || [])

const perfProducts = computed(() => productPayload.value?.products || [])
const allCountOutlets = computed(() => productPayload.value?.count_outlets || [])
const allByCommune = computed(() => productPayload.value?.by_commune || [])

const filteredCountOutlets = computed(() => {
  const term = search.value.trim().toLowerCase()
  return allCountOutlets.value.filter(r => {
    if (regionFilter.value && r.region !== regionFilter.value) return false
    if (dealerFilter.value && r.dealer !== dealerFilter.value) return false
    if (
      term &&
      !`${r.region} ${r.dealer} ${r.telegram_id} ${r.sa_name} ${r.sa_id} ${r.sales_type} ${r.district} ${r.commune}`
        .toLowerCase()
        .includes(term)
    ) {
      return false
    }
    return true
  })
})

const filteredByCommune = computed(() => {
  const term = search.value.trim().toLowerCase()
  return allByCommune.value.filter(r => {
    if (regionFilter.value && r.region !== regionFilter.value) return false
    if (dealerFilter.value && r.dealer !== dealerFilter.value) return false
    if (
      term &&
      !`${r.region} ${r.dealer} ${r.province} ${r.district} ${r.commune} ${r.selling_date}`
        .toLowerCase()
        .includes(term)
    ) {
      return false
    }
    return true
  })
})

function summarizeProductRows(rows) {
  const prods = Object.fromEntries(perfProducts.value.map(p => [p, 0]))
  let po = 0
  let tot = 0
  for (const r of rows) {
    po += Number(r.purchase_outlet || 0)
    tot += Number(r.total || 0)
    for (const p of perfProducts.value) {
      prods[p] += Number(r.products?.[p] || 0)
    }
  }
  const clean = v => {
    const rounded = Math.round(v * 100) / 100
    return Number.isInteger(rounded) ? rounded : rounded
  }
  for (const p of perfProducts.value) prods[p] = clean(prods[p])
  return { purchase_outlet: clean(po), total: clean(tot), products: prods }
}

const countOutletsTotalRow = computed(() => {
  if (!regionFilter.value && !dealerFilter.value && !search.value.trim() && productPayload.value?.count_outlets_total) {
    return productPayload.value.count_outlets_total
  }
  return summarizeProductRows(filteredCountOutlets.value)
})

const byCommuneTotalRow = computed(() => {
  if (!regionFilter.value && !dealerFilter.value && !search.value.trim() && productPayload.value?.by_commune_total) {
    return productPayload.value.by_commune_total
  }
  return summarizeProductRows(filteredByCommune.value)
})

const uniqueCommunesCount = computed(() => {
  const seen = new Set()
  for (const r of filteredByCommune.value) {
    if (r.commune) seen.add(`${r.province || ''}|${r.district || ''}|${r.commune}`)
  }
  return seen.size
})

function fmtQty(v) {
  const n = Number(v || 0)
  if (!n) return '0'
  return Number.isInteger(n) ? num(n) : n.toFixed(1).replace(/\.0$/, '')
}

const dealerOptions = computed(() => {
  const list = allDealers.value
    .filter(r => !regionFilter.value || r.region === regionFilter.value)
    .map(r => r.dealer)
  return [...new Set(list)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
})

watch(regionFilter, () => {
  if (dealerFilter.value && !dealerOptions.value.includes(dealerFilter.value)) {
    dealerFilter.value = ''
  }
})

const filteredRegions = computed(() => {
  const term = search.value.trim().toLowerCase()
  return allRegions.value.filter(r => {
    if (regionFilter.value && r.region !== regionFilter.value) return false
    if (term && !r.region.toLowerCase().includes(term)) return false
    return true
  })
})

const filteredDealers = computed(() => {
  const term = search.value.trim().toLowerCase()
  return allDealers.value.filter(r => {
    if (regionFilter.value && r.region !== regionFilter.value) return false
    if (dealerFilter.value && r.dealer !== dealerFilter.value) return false
    if (term && !`${r.region} ${r.dealer}`.toLowerCase().includes(term)) return false
    return true
  })
})

const filteredIndividuals = computed(() => {
  const term = search.value.trim().toLowerCase()
  return allIndividuals.value.filter(r => {
    if (regionFilter.value && r.region !== regionFilter.value) return false
    if (dealerFilter.value && r.dealer !== dealerFilter.value) return false
    if (
      term &&
      !`${r.region} ${r.dealer} ${r.employee_id} ${r.name} ${r.position} ${r.status} ${r.telegram_id}`
        .toLowerCase()
        .includes(term)
    ) {
      return false
    }
    return true
  })
})

function summarize(rows, label) {
  const out = {
    region: label,
    dealer: '',
    total_all_sa: 0,
    sa: 0,
    sa_ws: 0,
    commando: 0,
    sa_leader: 0,
    al: 0,
    active: 0,
    district: 0,
    commune: 0,
    outlets_visit: 0,
    avg_outlets_visit: 0,
    skus: Object.fromEntries(skus.value.map(k => [k, 0])),
  }
  for (const r of rows) {
    out.total_all_sa += r.total_all_sa ?? ((r.sa || 0) + (r.sa_ws || 0) + (r.commando || 0) + (r.sa_leader || 0))
    out.sa += r.sa || 0
    out.sa_ws += r.sa_ws || 0
    out.commando += r.commando || 0
    out.sa_leader += r.sa_leader || 0
    out.al += r.al || 0
    out.active += r.active || 0
    out.district += r.district || 0
    out.commune += r.commune || 0
    out.outlets_visit += r.outlets_visit || 0
    out.avg_outlets_visit += Math.round(r.avg_outlets_visit || 0)
    for (const k of skus.value) {
      out.skus[k] += r.skus?.[k] || 0
    }
  }
  if (payload.value?.auto_al) {
    out.al = Math.max(0, out.total_all_sa - out.active)
  }
  return out
}

const regionTotalRow = computed(() => {
  if (!regionFilter.value && !search.value.trim() && payload.value?.regions_total) {
    return payload.value.regions_total
  }
  return summarize(filteredRegions.value, 'Grand Total')
})

const dealerTotalRow = computed(() => {
  if (!regionFilter.value && !dealerFilter.value && !search.value.trim() && payload.value?.dealers_total) {
    return payload.value.dealers_total
  }
  return summarize(filteredDealers.value, 'Grand Total')
})

const individualTotalRow = computed(() => {
  if (!regionFilter.value && !dealerFilter.value && !search.value.trim() && payload.value?.individuals_total) {
    return payload.value.individuals_total
  }
  const rows = filteredIndividuals.value
  const out = {
    name: `${rows.length} SA`,
    status: `${rows.filter(r => r.status === 'Active').length} Active`,
    district: rows.reduce((a, r) => a + (r.district || 0), 0),
    commune: rows.reduce((a, r) => a + (r.commune || 0), 0),
    outlets_visit: rows.reduce((a, r) => a + (r.outlets_visit || 0), 0),
    total_sku: rows.reduce((a, r) => a + (r.total_sku || 0), 0),
    skus: Object.fromEntries(skus.value.map(k => [k, 0])),
  }
  for (const r of rows) {
    for (const k of skus.value) out.skus[k] += r.skus?.[k] || 0
  }
  return out
})

const kpiSource = computed(() => (dealerFilter.value ? dealerTotalRow.value : regionTotalRow.value))
const totalTeam = computed(() => {
  const t = kpiSource.value
  return (t.sa || 0) + (t.sa_ws || 0) + (t.commando || 0) + (t.sa_leader || 0)
})
const totalSkuExecutions = computed(() =>
  skus.value.reduce((sum, k) => sum + (kpiSource.value.skus?.[k] || 0), 0),
)

const metricFields = ['total_all_sa', 'sa', 'sa_ws', 'commando', 'sa_leader', 'al', 'active', 'district', 'commune', 'outlets_visit', 'avg_outlets_visit']

function computeMaxes(rows) {
  const maxes = {}
  const teamFields = ['total_all_sa', 'sa', 'sa_ws', 'commando', 'sa_leader', 'al', 'active']
  const locFields = ['district', 'commune']
  const teamMax = Math.max(1, ...rows.flatMap(r => teamFields.map(f => Number(r[f] || 0))))
  const locMax = Math.max(1, ...rows.flatMap(r => locFields.map(f => Number(r[f] || 0))))
  const skuMax = Math.max(1, ...rows.flatMap(r => skus.value.map(k => Number(r.skus?.[k] || 0))))
  for (const f of teamFields) maxes[f] = teamMax
  for (const f of locFields) maxes[f] = locMax
  maxes.outlets_visit = Math.max(1, ...rows.map(r => Number(r.outlets_visit || 0)))
  maxes.avg_outlets_visit = Math.max(1, ...rows.map(r => Number(r.avg_outlets_visit || 0)))
  for (const k of skus.value) maxes['sku:' + k] = skuMax
  return maxes
}

const regionMaxes = computed(() => computeMaxes(filteredRegions.value))
const dealerMaxes = computed(() => computeMaxes(filteredDealers.value))
const individualMaxes = computed(() => {
  const rows = filteredIndividuals.value
  const maxes = {
    district: Math.max(1, ...rows.map(r => Number(r.district || 0))),
    commune: Math.max(1, ...rows.map(r => Number(r.commune || 0))),
    outlets_visit: Math.max(1, ...rows.map(r => Number(r.outlets_visit || 0))),
    total_sku: Math.max(1, ...rows.map(r => Number(r.total_sku || 0))),
  }
  const skuMax = Math.max(1, ...rows.flatMap(r => skus.value.map(k => Number(r.skus?.[k] || 0))))
  for (const k of skus.value) maxes['sku:' + k] = skuMax
  return maxes
})

function barWidth(value, maxVal) {
  const n = Number(value || 0)
  if (n <= 0 || !maxVal) return '0%'
  const pct = Math.min(100, Math.max(6, (n / maxVal) * 92))
  return `${pct.toFixed(1)}%`
}

function fmtAvg(value) {
  return String(Math.round(Number(value || 0)))
}

let serial = 0
let timer = null

async function load() {
  const run = ++serial
  const f = fromDate.value
  const t = toDate.value
  if (!f || !t || f > t) {
    error.value = 'Choose a valid From Date and To Date.'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const qs = new URLSearchParams({ from_date: f, to_date: t })
    if (subPage.value === 'product') {
      const [outletRes, prodRes] = await Promise.all([
        payload.value && payload.value.from_date === f && payload.value.to_date === t
          ? Promise.resolve(payload.value)
          : request('report-daily?' + qs),
        request('report-daily/products?' + qs),
      ])
      if (run !== serial) return
      payload.value = outletRes
      productPayload.value = prodRes
    } else {
      const data = await request('report-daily?' + qs)
      if (run !== serial) return
      const current = data.now.slice(0, 10)
      const followToday = f === today.value && t === today.value
      today.value = current
      if (followToday && t !== current) {
        fromDate.value = current
        toDate.value = current
        return
      }
      payload.value = data
    }
  } catch (e) {
    if (run === serial) error.value = e.message || 'Failed to load daily report.'
  } finally {
    if (run === serial) loading.value = false
  }
}

watch(subPage, () => {
  load()
})

watch([fromDate, toDate], () => {
  if (fromDate.value && toDate.value && fromDate.value > toDate.value) {
    fromDate.value = toDate.value
  }
  load()
})

function poll() {
  if (!document.hidden && toDate.value === today.value && !loading.value) {
    load()
  }
}

onMounted(() => {
  load()
  timer = setInterval(poll, 30000)
  document.addEventListener('visibilitychange', poll)
})

onUnmounted(() => {
  serial++
  clearInterval(timer)
  document.removeEventListener('visibilitychange', poll)
})

function exportExcel() {
  const qs = new URLSearchParams({ from_date: fromDate.value, to_date: toDate.value }).toString()
  if (subPage.value === 'product') {
    window.open(`/api/report-daily/products/export?${qs}`, '_blank')
    return
  }
  window.open(`/api/report-daily/export?${qs}`, '_blank')
}

function exportCsv() {
  const dateText = fromDate.value === toDate.value ? fromDate.value : `${fromDate.value} to ${toDate.value}`
  if (subPage.value === 'product') {
    const prods = perfProducts.value
    const lines = [
      ['Daily Report Count Outlet'],
      [`Date: ${dateText}`],
      ['No', 'Region', 'Dealer', 'SA TELEGRAM ID', 'SA Name', 'SA ID', 'Selling Date', 'Sales Type', 'District', 'Commune', 'Purchase Outlet', ...prods, 'Total'],
      ...filteredCountOutlets.value.map((r, i) => [
        i + 1, r.region, r.dealer, r.telegram_id, r.sa_name, r.sa_id, r.selling_date, r.sales_type,
        r.district, r.commune, r.purchase_outlet,
        ...prods.map(p => r.products?.[p] || 0), r.total,
      ]),
      ['Grand Total', '', '', '', '', '', '', '', '', '', countOutletsTotalRow.value.purchase_outlet, ...prods.map(p => countOutletsTotalRow.value.products?.[p] || 0), countOutletsTotalRow.value.total],
      [],
      ['Daily Report By Commune'],
      [`Date: ${dateText}`, `Communes: ${uniqueCommunesCount.value} / 1,651`],
      ['No', 'Region', 'Dealer', 'Province', 'District', 'Commune', 'Selling Date', 'Purchase Outlet', ...prods, 'Total'],
      ...filteredByCommune.value.map((r, i) => [
        i + 1, r.region, r.dealer, r.province, r.district, r.commune, r.selling_date, r.purchase_outlet,
        ...prods.map(p => r.products?.[p] || 0), r.total,
      ]),
      ['Grand Total', '', '', '', '', `${uniqueCommunesCount.value} / 1,651`, '', byCommuneTotalRow.value.purchase_outlet, ...prods.map(p => byCommuneTotalRow.value.products?.[p] || 0), byCommuneTotalRow.value.total],
    ]
    const csv = '\uFEFF' + lines.map(row => row.map(v => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `performance-product-${fromDate.value}-to-${toDate.value}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return
  }
  const header = ['REGION', 'DEALER', 'Total All SA', 'SA', 'SA WS', 'Commando', 'SA Leader', 'AL', 'Active', 'District', 'Commune', '# Outlets Visit Based on Report', 'Average # of Outlets Visit', ...skus.value]
  const toRow = (r, withDealer) => [
    r.region,
    withDealer ? (r.dealer || '') : '',
    r.total_all_sa ?? ((r.sa || 0) + (r.sa_ws || 0) + (r.commando || 0) + (r.sa_leader || 0)),
    r.sa, r.sa_ws, r.commando, r.sa_leader, r.al, r.active,
    r.district, r.commune, r.outlets_visit, r.avg_outlets_visit,
    ...skus.value.map(k => r.skus?.[k] || 0),
  ]
  const lines = [
    ['Region: R1 to R8'],
    [`Date: ${dateText}`],
    [`#Dealer: ${payload.value?.dealer_count || 65}`],
    ['Daily Sales Report'],
    header,
    ...filteredRegions.value.map(r => toRow(r, false)),
    toRow(regionTotalRow.value, false),
    [],
    ['Daily Sales Report by Dealer'],
    header,
    ...filteredDealers.value.map(r => toRow(r, true)),
    toRow(dealerTotalRow.value, true),
    [],
    ['Performance By Individual SA (ALL)'],
    ['REGION', 'DEALER', 'EMP ID', 'SA NAME', 'POSITION', 'STATUS', 'District', 'Commune', '# Outlets Visit', 'Total SKU', ...skus.value],
    ...filteredIndividuals.value.map(r => [
      r.region, r.dealer, r.employee_id || '', r.name, r.position, r.status,
      r.district, r.commune, r.outlets_visit, r.total_sku,
      ...skus.value.map(k => r.skus?.[k] || 0),
    ]),
    [
      'Grand Total', '', '', individualTotalRow.value.name, '', individualTotalRow.value.status,
      individualTotalRow.value.district, individualTotalRow.value.commune,
      individualTotalRow.value.outlets_visit, individualTotalRow.value.total_sku,
      ...skus.value.map(k => individualTotalRow.value.skus?.[k] || 0),
    ],
  ]
  const csv = '\uFEFF' + lines.map(row => row.map(v => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `daily-sales-report-${fromDate.value}-to-${toDate.value}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <section class="report-daily-section">
    <!-- Top-Level 2 Sub-Page Switcher -->
    <div class="rd-subpage-bar" role="tablist" aria-label="Report Daily sub-pages" style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
      <button type="button" class="btn" :class="{ primary: subPage === 'outlet' }" @click="subPage = 'outlet'">Performance Outlet</button>
      <button type="button" class="btn" :class="{ primary: subPage === 'product' }" @click="subPage = 'product'">Performance Product</button>
    </div>

    <div class="rd-filter-panel panel">
      <div class="rd-filter-row">
        <label class="rd-field">From Date
          <input type="date" v-model="fromDate" :max="toDate || today">
        </label>
        <label class="rd-field">To Date
          <input type="date" v-model="toDate" :min="fromDate" :max="today">
        </label>
        <label class="rd-field">Region
          <select v-model="regionFilter">
            <option value="">All regions (R1–R8)</option>
            <option v-for="r in allRegions" :key="r.region" :value="r.region">{{ r.region }}</option>
          </select>
        </label>
        <label class="rd-field">Dealer
          <select v-model="dealerFilter">
            <option value="">All dealers ({{ dealerOptions.length }})</option>
            <option v-for="d in dealerOptions" :key="d" :value="d">{{ d }}</option>
          </select>
        </label>
        <label class="rd-field">Search
          <span class="rd-search-wrap">
            <Search :size="14" />
            <input type="search" v-model="search" placeholder="Region, dealer, or SA name...">
          </span>
        </label>

        <div class="rd-actions">
          <div v-if="subPage === 'outlet'" class="rd-tabs" role="tablist" aria-label="Report view">
            <button type="button" :class="{ active: viewMode === 'all' }" @click="viewMode = 'all'">All</button>
            <button type="button" :class="{ active: viewMode === 'region' }" @click="viewMode = 'region'">By Region</button>
            <button type="button" :class="{ active: viewMode === 'dealer' }" @click="viewMode = 'dealer'">By Dealer</button>
            <button type="button" :class="{ active: viewMode === 'individual' }" @click="viewMode = 'individual'">By Individual SA</button>
          </div>
          <div v-else class="rd-tabs" role="tablist" aria-label="Product report view">
            <button type="button" :class="{ active: productViewMode === 'all' }" @click="productViewMode = 'all'">All</button>
            <button type="button" :class="{ active: productViewMode === 'outlet' }" @click="productViewMode = 'outlet'">Count Outlet</button>
            <button type="button" :class="{ active: productViewMode === 'commune' }" @click="productViewMode = 'commune'">By Commune</button>
          </div>
          <span v-if="fromDate === today && toDate === today" class="map-live"><i />Live · 30s</span>
          <span v-else class="map-historical">Historical</span>
          <button type="button" class="icon" aria-label="Refresh daily report" :disabled="loading" @click="load()">
            <RefreshCw :size="15" :class="{ spin: loading }" />
          </button>
          <button type="button" class="btn" @click="exportCsv"><Download :size="14" />CSV</button>
          <button type="button" class="primary" @click="exportExcel"><FileSpreadsheet :size="14" />Export Excel</button>
        </div>
      </div>
    </div>

    <div class="rd-kpi-grid">
      <div class="rd-kpi">
        <span class="rd-kpi-label">Sales Team</span>
        <strong class="rd-kpi-value">{{ num(totalTeam) }}</strong>
        <span class="rd-kpi-sub">SA {{ num(kpiSource.sa) }} · WS {{ num(kpiSource.sa_ws) }} · CMD {{ num(kpiSource.commando) }} · TL {{ num(kpiSource.sa_leader) }}</span>
      </div>
      <div class="rd-kpi">
        <span class="rd-kpi-label">Active SA</span>
        <strong class="rd-kpi-value">{{ num(kpiSource.active) }} <small style="font-size:13px;color:#64748b">/ {{ num(totalTeam) }}</small></strong>
        <span class="rd-kpi-sub">{{ totalTeam ? Math.round((kpiSource.active / totalTeam) * 100) : 0 }}% checked in</span>
      </div>
      <div class="rd-kpi">
        <span class="rd-kpi-label">Annual Leave (AL)</span>
        <strong class="rd-kpi-value">{{ num(kpiSource.al) }}</strong>
        <span class="rd-kpi-sub">{{ payload?.auto_al ? 'Auto AL (after 16:00 · inactive SA)' : 'On approved leave (auto at 16:00)' }}</span>
      </div>
      <div class="rd-kpi">
        <span class="rd-kpi-label">Visit Coverage</span>
        <strong class="rd-kpi-value">{{ num(kpiSource.district) }} <small style="font-size:13px;color:#64748b">Dist</small></strong>
        <span class="rd-kpi-sub">{{ num(kpiSource.commune) }} Communes visited</span>
      </div>
      <div class="rd-kpi">
        <span class="rd-kpi-label"># Outlets Visit</span>
        <strong class="rd-kpi-value">{{ num(kpiSource.outlets_visit) }}</strong>
        <span class="rd-kpi-sub">Avg {{ fmtAvg(kpiSource.avg_outlets_visit) }} outlets / Active SA</span>
      </div>
      <div class="rd-kpi">
        <span class="rd-kpi-label">SKU Executions</span>
        <strong class="rd-kpi-value">{{ num(totalSkuExecutions) }}</strong>
        <span class="rd-kpi-sub">Across {{ skus.length }} SKUs · {{ payload?.dealer_count || 65 }} Dealers</span>
      </div>
    </div>

    <div v-if="error" class="error-banner" role="alert">{{ error }} <button @click="load()">Retry</button></div>

    <!-- Table 1: Daily Sales Report (By Region) -->
    <section v-if="subPage === 'outlet' && (viewMode === 'all' || viewMode === 'region')" class="panel rd-card">
      <div class="rd-card-head">
        <div class="rd-card-title">
          <h2>Daily Sales Report</h2>
          <div class="rd-card-meta">
            <span>Region: R1 to R8</span>
            <span>Date: {{ fromDate === toDate ? fromDate : `${fromDate} to ${toDate}` }}</span>
            <span>#Dealer: {{ payload?.dealer_count || 65 }}</span>
          </div>
        </div>
      </div>
      <div class="rd-table-wrap">
        <table class="rd-table">
          <thead>
            <tr class="rd-h1">
              <th rowspan="3" class="sticky-col-1">REGION</th>
              <th colspan="7" class="rd-group-border">Sales Team</th>
              <th colspan="2" class="rd-group-border">Location</th>
              <th rowspan="3" class="rd-group-border"># Outlets Visit<br>Based on Report</th>
              <th rowspan="3">Average #<br>of Outlets Visit</th>
              <th :colspan="skus.length" class="rd-group-border">Execution Purchase outlet By SKU</th>
            </tr>
            <tr class="rd-h2">
              <th colspan="7" class="rd-group-border">Team Status</th>
              <th colspan="2" class="rd-group-border">Actual Visit Location</th>
              <th :colspan="skus.length" class="rd-group-border">SKU Breakdown</th>
            </tr>
            <tr class="rd-h3">
              <th class="rd-group-border">Total All SA</th>
              <th>SA</th>
              <th>SA WS</th>
              <th>Commando</th>
              <th>SA Leader</th>
              <th>AL</th>
              <th>Active</th>
              <th class="rd-group-border">District</th>
              <th>Commune</th>
              <th v-for="(sku, i) in skus" :key="sku" class="sku-col" :class="{ 'rd-group-border': i === 0 }">{{ sku }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in filteredRegions" :key="r.region">
              <td class="sticky-col-1">{{ r.region }}</td>
              <td v-for="(f, fi) in ['total_all_sa','sa','sa_ws','commando','sa_leader','al','active']" :key="f" class="rd-bar-cell" :class="{ 'rd-group-border': fi === 0 }">
                <span v-if="r[f] > 0" class="rd-bar-fill" :style="{ width: barWidth(r[f], regionMaxes[f]) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r[f] }">{{ num(r[f]) }}</span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.district > 0" class="rd-bar-fill" :style="{ width: barWidth(r.district, regionMaxes.district) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.district }">{{ num(r.district) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.commune > 0" class="rd-bar-fill" :style="{ width: barWidth(r.commune, regionMaxes.commune) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.commune }">{{ num(r.commune) }}</span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.outlets_visit > 0" class="rd-bar-fill" :style="{ width: barWidth(r.outlets_visit, regionMaxes.outlets_visit) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.outlets_visit }">{{ num(r.outlets_visit) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.avg_outlets_visit > 0" class="rd-bar-fill" :style="{ width: barWidth(r.avg_outlets_visit, regionMaxes.avg_outlets_visit) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.avg_outlets_visit }">{{ fmtAvg(r.avg_outlets_visit) }}</span>
              </td>
              <td v-for="(sku, si) in skus" :key="sku" class="rd-bar-cell" :class="{ 'rd-group-border': si === 0 }">
                <span v-if="(r.skus?.[sku] || 0) > 0" class="rd-bar-fill" :style="{ width: barWidth(r.skus?.[sku], regionMaxes['sku:' + sku]) }"></span>
                <span class="rd-bar-val" :class="{ zero: !(r.skus?.[sku] || 0) }">{{ num(r.skus?.[sku] || 0) }}</span>
              </td>
            </tr>
            <tr class="rd-total-row">
              <td class="sticky-col-1">Grand Total</td>
              <td class="rd-group-border">{{ num(regionTotalRow.total_all_sa) }}</td>
              <td>{{ num(regionTotalRow.sa) }}</td>
              <td>{{ num(regionTotalRow.sa_ws) }}</td>
              <td>{{ num(regionTotalRow.commando) }}</td>
              <td>{{ num(regionTotalRow.sa_leader) }}</td>
              <td>{{ num(regionTotalRow.al) }}</td>
              <td>{{ num(regionTotalRow.active) }}</td>
              <td class="rd-group-border">{{ num(regionTotalRow.district) }}</td>
              <td>{{ num(regionTotalRow.commune) }}</td>
              <td class="rd-group-border">{{ num(regionTotalRow.outlets_visit) }}</td>
              <td>{{ fmtAvg(regionTotalRow.avg_outlets_visit) }}</td>
              <td v-for="(sku, si) in skus" :key="sku" :class="{ 'rd-group-border': si === 0 }">{{ num(regionTotalRow.skus?.[sku] || 0) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Table 2: Daily Sales Report by Dealer -->
    <section v-if="subPage === 'outlet' && (viewMode === 'all' || viewMode === 'dealer')" class="panel rd-card">
      <div class="rd-card-head">
        <div class="rd-card-title">
          <h2>Daily Sales Report by Dealer</h2>
          <div class="rd-card-meta">
            <span>Showing {{ filteredDealers.length }} of {{ allDealers.length }} dealers</span>
            <span>Date: {{ fromDate === toDate ? fromDate : `${fromDate} to ${toDate}` }}</span>
          </div>
        </div>
      </div>
      <div class="rd-table-wrap">
        <table class="rd-table">
          <thead>
            <tr class="rd-h1">
              <th rowspan="3" class="sticky-col-1">REGION</th>
              <th rowspan="3" class="sticky-col-2">DEALER</th>
              <th colspan="7" class="rd-group-border">Sales Team</th>
              <th colspan="2" class="rd-group-border">Location</th>
              <th rowspan="3" class="rd-group-border"># Outlets Visit<br>Based on Report</th>
              <th rowspan="3">Average #<br>of Outlets Visit</th>
              <th :colspan="skus.length" class="rd-group-border">Execution Purchase outlet By SKU</th>
            </tr>
            <tr class="rd-h2">
              <th colspan="7" class="rd-group-border">Team Status</th>
              <th colspan="2" class="rd-group-border">Actual Visit Location</th>
              <th :colspan="skus.length" class="rd-group-border">SKU Breakdown</th>
            </tr>
            <tr class="rd-h3">
              <th class="rd-group-border">Total All SA</th>
              <th>SA</th>
              <th>SA WS</th>
              <th>Commando</th>
              <th>SA Leader</th>
              <th>AL</th>
              <th>Active</th>
              <th class="rd-group-border">District</th>
              <th>Commune</th>
              <th v-for="(sku, i) in skus" :key="sku" class="sku-col" :class="{ 'rd-group-border': i === 0 }">{{ sku }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in filteredDealers" :key="`${r.region}-${r.dealer}`">
              <td class="sticky-col-1">{{ r.region }}</td>
              <td class="sticky-col-2">{{ r.dealer }}</td>
              <td v-for="(f, fi) in ['total_all_sa','sa','sa_ws','commando','sa_leader','al','active']" :key="f" class="rd-bar-cell" :class="{ 'rd-group-border': fi === 0 }">
                <span v-if="r[f] > 0" class="rd-bar-fill" :style="{ width: barWidth(r[f], dealerMaxes[f]) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r[f] }">{{ num(r[f]) }}</span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.district > 0" class="rd-bar-fill" :style="{ width: barWidth(r.district, dealerMaxes.district) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.district }">{{ num(r.district) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.commune > 0" class="rd-bar-fill" :style="{ width: barWidth(r.commune, dealerMaxes.commune) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.commune }">{{ num(r.commune) }}</span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.outlets_visit > 0" class="rd-bar-fill" :style="{ width: barWidth(r.outlets_visit, dealerMaxes.outlets_visit) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.outlets_visit }">{{ num(r.outlets_visit) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.avg_outlets_visit > 0" class="rd-bar-fill" :style="{ width: barWidth(r.avg_outlets_visit, dealerMaxes.avg_outlets_visit) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.avg_outlets_visit }">{{ fmtAvg(r.avg_outlets_visit) }}</span>
              </td>
              <td v-for="(sku, si) in skus" :key="sku" class="rd-bar-cell" :class="{ 'rd-group-border': si === 0 }">
                <span v-if="(r.skus?.[sku] || 0) > 0" class="rd-bar-fill" :style="{ width: barWidth(r.skus?.[sku], dealerMaxes['sku:' + sku]) }"></span>
                <span class="rd-bar-val" :class="{ zero: !(r.skus?.[sku] || 0) }">{{ num(r.skus?.[sku] || 0) }}</span>
              </td>
            </tr>
            <tr class="rd-total-row">
              <td class="sticky-col-1">Grand Total</td>
              <td class="sticky-col-2"></td>
              <td class="rd-group-border">{{ num(dealerTotalRow.total_all_sa) }}</td>
              <td>{{ num(dealerTotalRow.sa) }}</td>
              <td>{{ num(dealerTotalRow.sa_ws) }}</td>
              <td>{{ num(dealerTotalRow.commando) }}</td>
              <td>{{ num(dealerTotalRow.sa_leader) }}</td>
              <td>{{ num(dealerTotalRow.al) }}</td>
              <td>{{ num(dealerTotalRow.active) }}</td>
              <td class="rd-group-border">{{ num(dealerTotalRow.district) }}</td>
              <td>{{ num(dealerTotalRow.commune) }}</td>
              <td class="rd-group-border">{{ num(dealerTotalRow.outlets_visit) }}</td>
              <td>{{ fmtAvg(dealerTotalRow.avg_outlets_visit) }}</td>
              <td v-for="(sku, si) in skus" :key="sku" :class="{ 'rd-group-border': si === 0 }">{{ num(dealerTotalRow.skus?.[sku] || 0) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Table 3: Performance By Individual SA (ALL) -->
    <section v-if="subPage === 'outlet' && (viewMode === 'all' || viewMode === 'individual')" class="panel rd-card">
      <div class="rd-card-head">
        <div class="rd-card-title">
          <h2>Performance By Individual SA (ALL)</h2>
          <div class="rd-card-meta">
            <span>Showing {{ filteredIndividuals.length }} of {{ allIndividuals.length }} SA · sorted by Outlets Visit (Z→A)</span>
            <span>Date: {{ fromDate === toDate ? fromDate : `${fromDate} to ${toDate}` }}</span>
          </div>
        </div>
      </div>
      <div class="rd-table-wrap">
        <table class="rd-table">
          <thead>
            <tr class="rd-h1">
              <th rowspan="3" class="sticky-col-1">#</th>
              <th rowspan="3">REGION</th>
              <th rowspan="3">DEALER</th>
              <th rowspan="3">EMP ID</th>
              <th rowspan="3">SA NAME</th>
              <th rowspan="3">POSITION</th>
              <th rowspan="3">STATUS</th>
              <th colspan="2" class="rd-group-border">Location</th>
              <th rowspan="3" class="rd-group-border"># Outlets Visit</th>
              <th rowspan="3">Total SKU</th>
              <th :colspan="skus.length" class="rd-group-border">Execution Purchase outlet By SKU</th>
            </tr>
            <tr class="rd-h2">
              <th colspan="2" class="rd-group-border">Actual Visit Location</th>
              <th :colspan="skus.length" class="rd-group-border">SKU Breakdown</th>
            </tr>
            <tr class="rd-h3">
              <th class="rd-group-border">District</th>
              <th>Commune</th>
              <th v-for="(sku, i) in skus" :key="sku" class="sku-col" :class="{ 'rd-group-border': i === 0 }">{{ sku }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, idx) in filteredIndividuals" :key="r.key">
              <td class="sticky-col-1">{{ idx + 1 }}</td>
              <td><strong>{{ r.region || '—' }}</strong></td>
              <td><strong>{{ r.dealer || '—' }}</strong></td>
              <td>{{ r.employee_id || '—' }}</td>
              <td style="text-align:left;white-space:nowrap;font-weight:600">{{ r.name }}</td>
              <td style="white-space:nowrap">{{ r.position }}</td>
              <td>
                <span class="badge" :class="r.status === 'Active' ? 'teal' : r.status === 'AL' ? 'amber' : 'gray'">
                  <i />{{ r.status }}
                </span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.district > 0" class="rd-bar-fill" :style="{ width: barWidth(r.district, individualMaxes.district) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.district }">{{ num(r.district) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.commune > 0" class="rd-bar-fill" :style="{ width: barWidth(r.commune, individualMaxes.commune) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.commune }">{{ num(r.commune) }}</span>
              </td>
              <td class="rd-bar-cell rd-group-border">
                <span v-if="r.outlets_visit > 0" class="rd-bar-fill" :style="{ width: barWidth(r.outlets_visit, individualMaxes.outlets_visit) }"></span>
                <span class="rd-bar-val" :style="{ color: r.outlets_visit >= 18 ? '#008445' : '#dc2626', fontWeight: 700 }">{{ num(r.outlets_visit) }}</span>
              </td>
              <td class="rd-bar-cell">
                <span v-if="r.total_sku > 0" class="rd-bar-fill" :style="{ width: barWidth(r.total_sku, individualMaxes.total_sku) }"></span>
                <span class="rd-bar-val" :class="{ zero: !r.total_sku }">{{ num(r.total_sku) }}</span>
              </td>
              <td v-for="(sku, si) in skus" :key="sku" class="rd-bar-cell" :class="{ 'rd-group-border': si === 0 }">
                <span v-if="(r.skus?.[sku] || 0) > 0" class="rd-bar-fill" :style="{ width: barWidth(r.skus?.[sku], individualMaxes['sku:' + sku]) }"></span>
                <span class="rd-bar-val" :class="{ zero: !(r.skus?.[sku] || 0) }">{{ num(r.skus?.[sku] || 0) }}</span>
              </td>
            </tr>
            <tr class="rd-total-row">
              <td class="sticky-col-1">Grand Total</td>
              <td></td>
              <td></td>
              <td></td>
              <td style="text-align:left">{{ individualTotalRow.name }}</td>
              <td></td>
              <td>{{ individualTotalRow.status }}</td>
              <td class="rd-group-border">{{ num(individualTotalRow.district) }}</td>
              <td>{{ num(individualTotalRow.commune) }}</td>
              <td class="rd-group-border">{{ num(individualTotalRow.outlets_visit) }}</td>
              <td>{{ num(individualTotalRow.total_sku) }}</td>
              <td v-for="(sku, si) in skus" :key="sku" :class="{ 'rd-group-border': si === 0 }">{{ num(individualTotalRow.skus?.[sku] || 0) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- SUB-PAGE 2: PERFORMANCE PRODUCT -->
    <!-- Product Table 1: Daily Report Count Outlet -->
    <section v-if="subPage === 'product' && (productViewMode === 'all' || productViewMode === 'outlet')" class="panel rd-card">
      <div class="rd-card-head">
        <div class="rd-card-title">
          <h2>Daily Report Count Outlet</h2>
          <div class="rd-card-meta">
            <span>Showing {{ filteredCountOutlets.length }} rows · Purchase Outlet = Cartons / 2 (1 Ctn = 0.5 · 2 Ctns = 1 · 4 Ctns = 2)</span>
            <span>Date: {{ fromDate === toDate ? fromDate : `${fromDate} to ${toDate}` }}</span>
          </div>
        </div>
      </div>
      <div class="rd-table-wrap">
        <table class="rd-table">
          <thead>
            <tr class="rd-h1">
              <th class="sticky-col-1">No</th>
              <th>Region</th>
              <th>Dealer</th>
              <th>SA TELEGRAM ID</th>
              <th>SA Name</th>
              <th>SA ID</th>
              <th>Selling Date</th>
              <th>Sales Type</th>
              <th>District</th>
              <th>Commune</th>
              <th class="rd-group-border">Purchase Outlet</th>
              <th v-for="(prod, pi) in perfProducts" :key="prod" class="sku-col" :class="{ 'rd-group-border': pi === 0 }">{{ prod }}</th>
              <th class="rd-group-border">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, idx) in filteredCountOutlets" :key="`${r.telegram_id}-${r.selling_date}-${r.sales_type}-${r.district}-${r.commune}-${idx}`">
              <td class="sticky-col-1">{{ idx + 1 }}</td>
              <td><strong>{{ r.region || '—' }}</strong></td>
              <td><strong>{{ r.dealer || '—' }}</strong></td>
              <td>{{ r.telegram_id || '—' }}</td>
              <td style="text-align:left;white-space:nowrap;font-weight:600">{{ r.sa_name }}</td>
              <td>{{ r.sa_id || '—' }}</td>
              <td style="white-space:nowrap">{{ r.selling_date }}</td>
              <td>{{ r.sales_type || 'RT' }}</td>
              <td style="text-align:left;white-space:nowrap">{{ r.district || '—' }}</td>
              <td style="text-align:left;white-space:nowrap">{{ r.commune || '—' }}</td>
              <td class="rd-group-border" style="font-weight:700;color:#008445">{{ fmtQty(r.purchase_outlet) }}</td>
              <td v-for="(prod, pi) in perfProducts" :key="prod" :class="{ 'rd-group-border': pi === 0 }">
                <span class="rd-bar-val" :class="{ zero: !(r.products?.[prod] || 0) }">{{ fmtQty(r.products?.[prod] || 0) }}</span>
              </td>
              <td class="rd-group-border" style="font-weight:700">{{ fmtQty(r.total) }}</td>
            </tr>
            <tr class="rd-total-row">
              <td class="sticky-col-1">Grand Total</td>
              <td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
              <td class="rd-group-border">{{ fmtQty(countOutletsTotalRow.purchase_outlet) }}</td>
              <td v-for="(prod, pi) in perfProducts" :key="prod" :class="{ 'rd-group-border': pi === 0 }">{{ fmtQty(countOutletsTotalRow.products?.[prod] || 0) }}</td>
              <td class="rd-group-border">{{ fmtQty(countOutletsTotalRow.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Product Table 2: Daily Report By Commune -->
    <section v-if="subPage === 'product' && (productViewMode === 'all' || productViewMode === 'commune')" class="panel rd-card">
      <div class="rd-card-head">
        <div class="rd-card-title">
          <h2>Daily Report By Commune</h2>
          <div class="rd-card-meta">
            <span>Communes: {{ num(uniqueCommunesCount) }} / 1,651 in Cambodia ({{ filteredByCommune.length }} rows)</span>
            <span>Date: {{ fromDate === toDate ? fromDate : `${fromDate} to ${toDate}` }}</span>
          </div>
        </div>
      </div>
      <div class="rd-table-wrap">
        <table class="rd-table">
          <thead>
            <tr class="rd-h1">
              <th class="sticky-col-1">No</th>
              <th>Region</th>
              <th>Dealer</th>
              <th>Province</th>
              <th>District</th>
              <th>Commune</th>
              <th>Selling Date</th>
              <th class="rd-group-border">Purchase Outlet</th>
              <th v-for="(prod, pi) in perfProducts" :key="prod" class="sku-col" :class="{ 'rd-group-border': pi === 0 }">{{ prod }}</th>
              <th class="rd-group-border">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, idx) in filteredByCommune" :key="`${r.region}-${r.dealer}-${r.province}-${r.district}-${r.commune}-${r.selling_date}-${idx}`">
              <td class="sticky-col-1">{{ idx + 1 }}</td>
              <td><strong>{{ r.region || '—' }}</strong></td>
              <td><strong>{{ r.dealer || '—' }}</strong></td>
              <td style="text-align:left;white-space:nowrap">{{ r.province || '—' }}</td>
              <td style="text-align:left;white-space:nowrap">{{ r.district || '—' }}</td>
              <td style="text-align:left;white-space:nowrap">{{ r.commune || '—' }}</td>
              <td style="white-space:nowrap">{{ r.selling_date }}</td>
              <td class="rd-group-border" style="font-weight:700;color:#008445">{{ fmtQty(r.purchase_outlet) }}</td>
              <td v-for="(prod, pi) in perfProducts" :key="prod" :class="{ 'rd-group-border': pi === 0 }">
                <span class="rd-bar-val" :class="{ zero: !(r.products?.[prod] || 0) }">{{ fmtQty(r.products?.[prod] || 0) }}</span>
              </td>
              <td class="rd-group-border" style="font-weight:700">{{ fmtQty(r.total) }}</td>
            </tr>
            <tr class="rd-total-row">
              <td class="sticky-col-1">Grand Total</td>
              <td></td><td></td><td></td><td></td><td style="white-space:nowrap">{{ num(uniqueCommunesCount) }} / 1,651</td><td></td>
              <td class="rd-group-border">{{ fmtQty(byCommuneTotalRow.purchase_outlet) }}</td>
              <td v-for="(prod, pi) in perfProducts" :key="prod" :class="{ 'rd-group-border': pi === 0 }">{{ fmtQty(byCommuneTotalRow.products?.[prod] || 0) }}</td>
              <td class="rd-group-border">{{ fmtQty(byCommuneTotalRow.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </section>
</template>
