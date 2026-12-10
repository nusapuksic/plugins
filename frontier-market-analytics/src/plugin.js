import { host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { init, dispose, registerIndicator } from 'klinecharts'

const BASE = '/market-display/v1'
const GATEWAY_KEY = 'gateway-connection.v1'
const resourcePattern = /^\/(?:capabilities|snapshots\/current|snapshots\/sha256%3A[a-f0-9]{64}\/(?:manifest|series\/[a-z][a-z0-9-]{0,63}))$/
async function request(connectionId, path) {
  if (typeof connectionId !== 'string' || !connectionId || typeof path !== 'string' ||
      /[\r\n]/.test(path) || !resourcePattern.test(path)) throw new Error('Invalid analytics request')
  if (typeof window === 'undefined' || typeof window.hermesDesktop?.api !== 'function') throw new Error('Explicit gateway routing unavailable')
  return window.hermesDesktop.api({
    connectionId, profile: 'default', path: '/api/plugins/frontier-market-analytics' + BASE + path,
    method: 'GET', timeoutMs: 15000
  })
}
function gatewayChoices(rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid gateway registry')
  const ids = new Set()
  return rows.map(row => {
    if (typeof row?.id !== 'string' || !row.id || row.id.length > 256 || row.id.trim() !== row.id ||
        /[\u0000-\u001f\u007f]/.test(row.id) || ids.has(row.id) ||
        typeof row.label !== 'string' || !row.label.trim() || row.label.length > 256 ||
        !['local', 'remote', 'cloud', 'ssh'].includes(row.kind)) throw new Error('Invalid gateway registry')
    ids.add(row.id)
    return { id: row.id, label: row.label, kind: row.kind }
  })
}
function httpFailure(error) {
  const message = typeof error?.message === 'string' ? error.message.slice(0, 4096) : ''
  const match = /^(?:Error invoking remote method ['"]hermes:api['"]: Error: )?([45]\d{2}):/.exec(message)
  return match ? ` HTTP ${match[1]}.` : ''
}
const dashboardButtonCSS = `
.market-lake-action {
  padding: 0.375em 0.75em;
  margin: 0.25em;
  border: 1px solid var(--ui-border, currentColor);
  border-radius: 0.375em;
  background: ButtonFace;
  color: ButtonText;
  font: inherit;
}
.market-lake-action[aria-pressed="true"] {
  font-weight: bold;
  border-color: currentColor;
}
.market-lake-action:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.market-lake-action:disabled { color: GrayText; }
`

const box = { border: '1px solid var(--ui-border, #8885)', borderRadius: 8, padding: 16, marginTop: 16 }
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const idPattern = /^[a-z][a-z0-9-]{0,63}$/
const snapshotPattern = /^sha256:[a-f0-9]{64}$/
const decimalPattern = /^-?(?:0|[1-9]\d{0,17})\.\d{10}$/
const validDate = value => typeof value === 'string' && datePattern.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
  new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
const text = value => typeof value === 'string' && value.length > 0
const decimal = value => {
  if (typeof value !== 'string' || !decimalPattern.test(value) || value === '-0.0000000000') throw new Error('Invalid decimal')
  return BigInt(value.replace('.', ''))
}
const number = value => {
  const expected = decimal(value)
  const result = Number(value)
  if (!Number.isFinite(result)) throw new Error('Unsafe chart value')
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(result.toString())
  const digits = BigInt(match[2] + (match[3] || ''))
  const shift = 10 + Number(match[4] || 0) - (match[3] || '').length
  let rounded
  if (shift >= 0) rounded = digits * 10n ** BigInt(shift)
  else {
    const divisor = 10n ** BigInt(-shift)
    rounded = digits / divisor
    const remainder = digits % divisor
    if (remainder * 2n > divisor || (remainder * 2n === divisor && rounded % 2n !== 0n)) rounded++
  }
  if (match[1]) rounded = -rounded
  if (rounded !== expected) throw new Error('Unsafe chart value')
  return result
}
function chartValues(rows) {
  let bars
  try {
    bars = rows.map(row => ({
      timestamp: Date.parse(row.session_date + 'T00:00:00Z'),
      open: number(row.open), high: number(row.high), low: number(row.low),
      close: number(row.close), volume: number(row.volume)
    }))
  } catch {
    return { bars: null, unavailable: ['OHLCV'] }
  }
  const unavailable = []
  for (const key of ['sma20', 'sma50']) {
    try {
      const values = rows.map(row => row[key] === null ? null : number(row[key]))
      values.forEach((value, index) => { bars[index][key] = value })
    } catch {
      unavailable.push(key)
    }
  }
  return { bars, unavailable }
}
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

function validCapabilities(c) {
  return c?.contract === 'frontier.market-display.capabilities' && c.version === 1 &&
    c.read_only === true && c.snapshot_contract === 'frontier.market-display.snapshot/1' &&
    (c.access_mode === undefined || ['snapshot', 'lake'].includes(c.access_mode))
}
function validPointer(p) {
  return p?.contract === 'frontier.market-display.current' && p.version === 1 &&
    snapshotPattern.test(p.snapshot_id) && hash(p.manifest_sha256) &&
    Number.isSafeInteger(p.manifest_bytes) && p.manifest_bytes > 0 && p.manifest_bytes <= 1048576
}
function validManifest(m, pointer) {
  if (m?.contract !== 'frontier.market-display.snapshot' || m.version !== 1 ||
      m.snapshot_id !== pointer.snapshot_id || !['synthetic', 'real'].includes(m.data_kind) ||
      !text(m.source) || !text(m.source_version) || (m.data_kind === 'synthetic') !== (m.source === 'synthetic') ||
      !text(m.exported_at) || !text(m.cutoff_at) ||
      m.source_contracts?.instruments !== 'instruments.v2' || m.source_contracts?.ohlcv !== 'ohlcv.v2' ||
      m.calendar?.id !== 'xnys' || m.calendar?.version !== 'xnys-rules-2026.11' ||
      m.calendar?.timezone !== 'America/New_York' ||
      m.calculation?.formula_version !== 'sma.close.decimal.v1' ||
      !Array.isArray(m.instruments) || m.instruments.length < 1 || m.instruments.length > 100) return false
  const ids = new Set()
  return m.instruments.every(i => {
    const c = i?.coverage
    if (!idPattern.test(i?.instrument_id || '') || ids.has(i.instrument_id) ||
        !['symbol', 'asset_class', 'venue_mic', 'currency', 'volume_unit', 'exchange_timezone', 'adjustment']
          .every(k => text(i[k])) ||
        !(i.name === null || text(i.name)) ||
        i.calendar !== m.calendar.id || i.calendar_version !== m.calendar.version ||
        !hash(i.mapping_sha256) || !hash(i.series_sha256) || !hash(i.instrument_raw_sha256) ||
        !text(i.instrument_normalization_version) || !text(i.instrument_first_observed_at) || !text(i.instrument_ingested_at) ||
        !Number.isSafeInteger(i.series_bytes) || i.series_bytes < 1 || i.series_bytes > 2097152 ||
        !c || !validDate(c.first_session) || !validDate(c.last_session) || c.first_session > c.last_session ||
        !Number.isSafeInteger(c.row_count) || c.row_count < 1 || c.row_count > 750 ||
        !Number.isSafeInteger(c.expected_sessions) || c.expected_sessions < c.row_count || c.expected_sessions > 750 ||
        !Array.isArray(c.missing_sessions) || c.missing_sessions.length !== c.expected_sessions - c.row_count ||
        !c.missing_sessions.every(d => validDate(d) && d >= c.first_session && d <= c.last_session)) return false
    ids.add(i.instrument_id)
    return true
  })
}
function validateSeries(s, manifest, instrument) {
  if (s?.contract !== 'frontier.market-display.series' || s.version !== 1 ||
      s.instrument_id !== instrument.instrument_id || s.source !== manifest.source ||
      s.source_version !== manifest.source_version || s.timeframe !== '1d' ||
      !['adjustment', 'currency', 'volume_unit', 'calendar', 'calendar_version', 'mapping_sha256']
        .every(k => s[k] === instrument[k]) ||
      !Array.isArray(s.rows) || s.rows.length !== instrument.coverage.row_count ||
      !['sma20', 'sma50'].every((key, index) => {
        const i = s.indicators?.[key]
        return i?.method === 'arithmetic_mean_of_close' && i.window_sessions === (index ? 50 : 20) &&
          ['available', 'unavailable'].includes(i.state) &&
          (manifest.data_kind !== 'real' || (i.state === 'unavailable' && i.unavailable_reason === 'sma_basis_unverified')) &&
          (i.state === 'available' ? i.unavailable_reason === null :
            ['insufficient_history', 'session_gap', 'sma_basis_unverified'].includes(i.unavailable_reason))
      })) throw new Error('Unsupported series')
  let previous = ''
  for (const row of s.rows) {
    if (!validDate(row.session_date) || row.session_date <= previous) throw new Error('Invalid sessions')
    previous = row.session_date
    const o = decimal(row.open), h = decimal(row.high), l = decimal(row.low), c = decimal(row.close), v = decimal(row.volume)
    if (o <= 0n || h <= 0n || l <= 0n || c <= 0n || l > o || l > c || h < o || h < c || l > h || v < 0n) throw new Error('Invalid OHLCV')
    for (const key of ['sma20', 'sma50']) {
      if (row[key] === null) {
        if (!['warmup', 'session_gap', 'sma_basis_unverified'].includes(row[`${key}_reason`])) throw new Error('Invalid indicator')
      } else {
        decimal(row[key])
        if (row[`${key}_reason`] !== null || s.indicators[key].state !== 'available') throw new Error('Invalid indicator')
      }
    }
  }
  if (s.rows[0].session_date !== instrument.coverage.first_session ||
      previous !== instrument.coverage.last_session) throw new Error('Coverage mismatch')
  return s
}

function rangeStart(last, months) {
  if (!months) return null
  const [year, month, day] = last.split('-').map(Number)
  const target = new Date(Date.UTC(year, month - 1 - months, 1))
  const end = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(day, end))
  return target.toISOString().slice(0, 10)
}

registerIndicator({
  name: 'FRONTIER_VOLUME', shortName: 'Volume', series: 'volume',
  figures: [{ key: 'volume', title: 'Volume: ', type: 'bar' }],
  calc: data => data.map(row => ({ volume: row.volume }))
})
for (const key of ['sma20', 'sma50']) {
  registerIndicator({
    name: `FRONTIER_${key.toUpperCase()}`, shortName: key.toUpperCase(), series: 'price',
    figures: [{ key, title: `${key.toUpperCase()}: `, type: 'line' }],
    calc: data => data.map(row => ({ [key]: row[key] == null ? undefined : row[key] }))
  })
}

function Chart({ rows, bars, show20, show50, onError }) {
  const element = useRef(null)
  const chartRef = useRef(null)
  const rowsRef = useRef(null)
  const [crosshair, setCrosshair] = useState(null)
  useEffect(() => {
    let chart
    let observer
    let theme
    let updateTheme
    try {
      chart = init(element.current)
      if (!chart) throw new Error('Chart initialization failed')
      chartRef.current = chart
      theme = window.matchMedia?.('(prefers-color-scheme: dark)')
      updateTheme = () => chart.setStyles(theme?.matches ? 'dark' : 'light')
      updateTheme()
      theme?.addEventListener?.('change', updateTheme)
      chart.setTimezone('Etc/UTC')
      chart.createIndicator('FRONTIER_VOLUME', false)
      chart.subscribeAction('onCrosshairChange', event => {
        const index = event?.dataIndex
        const currentRows = rowsRef.current
        setCrosshair(Number.isInteger(index) && currentRows?.[index]
          ? { rows: currentRows, row: currentRows[index] } : null)
      })
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => chart.resize())
        observer.observe(element.current)
      } else {
        window.addEventListener('resize', chart.resize)
      }
    } catch {
      onError('Chart could not be initialized. The accessible table remains available.')
    }
    return () => {
      observer?.disconnect()
      theme?.removeEventListener?.('change', updateTheme)
      if (chart) {
        if (!observer) window.removeEventListener('resize', chart.resize)
        chart.unsubscribeAction('onCrosshairChange')
        dispose(chart)
      }
      chartRef.current = null
      rowsRef.current = null
    }
  }, [onError])
  useEffect(() => {
    const chart = chartRef.current
    rowsRef.current = rows
    setCrosshair(null)
    if (!chart) return
    try {
      chart.applyNewData(bars)
    } catch {
      onError('Chart could not be updated. The accessible table remains available.')
    }
  }, [rows, bars, onError])
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    if (show20) chart.createIndicator('FRONTIER_SMA20', true, { id: 'candle_pane' })
    else chart.removeIndicator('candle_pane', 'FRONTIER_SMA20')
  }, [show20])
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    if (show50) chart.createIndicator('FRONTIER_SMA50', true, { id: 'candle_pane' })
    else chart.removeIndicator('candle_pane', 'FRONTIER_SMA50')
  }, [show50])
  const selected = crosshair?.rows === rows ? crosshair.row : null
  return jsxs('div', { children: [
    jsx('div', { ref: element, role: 'img', 'aria-label': 'Daily candlesticks and volume. Exact values are in the table below.',
      style: { height: 480, width: '100%', minWidth: 0 } }),
    jsx('p', { 'aria-live': 'polite', children: selected
      ? `${selected.session_date} Open ${selected.open} High ${selected.high} Low ${selected.low} Close ${selected.close} Volume ${selected.volume}`
      : 'Move the crosshair over a candle for OHLCV; keyboard users can inspect the table below.' })
  ] })
}

function Page({ storage }) {
  const [sourceRequest, setSourceRequest] = useState({ revision: 0 })
  const [sourceResult, setSourceResult] = useState(null)
  const [manifestResult, setManifestResult] = useState(null)
  const [selection, setSelection] = useState(null)
  const [seriesResult, setSeriesResult] = useState(null)
  const [range, setRange] = useState('3M')
  const [query, setQuery] = useState('')
  const [show20, setShow20] = useState(false)
  const [show50, setShow50] = useState(false)
  const [chartError, setChartError] = useState(null)
  useEffect(() => {
    let active = true
    ;(async () => {
      let gateways = []
      let problem = 'Explicit gateway routing is unavailable in this Desktop build. Check the supported Desktop version; no other gateway was used.'
      try {
        if (typeof host.connections !== 'function' ||
            typeof window === 'undefined' || typeof window.hermesDesktop?.api !== 'function') throw new Error('Missing native routing')
        problem = 'Registered gateways could not be loaded or validated. Check Desktop connection settings, then reload data.'
        gateways = gatewayChoices(await host.connections())
        if (!active) return
        problem = 'The saved market gateway could not be read. Check local plugin storage, then reload data.'
        const saved = storage.get(GATEWAY_KEY, null)
        const id = sourceRequest.id === undefined ? saved : sourceRequest.id
        problem = 'The saved market gateway is invalid or no longer registered. Select a registered gateway explicitly; no other gateway was used.'
        const gateway = gateways.find(item => item.id === id)
        if (id !== null && !gateway) throw new Error('Invalid saved gateway')
        if (sourceRequest.id !== undefined) {
          problem = 'The market gateway selection could not be saved and read back. No market data was loaded; check local plugin storage and select it again.'
          storage.set(GATEWAY_KEY, id)
          if (storage.get(GATEWAY_KEY, null) !== id) throw new Error('Gateway selection not persisted')
        }
        if (active) setSourceResult({ request: sourceRequest, gateways, gateway })
      } catch {
        if (active) setSourceResult({ request: sourceRequest, gateways, error: problem })
      }
    })()
    return () => { active = false }
  }, [sourceRequest, storage])
  const source = sourceResult?.request === sourceRequest ? sourceResult : null
  const gateway = source?.gateway
  const scope = JSON.stringify([gateway?.id, sourceRequest.revision])
  useEffect(() => {
    if (!gateway) return
    let active = true
    ;(async () => {
      let stage = 'capabilities'
      try {
        const capabilities = await request(gateway.id, '/capabilities')
        if (!active) return
        if (!validCapabilities(capabilities)) throw new Error('Unsupported capabilities')
        stage = 'current view'
        const pointer = await request(gateway.id, '/snapshots/current')
        if (!active) return
        if (!validPointer(pointer)) throw new Error('Unsupported pointer')
        stage = 'manifest'
        const manifest = await request(gateway.id, `/snapshots/${encodeURIComponent(pointer.snapshot_id)}/manifest`)
        if (!validManifest(manifest, pointer)) throw new Error('Unsupported manifest')
        if (active) setManifestResult({ scope, manifest, mode: capabilities.access_mode ?? 'snapshot' })
      } catch (error) {
        const guidance = stage === 'capabilities'
          ? 'Check that the analytics gateway API is installed and enabled on this gateway, and that Desktop/backend versions are compatible.'
          : stage === 'current view'
            ? 'Check gateway lake mode, reader availability, the retained lake volume and supported data limits; snapshot mode requires an explicit publication.'
            : 'Check the returned view contract and supported retained data; reload if the view expired.'
        if (active) setManifestResult({ scope, error: `Market data unavailable or unsupported at ${stage} on the designated gateway.${httpFailure(error)} ${guidance} No substitute data was used.` })
      }
    })()
    return () => { active = false }
  }, [scope])
  const manifestState = gateway && manifestResult?.scope === scope ? manifestResult : null
  const manifest = manifestState?.manifest
  const mode = manifestState?.mode
  const instrumentId = selection?.scope === scope && manifest?.instruments.some(i => i.instrument_id === selection.id)
    ? selection.id : manifest?.instruments[0]?.instrument_id
  const instrument = manifest?.instruments.find(i => i.instrument_id === instrumentId)
  const seriesScope = JSON.stringify([scope, manifest?.snapshot_id, instrumentId])
  useEffect(() => {
    if (!manifest || !instrument) return
    let active = true
    ;(async () => {
      try {
        const data = await request(gateway.id, `/snapshots/${encodeURIComponent(manifest.snapshot_id)}/series/${encodeURIComponent(instrument.instrument_id)}`)
        validateSeries(data, manifest, instrument)
        if (active) setSeriesResult({ scope: seriesScope, data })
      } catch (error) {
        if (active) setSeriesResult({ scope: seriesScope, error: `Series unavailable or unsupported.${httpFailure(error)} Reload explicitly to retry; no substitute data was used.` })
      }
    })()
    return () => { active = false }
  }, [seriesScope])
  const seriesState = seriesResult?.scope === seriesScope && manifest ? seriesResult : null
  const series = seriesState?.data
  const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, 'Available': 0 }[range]
  const requestedStart = instrument ? rangeStart(instrument.coverage.last_session, months) : null
  const visible = useMemo(() => series?.rows.filter(row => !requestedStart || row.session_date >= requestedStart) || [],
    [series, requestedStart])
  const chartData = useMemo(() => chartValues(visible), [visible])
  const missing = instrument?.coverage.missing_sessions.filter(day => !requestedStart || day >= requestedStart) || []
  const partial = !!requestedStart && requestedStart < instrument.coverage.first_session
  const chartErrorHandler = useRef(message => setChartError(message)).current
  return jsxs('main', { style: { height: '100%', minHeight: 0, overflow: 'auto', padding: 24 }, children: [
    jsx('style', { children: dashboardButtonCSS }),
    jsx('h1', { style: { fontSize: '2.5em' }, children: 'Market Lake analytics' }),
    jsxs('section', { style: box, 'aria-label': 'Designated market gateway', children: [
      jsx('label', { htmlFor: 'market-gateway', children: 'Market data gateway ' }),
      jsx('select', { id: 'market-gateway', value: gateway?.id ?? '',
        disabled: !source || !source.gateways.length, onChange: e => {
          setChartError(null)
          const id = e.target.value
          setSourceRequest(value => ({ revision: value.revision + 1, id }))
        }, children: [
          jsx('option', { value: '', disabled: true, children: 'Choose a registered gateway' }),
          ...(source?.gateways ?? []).map(item => jsx('option', { value: item.id,
            children: `${item.label} (${item.kind})` }, item.id))
        ] }),
      gateway ? jsx('p', { children: `Gateway: ${gateway.label} (${gateway.kind}) | Routing profile: default. This selection stays fixed when chats use other gateways.` }) : null,
      !source ? jsx('p', { role: 'status', children: 'Loading registered gateway selection…' }) : null,
      source?.error ? jsx('p', { role: 'alert', children: source.error }) : null,
      source && !source.error && !gateway ? jsx('p', { role: 'status', children: source.gateways.length
        ? 'No market gateway selected. Choose the existing gateway that hosts your retained lake. Only its connection ID is remembered locally.'
        : 'No gateways are registered. Add the intended connection in Desktop settings, then reload data.' }) : null
    ] }),
    jsx('button', { type: 'button', className: 'market-lake-action', onClick: () => {
      setChartError(null); setSourceRequest(value => ({ revision: value.revision + 1 }))
    }, children: 'Reload data' }),
    gateway && !manifestState ? jsx('p', { role: 'status', children: 'Loading market data from designated gateway…' }) : null,
    manifestState?.error ? jsx('p', { role: 'alert', children: manifestState.error }) : null,
    manifest ? jsxs('section', { style: box, 'aria-label': 'Snapshot and instrument', children: [
      jsx('p', { children: mode === 'lake'
        ? 'Source: retained lake data, read on open or reload. The view expires after 30 minutes without a pinned read or may be evicted sooner; reload if unavailable.'
        : 'Source: explicitly published dashboard snapshot. Reload reads the publication, not the lake.' }),
      jsx('p', { children: `${manifest.data_kind.toUpperCase()} | Source: ${manifest.source} (${manifest.source_version}) | View prepared: ${manifest.exported_at} | Cutoff: ${manifest.cutoff_at}` }),
      jsx('p', { style: { overflowWrap: 'anywhere' }, children: `Snapshot: ${manifest.snapshot_id} | Calendar: ${manifest.calendar.id} ${manifest.calendar.version} (${manifest.calendar.timezone})` }),
      jsx('label', { htmlFor: 'market-search', children: 'Search instruments' }),
      jsx('input', { id: 'market-search', type: 'search', value: query, onChange: e => setQuery(e.target.value) }),
      jsx('label', { htmlFor: 'market-instrument', children: ' Instrument' }),
      jsx('select', { id: 'market-instrument', value: instrumentId, onChange: e => {
        setChartError(null); setSelection({ scope, id: e.target.value })
      }, children: manifest.instruments.filter(i => i.instrument_id === instrumentId ||
        `${i.symbol} ${i.name ?? ''} ${i.instrument_id}`.toLowerCase().includes(query.toLowerCase()))
        .map(i => jsx('option', { value: i.instrument_id, children: i.name === null
          ? `${i.symbol} (${i.instrument_id})` : `${i.symbol} — ${i.name} (${i.instrument_id})` }, i.instrument_id)) }),
      jsx('p', { children: `${instrument.currency} | ${instrument.volume_unit} | Adjustment label: ${instrument.adjustment} | ${instrument.venue_mic} | ${instrument.exchange_timezone}` }),
      manifest.data_kind === 'real' ? jsx('p', { children: 'Price adjustment and volume basis semantics are not independently established by the lake label; they remain unknown.' }) : null,
      jsx('p', { style: { overflowWrap: 'anywhere' }, children: `Instrument mapping: ${instrument.mapping_sha256} | Raw identity: ${instrument.instrument_raw_sha256} | Normalization: ${instrument.instrument_normalization_version} | First observed: ${instrument.instrument_first_observed_at} | Ingested: ${instrument.instrument_ingested_at}` }),
      jsx('p', { children: `Available ${instrument.coverage.first_session} to ${instrument.coverage.last_session}; ${instrument.coverage.row_count} rows / ${instrument.coverage.expected_sessions} expected sessions.` })
    ] }) : null,
    manifest && !seriesState ? jsx('p', { role: 'status', children: 'Loading selected series…' }) : null,
    seriesState?.error ? jsx('p', { role: 'alert', children: seriesState.error }) : null,
    series ? jsxs('section', { style: box, 'aria-label': 'Daily chart and data', children: [
      jsxs('fieldset', { children: [
        jsxs('legend', { children: ['Visible range (anchored to ', instrument.coverage.last_session, ')'] }),
        ...['1M', '3M', '6M', '1Y', 'Available'].map(label => jsx('button', {
          type: 'button', className: 'market-lake-action', 'aria-pressed': range === label, onClick: () => setRange(label), children: label
        }, label))
      ] }),
      jsx('p', { children: visible.length
        ? `Displayed ${visible[0].session_date} to ${visible[visible.length - 1].session_date}${partial ? `; partial: requested from ${requestedStart}, before available history` : ''}. Missing sessions: ${missing.length ? missing.join(', ') : 'none reported'}.`
        : 'No rows in this range.' }),
      ...['sma20', 'sma50'].map((key, index) => jsxs('label', { children: [
        jsx('input', { type: 'checkbox', checked: index ? show50 : show20,
          onChange: e => index ? setShow50(e.target.checked) : setShow20(e.target.checked) }),
        `${key.toUpperCase()} — ${series.indicators[key].state}${series.indicators[key].unavailable_reason ? `: ${series.indicators[key].unavailable_reason}` : ''}`
      ] }, key)),
      jsx('p', { children: 'SMA values are exported canonical metrics, not calculated from the displayed range. Chart coordinates are approximate; exact decimal strings are in the table.' }),
      chartError ? jsx('p', { role: 'alert', children: chartError }) : null,
      visible.length && !chartData.bars ? jsx('p', { role: 'alert', children:
        'Chart conversion unavailable: OHLCV values cannot round-trip at scale 10. Exact values remain in the table.' }) : null,
      ...['sma20', 'sma50'].filter((key, index) => (index ? show50 : show20) && chartData.unavailable.includes(key))
        .map(key => jsx('p', { role: 'alert', children:
          `${key.toUpperCase()} chart conversion unavailable: values cannot round-trip at scale 10. Exact values remain in the table.` }, key)),
      visible.length && chartData.bars ? jsx(Chart, { rows: visible, bars: chartData.bars,
        show20: show20 && !chartData.unavailable.includes('sma20'),
        show50: show50 && !chartData.unavailable.includes('sma50'), onError: chartErrorHandler }, seriesScope) : null,
      jsx('h2', { children: 'Accessible daily data' }),
      jsx('div', { style: { overflowX: 'auto' }, children: jsxs('table', { children: [
        jsx('caption', { children: `${instrument.symbol}: exact exported values; dates are exchange sessions.` }),
        jsx('thead', { children: jsx('tr', { children: ['Session', 'Open', 'High', 'Low', 'Close', 'Volume', 'SMA20', 'SMA50'].map(x => jsx('th', { scope: 'col', children: x }, x)) }) }),
        jsx('tbody', { children: visible.map(row => jsx('tr', { children: ['session_date', 'open', 'high', 'low', 'close', 'volume', 'sma20', 'sma50'].map(key =>
          jsx('td', { children: row[key] ?? `Unavailable: ${row[`${key}_reason`]}` }, key)) }, row.session_date)) })
      ] }) })
    ] }) : null
  ] })
}

export default {
  id: 'frontier-market-analytics',
  name: 'Market Lake analytics',
  description: 'Read-only daily Market Lake charts.',
  register(ctx) {
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: '/frontier-market-analytics' },
      render: () => jsx(Page, { storage: ctx.storage }) })
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, order: 56,
      data: { codicon: 'graph', label: 'Market Lake analytics', path: '/frontier-market-analytics' } })
  }
}
