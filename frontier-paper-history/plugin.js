import { host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const KEY = 'paper-history.gateway.v1'
const API = '/api/plugins/frontier-paper-history/paper-history/v1/history'
const PAGE = '/frontier-paper-history'
const MAX_SESSIONS = 366
const MAX_ACTIVITY = 2000
const statusNames = {
  baseline: 'Day 0', valued: 'Valued', unavailable: 'Unavailable',
  decision: 'Decision', no_trade: 'No trade', order: 'Order', fill: 'Simulated fill',
  order_rejected: 'Rejected', order_expired: 'Expired', order_cancelled: 'Cancelled',
}
const box = { border: '1px solid var(--ui-border, #8885)', borderRadius: 10, padding: 16, minWidth: 0 }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: 12 }
const tools = { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end', margin: '12px 0' }
const tableStyle = { width: '100%', textAlign: 'left', borderSpacing: '8px 6px', fontVariantNumeric: 'tabular-nums' }
const eur = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' })
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
const price = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const pct = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' })
const formatCents = (value, currency) => Number.isSafeInteger(value) ? currency.format(value / 100) : 'Unavailable'
const decimal = value => typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
const cents = value => value === null || Number.isSafeInteger(value)
const text = (value, limit = 256) => typeof value === 'string' && value.length > 0 && value.length <= limit
const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const shares = quantity => `${quantity} ${quantity === 1 ? 'share' : 'shares'}`
function label(value) {
  if (!value) return '—'
  const key = value.toLowerCase()
  return Object.hasOwn(statusNames, key) ? statusNames[key] : key.replaceAll('_', ' ')
}

function fxRate(fx) {
  const rate = fx?.rate_usd_per_eur
  return decimal(rate) ? `${rate} USD per EUR` : 'Unavailable'
}

function validHistory(data) {
  const o = data?.overview
  if (data?.version !== 'frontier.paper-history.v1' || !/^[a-f0-9]{64}$/.test(data.revision) || !text(data.portfolio_id) ||
      !['offline-synthetic', 'operational-fmp-mcp'].includes(data.evidence_mode) ||
      !date(data.from_session) || !date(data.through_session) || data.from_session > data.through_session ||
      !record(o) || !date(o.day_zero_session) || o.contribution_eur_cents !== 10000000 ||
      !['latest_eur_session', 'last_unavailable_session', 'latest_usd_session'].every(key => o[key] === null || date(o[key])) ||
      !['latest_equity_eur_cents', 'pnl_eur_cents', 'latest_equity_usd_cents', 'cash_usd_cents'].every(key => cents(o[key])) ||
      !(o.return_ratio === null || decimal(o.return_ratio)) || !record(o.holdings) ||
      !Object.entries(o.holdings).every(([name, count]) => text(name, 64) && Number.isSafeInteger(count) && count > 0) ||
      typeof o.purchases_suspended !== 'boolean' || o.risk_currency !== 'USD' ||
      !Number.isSafeInteger(o.drawdown_threshold_bps) || !record(o.benchmark) || !text(o.benchmark.status) ||
      !Array.isArray(data.timeline) || data.timeline.length > MAX_SESSIONS ||
      !Array.isArray(data.activity) || data.activity.length > MAX_ACTIVITY) return false
  const inRange = value => date(value) && value >= data.from_session && value <= data.through_session
  return data.timeline.every((row, i) => inRange(row?.session) && (!i || data.timeline[i - 1].session < row.session) &&
    Number.isSafeInteger(row.day) && row.day >= 0 && ['baseline', 'valued', 'unavailable'].includes(row.valuation_status) &&
    cents(row.equity_eur_cents) && cents(row.equity_usd_cents) && cents(row.cash_usd_cents) &&
    (row.valuation_status === 'unavailable' ? row.equity_eur_cents === null : Number.isSafeInteger(row.equity_eur_cents)) &&
    ['valuation_reason', 'run_status', 'run_outcome'].every(key => row[key] == null || text(row[key]))) &&
    data.activity.every(row => inRange(row?.session) && text(row.kind, 32) && Object.hasOwn(statusNames, row.kind) &&
      ['decision_id', 'order_id', 'fill_id', 'run_id', 'outcome', 'instrument', 'side'].every(key => row[key] == null || text(row[key])) &&
      (row.decision_session == null || date(row.decision_session)) &&
      (row.rationale == null || text(row.rationale, 10000)) &&
      (row.evidence_ids == null || (Array.isArray(row.evidence_ids) && row.evidence_ids.every(id => text(id)))))
}

function connections(rows) {
  if (!Array.isArray(rows)) throw new Error('Unsupported gateway registry')
  const seen = new Set()
  return rows.map(({ id, label: name, kind }) => {
    if (!text(id) || id !== id.trim() || /[\u0000-\u001f\u007f]/.test(id) || seen.has(id) ||
        !text(name) || !name.trim() || !['local', 'remote', 'cloud', 'ssh'].includes(kind)) {
      throw new Error('Unsupported gateway registry')
    }
    seen.add(id)
    return { id, name }
  })
}

function read(id, from, through) {
  if ((from && !date(from)) || (through && !date(through)) || (from && through && from > through)) {
    throw new Error('Invalid date range')
  }
  const query = new URLSearchParams()
  if (from) query.set('from', from)
  if (through) query.set('through', through)
  const path = query.size ? `${API}?${query}` : API
  return window.hermesDesktop.api({ connectionId: id, profile: 'default', path, method: 'GET', timeoutMs: 12000 })
}

function historyError(error) {
  const status = /^(?:Error invoking remote method ['"]hermes:api['"]: Error: )?([45]\d{2}):/.exec(error?.message ?? '')?.[1]
  if (status === '401') return 'Sign in to the selected gateway and reload history.'
  if (status === '403') return 'This gateway account does not have permission to view the paper portfolio.'
  if (status === '400') return 'The date range is unavailable. Try a shorter range within completed sessions.'
  if (status === '404') return 'Paper history is unavailable on the selected gateway.'
  return 'Paper history could not be loaded from the selected gateway.'
}

function chart(rows) {
  const marks = rows.filter(row => row.equity_eur_cents !== null)
  if (!marks.length) return jsx('p', { children: 'No EUR valuations in this range.' })
  const min = Math.min(...marks.map(row => row.equity_eur_cents))
  const max = Math.max(...marks.map(row => row.equity_eur_cents))
  const height = 184
  const width = 585
  const left = 120
  const top = 18
  const x = index => left + (rows.length === 1 ? width / 2 : width * index / (rows.length - 1))
  const y = value => max === min ? top + height / 2 : top + height * (1 - (value - min) / (max - min))
  const points = rows.map((row, index) => row.equity_eur_cents === null ? null : [x(index), y(row.equity_eur_cents)])
  const axis = [...new Set([max, Math.round(min + (max - min) / 2), min])]
  return jsxs('svg', { role: 'img', 'aria-label': 'EUR portfolio equity by exchange session. Values and gaps are listed in the timeline.',
    viewBox: '0 0 720 235', style: { display: 'block', width: '100%', maxHeight: 290 }, children: [
      ...axis.map(value => jsxs('g', { opacity: 0.65, children: [
        jsx('line', { x1: left, y1: y(value), x2: left + width, y2: y(value), stroke: 'currentColor', opacity: 0.3 }),
        jsx('text', { x: left - 12, y: y(value) + 4, textAnchor: 'end', fontSize: 11, fill: 'currentColor', children: formatCents(value, eur) }),
      ] }, value)),
      ...points.flatMap((point, index) => {
        if (!point) return []
        const [cx, cy] = point
        const prior = points[index - 1]
        return [jsxs('g', { children: [
          prior ? jsx('line', { x1: prior[0], y1: prior[1], x2: cx, y2: cy, stroke: '#388e8b', strokeWidth: 2.5 }) : null,
          jsx('circle', { cx, cy, r: 2.8, fill: '#388e8b', children: jsx('title', {
            children: `${rows[index].session} · ${formatCents(rows[index].equity_eur_cents, eur)}`,
          }) }),
        ] }, rows[index].session)]
      }),
      jsx('text', { x: left, y: 226, fontSize: 11, fill: 'currentColor', children: rows[0].session }),
      rows.length > 1 ? jsx('text', { x: left + width, y: 226, textAnchor: 'end', fontSize: 11, fill: 'currentColor', children: rows.at(-1).session }) : null,
    ] })
}

function metric(title, value, note, primary = false) {
  return jsxs('div', { style: primary ? { ...box, borderColor: '#388e8b' } : box, children: [
    jsx('div', { children: title }),
    jsx('strong', { style: { display: 'block', fontSize: 26, margin: '5px 0' }, children: value }),
    note ? jsx('small', { children: note }) : null,
  ] })
}

function overview(o) {
  return jsxs('section', { 'aria-label': 'Portfolio overview', children: [
    jsxs('div', { style: grid, children: [
      metric('Portfolio value', formatCents(o.latest_equity_eur_cents, eur), o.latest_eur_session, true),
      metric('P&L since Day 0', formatCents(o.pnl_eur_cents, eur), o.return_ratio === null ? null : pct.format(Number(o.return_ratio))),
      metric('USD equity', formatCents(o.latest_equity_usd_cents, usd), o.latest_usd_session),
      metric('USD trading cash', formatCents(o.cash_usd_cents, usd), `EUR valuation rate: ${fxRate(o.fx)}`),
    ] }),
    o.last_unavailable_session && (!o.latest_eur_session || o.last_unavailable_session > o.latest_eur_session)
      ? jsx('p', { role: 'status', children: `EUR valuation unavailable for ${o.last_unavailable_session}.` }) : null,
    jsxs('div', { style: { ...tools, fontSize: 13, columnGap: 24 }, children: [
      jsx('span', { children: `Day 0 · ${o.day_zero_session} · ${formatCents(o.contribution_eur_cents, eur)}` }),
      jsx('span', { children: `USD drawdown control (${o.drawdown_threshold_bps / 100}%) · ${o.purchases_suspended ? 'Purchases suspended' : 'Clear'}` }),
      jsx('span', { children: `SPY total return in EUR · ${o.benchmark.status === 'available' && decimal(o.benchmark.return_ratio)
        ? pct.format(Number(o.benchmark.return_ratio)) : 'Unavailable'}` }),
    ] }),
    jsxs('details', { children: [
      jsx('summary', { children: 'Holdings and valuation evidence' }),
      jsx('ul', { children: Object.entries(o.holdings).map(([name, quantity]) => jsx('li', { children: `${name} · ${shares(quantity)}` }, name)) }),
      Object.keys(o.holdings).length === 0 ? jsx('p', { children: 'Cash only' }) : null,
      text(o.fx?.capture_id) ? jsx('p', { children: `FX evidence · ${o.fx.capture_id}` }) : null,
      o.benchmark.status !== 'available' && text(o.benchmark.reason) ? jsx('p', { children: `SPY comparison · ${label(o.benchmark.reason)}` }) : null,
    ] }),
  ] })
}

function rowCells(values, cell = 'td') {
  return values.map((value, index) => jsx(cell, { scope: cell === 'th' ? 'col' : undefined, children: value }, index))
}

function timeline(rows, openActivity) {
  return jsxs('section', { style: { ...box, marginTop: 16 }, children: [
    jsx('h2', { children: 'Daily portfolio value' }),
    chart(rows),
    jsx('div', { style: { overflowX: 'auto' }, children: jsxs('table', { style: tableStyle, children: [
      jsx('thead', { children: jsx('tr', { children: rowCells(['Exchange session', 'EUR value', 'USD equity', 'USD cash', 'Valuation', 'Run'], 'th') }) }),
      jsx('tbody', { children: rows.slice().reverse().map(row => jsx('tr', { children: rowCells([
        jsx('button', { type: 'button', onClick: () => openActivity(row.session), children: row.session }),
        formatCents(row.equity_eur_cents, eur), formatCents(row.equity_usd_cents, usd), formatCents(row.cash_usd_cents, usd),
        [label(row.valuation_status), label(row.valuation_reason)].filter(part => part !== '—').join(' · '),
        [label(row.run_status), label(row.run_outcome)].filter(part => part !== '—').join(' · ') || '—',
      ]) }, row.session)) }),
    ] }) }),
  ] })
}

function activity(rows, selected, select) {
  const entries = rows.filter(row => !selected || row.session === selected).slice().reverse()
  const decisions = new Set(rows.filter(row => row.kind === 'decision').map(row => row.decision_id))
  return jsxs('section', { style: { ...box, marginTop: 16 }, children: [
    jsx('h2', { children: 'Trades and decisions' }),
    selected ? jsxs('p', { children: [`${selected} `, jsx('button', { type: 'button', onClick: () => select(null), children: 'Show all sessions' })] }) : null,
    !entries.length ? jsx('p', { children: 'No activity recorded for these sessions.' }) : null,
    ...entries.map((row, index) => jsxs('details', { style: { padding: '7px 0', overflowWrap: 'anywhere' }, children: [
      jsx('summary', { children: [row.session, label(row.kind), row.side?.toUpperCase(), row.instrument,
        Number.isSafeInteger(row.quantity) ? shares(row.quantity) : null,
        Number.isSafeInteger(row.execution_price_microdollars) ? price.format(row.execution_price_microdollars / 1000000) : null,
        row.kind === 'order' && row.outcome ? label(row.outcome) : null].filter(Boolean).join(' · ') }),
      row.rationale ? jsxs('div', { children: [
        jsx('strong', { children: 'Bot rationale · unreviewed' }),
        jsx('p', { style: { whiteSpace: 'pre-wrap' }, children: row.rationale }),
      ] }) : null,
      row.decision_session ? jsx('p', { children: `Decision session · ${row.decision_session}` }) : null,
      row.kind === 'fill' ? jsx('p', { children: `Execution session · ${row.session}` }) : null,
      row.kind === 'fill' && row.decision_session !== row.session && decisions.has(row.decision_id)
        ? jsx('button', { type: 'button', onClick: () => select(row.decision_session), children: 'Show original decision session' }) : null,
      row.kind !== 'fill' && date(row.eligible_session) ? jsx('p', { children: `Eligible session · ${row.eligible_session}` }) : null,
      text(row.reason) ? jsx('p', { children: `Order outcome · ${label(row.reason)}` }) : null,
      text(row.expected_horizon) ? jsx('p', { children: `Expected horizon · ${row.expected_horizon}` }) : null,
      text(row.sizing_rationale, 10000) ? jsx('p', { children: `Sizing rationale · ${row.sizing_rationale}` }) : null,
      text(row.invalidation, 10000) ? jsx('p', { children: `Invalidation · ${row.invalidation}` }) : null,
      Number.isSafeInteger(row.slippage_bps) ? jsx('p', { children: `Simulated slippage · ${row.slippage_bps} bps` }) : null,
      Number.isSafeInteger(row.commission_cents) ? jsx('p', { children: `Simulated commission · ${formatCents(row.commission_cents, usd)}` }) : null,
      ...[['Decision', row.decision_id], ['Order', row.order_id], ['Fill', row.fill_id], ['Run', row.run_id]]
        .filter(([, value]) => value).map(([field, value]) => jsx('p', { children: `${field} · ${value}` }, field)),
      row.evidence_ids?.length ? jsx('p', { children: `Evidence · ${row.evidence_ids.join(', ')}` }) : null,
      Array.isArray(row.execution_evidence_ids) && row.execution_evidence_ids.length && row.execution_evidence_ids.every(id => text(id))
        ? jsx('p', { children: `Execution evidence · ${row.execution_evidence_ids.join(', ')}` }) : null,
    ] }, `${row.kind}-${row.fill_id ?? row.order_id ?? row.decision_id ?? index}-${index}`)),
  ] })
}

function Page({ storage }) {
  const [request, setRequest] = useState({ from: '', through: '' })
  const [registry, setRegistry] = useState([])
  const [result, setResult] = useState(null)
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [dateError, setDateError] = useState('')
  const [day, setDay] = useState(null)
  useEffect(() => {
    let active = true
    async function update() {
      let problem = 'This Desktop build does not expose explicit gateway routing.'
      let gateway
      try {
        if (typeof host.connections !== 'function' || typeof window.hermesDesktop?.api !== 'function') throw new Error()
        problem = 'The registered gateway list is unavailable.'
        const choices = connections(await host.connections())
        if (!active) return
        setRegistry(choices)
        problem = 'The saved paper gateway could not be read.'
        const id = request.id ?? storage.get(KEY, null)
        if (id === null) {
          setResult({ request })
          return
        }
        problem = 'Choose a registered gateway to load this paper portfolio.'
        gateway = choices.find(item => item.id === id)
        if (!gateway) throw new Error()
        if (request.id !== undefined) {
          problem = 'The paper gateway choice could not be saved.'
          storage.set(KEY, id)
          if (storage.get(KEY, null) !== id) throw new Error()
        }
        problem = null
        const data = await read(id, request.from, request.through)
        if (!validHistory(data)) {
          problem = 'The selected gateway returned an unsupported paper history.'
          throw new Error()
        }
        if (active) setResult({ request, gateway, data })
      } catch (error) {
        if (active) setResult({ request, gateway: problem?.includes('choice') ? null : gateway, error: problem || historyError(error) })
      }
    }
    update()
    return () => { active = false }
  }, [request, storage])
  const current = result?.request === request ? result : null
  const data = current?.data
  return jsxs('main', { style: { height: '100%', minHeight: 0, overflow: 'auto', padding: 24 }, children: [
    jsx('h1', { children: 'Paper portfolio' }),
    jsx('p', { children: 'Simulated trades · EUR portfolio value · USD settlement' }),
    jsxs('div', { style: tools, children: [
      jsxs('label', { children: ['Paper gateway ', jsx('select', {
        value: current?.gateway?.id ?? request.id ?? '', disabled: !registry.length,
        onChange: event => { setDay(null); setRequest({ ...request, id: event.target.value }) }, children: [
          jsx('option', { value: '', disabled: true, children: 'Choose a registered gateway' }),
          ...registry.map(item => jsx('option', { value: item.id, children: item.name }, item.id)),
        ],
      })] }),
      jsx('button', { type: 'button', onClick: () => { setDay(null); setRequest({ from: request.from, through: request.through }) }, children: 'Reload history' }),
    ] }),
    current?.gateway ? jsxs('form', { style: tools, onSubmit: event => {
      event.preventDefault()
      if ((from && !date(from)) || (through && !date(through)) || (from && through && from > through)) {
        setDateError('Choose a valid date range.')
        return
      }
      setDateError('')
      setDay(null)
      setRequest({ from, through })
    }, children: [
      jsxs('label', { children: ['From ', jsx('input', { type: 'date', value: from, onChange: event => setFrom(event.target.value) })] }),
      jsxs('label', { children: ['Through ', jsx('input', { type: 'date', value: through, onChange: event => setThrough(event.target.value) })] }),
      jsx('button', { type: 'submit', children: 'Apply dates' }),
    ] }) : null,
    dateError ? jsx('p', { role: 'alert', children: dateError }) : null,
    !current ? jsx('p', { role: 'status', children: 'Loading paper history…' }) : null,
    current?.error ? jsx('p', { role: 'alert', children: current.error }) : null,
    current && !current.gateway && !current.error ? jsx('p', { children: 'Select the registered gateway for this paper portfolio.' }) : null,
    data ? jsxs('div', { children: [
      data.evidence_mode === 'offline-synthetic' ? jsx('p', { role: 'status', children: 'Synthetic fixture' }) : null,
      jsx('p', { children: `${data.from_session} to ${data.through_session} · U.S. exchange sessions` }),
      overview(data.overview),
      timeline(data.timeline, setDay),
      activity(data.activity, day, setDay),
    ] }) : null,
  ] })
}

export default {
  id: 'frontier-paper-history',
  name: 'Paper portfolio',
  description: 'Read-only paper portfolio values, trades and bot decisions.',
  register(ctx) {
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PAGE }, render: () => jsx(Page, { storage: ctx.storage }) })
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, order: 57, data: { codicon: 'graph', label: 'Paper portfolio', path: PAGE } })
  },
}
