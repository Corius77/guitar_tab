import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rampColorCss } from '../utils/practiceHeat'
import { beatAtPoint, bendLabel, GAP, layoutScore, xInBar } from './layout'
import './TabView.css'

// Widok własnego silnika tabów (eksperyment, przełącznik G). Rysuje SVG per system; odtwarzaniem,
// pętlą i klikami dalej rządzi AlphaTabPlayer — stąd idą tylko beaty spod myszy (onPointer).

const REST_NAMES = { 8: 1, 16: 2, 32: 3, 64: 4 }

function Rest({ x, y, dur }) {
  if (dur <= 1) return <rect className="te-ink" x={x - 6} y={y - GAP / 2} width="12" height="5" />
  if (dur === 2) return <rect className="te-ink" x={x - 6} y={y + GAP / 2 - 5} width="12" height="5" />
  if (dur === 4) return <path className="te-stroke" d={`M${x - 3} ${y - 11}l6 7l-5 5l6 7q-8 -2 -4 5`} />
  const n = REST_NAMES[dur] ?? 4
  const h = 6 + n * 6
  return (
    <g>
      <path className="te-stroke" d={`M${x + 4} ${y - h / 2}l-5 ${h}`} />
      {Array.from({ length: n }, (_, i) => {
        const ry = y - h / 2 + i * 6
        return (
          <g key={i}>
            <circle className="te-ink" cx={x - 3 - i} cy={ry + 1} r="2" />
            <path className="te-stroke te-thin" d={`M${x - 3 - i} ${ry + 2}q4 2 ${6.4 - i * 0.6} -2`} />
          </g>
        )
      })}
    </g>
  )
}

/** Linie strun z przerwami na cyfry — wyglądają czyściej niż cyfra na podkładce. */
function stringPath(s, sys) {
  let d = ''
  for (let r = 0; r < s.n; r++) {
    const y = r * GAP
    const holes = []
    for (const b of s.beats) for (const n of b.notes) if (n.y === y) holes.push([b.x - n.w / 2 - 2.5, b.x + n.w / 2 + 2.5])
    holes.sort((a, b) => a[0] - b[0])
    let x = sys.bars[0].x
    for (const [a, b] of holes) {
      if (a > x) d += `M${x} ${y}H${a}`
      x = Math.max(x, b)
    }
    if (x < sys.right) d += `M${x} ${y}H${sys.right}`
  }
  return d
}

function Rhythm({ s }) {
  const y0 = s.bottom + 10
  const y1 = y0 + 18
  const beamed = new Set(s.groups.filter(g => g.items.length > 1).flatMap(g => g.items))
  const levels = (d) => Math.max(0, Math.log2(d) - 2)
  return (
    <g className="te-rhythm">
      {s.rhythm.map((b, i) => {
        if (b.rest) return null
        return (
          <g key={i}>
            {b.dur >= 2 && <path className="te-stroke" d={`M${b.x} ${b.dur === 2 ? y0 + 8 : y0}V${y1}`} />}
            {b.dur > 4 && !beamed.has(b) && Array.from({ length: levels(b.dur) }, (_, k) => (
              <path key={k} className="te-stroke" d={`M${b.x} ${y1 - k * 5}q6 -2 6 -8`} />
            ))}
            {Array.from({ length: b.dots }, (_, k) => <circle key={k} className="te-ink" cx={b.x + 5 + k * 4} cy={y1 - 6} r="1.4" />)}
          </g>
        )
      })}
      {s.groups.filter(g => g.items.length > 1).map((g, i) => {
        const it = g.items
        const out = [<path key="m" className="te-beam" d={`M${it[0].x - 0.6} ${y1}H${it[it.length - 1].x + 0.6}`} />]
        for (let lv = 2; lv <= 5; lv++) {
          const y = y1 - (lv - 1) * 5
          it.forEach((b, k) => {
            if (levels(b.dur) < lv) return
            const next = it[k + 1]
            const prev = it[k - 1]
            if (next && levels(next.dur) >= lv) out.push(<path key={`${lv}-${k}`} className="te-beam" d={`M${b.x - 0.6} ${y}H${next.x + 0.6}`} />)
            else if (!prev || levels(prev.dur) < lv) out.push(<path key={`${lv}-${k}`} className="te-beam" d={`M${b.x} ${y}h${prev ? -7 : 7}`} />)
          })
        }
        return <g key={i}>{out}</g>
      })}
      {tuplets(s.rhythm).map((t, i) => (
        <text key={`t${i}`} className="te-tuplet" x={(t.x0 + t.x1) / 2} y={y1 + 11}>{t.n}</text>
      ))}
    </g>
  )
}

function tuplets(list) {
  const out = []
  let cur = null
  for (const b of list) {
    const g = b.beat.tupletGroup
    if (!b.tuplet) { cur = null; continue }
    if (cur && g && cur.g === g) cur.x1 = b.x
    else out.push(cur = { g, n: b.tuplet, x0: b.x, x1: b.x })
  }
  return out
}

function Bend({ b, top }) {
  const max = Math.max(...b.pts)
  const last = b.pts[b.pts.length - 1]
  const pre = b.pts[0] > 0
  const x = b.x + 2
  const tip = x + (pre ? 3 : 11)
  const head = (hx, hy, dir) => `M${hx - 3} ${hy + 5 * dir}L${hx} ${hy}L${hx + 3} ${hy + 5 * dir}`
  if (max <= 0) return null
  return (
    <g className="te-bend">
      {/* sam release zaczyna się już podciągnięty — strzałka tylko w dół */}
      {b.type !== 3 && <path d={pre ? `M${tip} ${b.y - 7}V${top}` : `M${x} ${b.y - 1}Q${tip} ${b.y - 2} ${tip} ${top}`} />}
      {b.type !== 3 && <path d={head(tip, top, 1)} />}
      {b.type !== 3 && <text x={tip} y={top - 3}>{bendLabel(max)}</text>}
      {last < max && <path d={`M${tip} ${top}Q${tip + 10} ${top + 1} ${tip + 10} ${b.y - 6}${head(tip + 10, b.y - 6, -1)}`} />}
    </g>
  )
}

function Stave({ s, sys, si, showName }) {
  const h = (s.n - 1) * GAP
  return (
    <g>
      {showName && <text className="te-track" x={sys.bars[0].x} y={s.nameY}>{s.track.name}</text>}
      {s.runs.map((r, i) => {
        const y = s.lanes[r.lane]
        if (r.lane === 'vib') {
          let d = `M${r.x0 + 2} ${y - 3}`
          for (let x = r.x0 + 2; x < r.x1 + 4; x += 6) d += 'q1.5 -4 3 0t3 0'
          return <path key={i} className="te-stroke te-vib" d={d} />
        }
        const lw = r.label.length * 5.6 + 5
        const span = r.open !== undefined && (r.lane === 'pm' || r.lane === 'ring')
        return (
          <g key={i} className={`te-lane te-lane--${r.lane}`}>
            <text x={span ? r.x0 : r.x0} y={y} textAnchor={span || r.lane === 'text' || r.lane === 'chord' ? 'start' : 'middle'}>{r.label}</text>
            {span && r.n > 1 && r.x1 - r.x0 > lw + 6 && <path d={`M${r.x0 + lw} ${y - 3.5}H${r.x1}`} strokeDasharray="3 3" />}
            {span && r.n > 1 && r.x1 - r.x0 > lw + 6 && <path d={`M${r.x1} ${y - 7}v7`} />}
          </g>
        )
      })}
      <g transform={`translate(0 ${s.y})`}>
        <path className="te-strings" d={stringPath(s, sys)} />
        {si === 0 && !s.staff.isPercussion && s.staff.tuning.map((t, i) => (
          <text key={i} className="te-tuning" x={sys.bars[0].x - 6} y={i * GAP + 3}>
            {['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][((t % 12) + 12) % 12]}
          </text>
        ))}
        {s.beats.map((b, i) => (b.rest
          ? <Rest key={i} x={b.x} y={h / 2} dur={b.fullBar ? 1 : b.dur} />
          : b.notes.map((n, k) => (
            <text key={`${i}-${k}`} x={b.x} y={n.y + 4.8}
              className={`te-fret${n.kind ? ` te-fret--${n.kind}` : ''}${b.grace ? ' te-fret--grace' : ''}${n.accent ? ' te-fret--accent' : ''}`}>{n.text}</text>
          ))))}
        {sys.arcs.filter(a => sys.staves[a.stave] === s).map((a, i) => {
          const y = Math.min(a.y, a.y2) - 6.5
          const x0 = a.x0 - 2
          const x1 = Math.max(a.x1 + 2, x0 + 8)
          const up = Math.min(8, 3 + (x1 - x0) / 14)
          return (
            <g key={i} className="te-arc">
              <path d={`M${x0} ${y}Q${(x0 + x1) / 2} ${y - up} ${x1} ${y}`} />
              {a.label && <text x={(x0 + x1) / 2} y={y - up / 2 - 2}>{a.label}</text>}
            </g>
          )
        })}
        {sys.slides.filter(a => sys.staves[a.stave] === s).map((a, i) => (
          <path key={i} className="te-stroke" d={`M${a.x0 + 2} ${a.y + 4 * a.dir}L${Math.max(a.x1 - 2, a.x0 + 7)} ${(a.y2 ?? a.y) - 4 * a.dir}`} />
        ))}
        {s.bends.map((b, i) => <Bend key={i} b={b} top={s.bendY - s.y + 5} />)}
      </g>
      <Rhythm s={s} />
    </g>
  )
}

const System = memo(function System({ sys, si, multi }) {
  const { y0, y1 } = sys
  return (
    <svg className="te-svg" width="100%" height={sys.h} aria-hidden="true">
      {sys.bars.map((b) => {
        const mb = b.mb
        const tempo = mb.tempoAutomations?.[0]
        const label = mb.section?.text || mb.section?.marker
        const end = b.x + b.w
        const alt = [0, 1, 2, 3, 4, 5, 6, 7].filter(i => mb.alternateEndings & (1 << i)).map(i => `${i + 1}.`).join(' ')
        const prevAlt = mb.previousMasterBar?.alternateEndings
        const dots = (x) => sys.staves.map((s, i) => {
          const m = s.y + (s.n - 1) * GAP / 2
          return <g key={i}><circle className="te-ink" cx={x} cy={m - GAP} r="2.2" /><circle className="te-ink" cx={x} cy={m + GAP} r="2.2" /></g>
        })
        return (
          <g key={b.index}>
            {(label || tempo) && (
              <text className="te-section" x={b.x + 1} y={sys.sectionY}>
                {label}{tempo && <tspan className="te-tempo" dx={label ? 10 : 0}>♩ = {Math.round(tempo.value)}</tspan>}
              </text>
            )}
            {alt && (
              <g className="te-volta">
                <path d={`M${b.x + 1} ${sys.voltaY + 11}${prevAlt === mb.alternateEndings ? `M${b.x + 1} ${sys.voltaY}` : `V${sys.voltaY}`}H${end - 2}`} />
                {prevAlt !== mb.alternateEndings && <text x={b.x + 6} y={sys.voltaY + 11}>{alt}</text>}
              </g>
            )}
            <text className="te-barnum" x={b.x + 1} y={sys.numY}>{b.index + 1}</text>
            {mb.isRepeatStart ? (
              <g>
                <path className="te-thick" d={`M${b.x + 1.5} ${y0}V${y1}`} />
                <path className="te-barline" d={`M${b.x + 6} ${y0}V${y1}`} />
                {dots(b.x + 11)}
              </g>
            ) : <path className="te-barline" d={`M${b.x} ${y0}V${y1}`} />}
            {b === sys.bars[sys.bars.length - 1] && mb.repeatCount === 0 && <path className="te-barline" d={`M${end} ${y0}V${y1}`} />}
            {mb.repeatCount > 0 && (
              <g>
                {dots(end - 11)}
                <path className="te-barline" d={`M${end - 6} ${y0}V${y1}`} />
                <path className="te-thick" d={`M${end - 1.5} ${y0}V${y1}`} />
                {mb.repeatCount > 2 && <text className="te-repeat" x={end - 2} y={sys.numY}>×{mb.repeatCount}</text>}
              </g>
            )}
            {b.showTs && sys.staves.map((s, i) => {
              const m = s.y + (s.n - 1) * GAP / 2
              return (
                <g key={i} className="te-ts">
                  <text x={b.tsX} y={m - 3}>{mb.timeSignatureNumerator}</text>
                  <text x={b.tsX} y={m + 17}>{mb.timeSignatureDenominator}</text>
                </g>
              )
            })}
          </g>
        )
      })}
      {sys.staves.map((s, i) => <Stave key={i} s={s} sys={sys} si={si} showName={multi && si === 0 && s.first} />)}
    </svg>
  )
})

/** Ślady: pasek pod taktem. Ta sama skala co w widoku alphaTaba. */
const Heat = memo(function Heat({ sys, heat }) {
  if (!heat) return null
  return sys.bars.map(b => {
    const t = heat.at(b.index + 1)
    if (t <= 0 && !heat.markCold) return null
    return <i key={b.index} className={`te-heat ${t > 0 ? '' : 'te-heat--cold'}`}
      style={{ left: b.x + 1, width: b.w - 2, top: sys.heatY, background: t > 0 ? rampColorCss(t) : undefined }} />
  })
})

function LoopRange({ sys, loop }) {
  const inside = loop && sys.bars.filter(b => b.index + 1 >= loop.start && b.index + 1 <= loop.end)
  if (!inside?.length) return null
  const a = inside[0]
  const z = inside[inside.length - 1]
  return <i className={`te-loop ${loop.on ? 'te-loop--on' : ''} ${a.index + 1 === loop.start ? 'te-loop--first' : ''} ${z.index + 1 === loop.end ? 'te-loop--last' : ''}`}
    style={{ left: a.x, width: z.x + z.w - a.x, top: sys.y0 - 10, height: sys.y1 - sys.y0 + 20 }} />
}

const EXTRAPOLATE_MS = 250   // tyle kursor jedzie sam między zdarzeniami pozycji

/**
 * @param heat { at(takt) → 0–1, markCold } albo null
 * @param loop { start, end, on } albo null
 * @param getOrder takty w kolejności grania (barTimeline)
 * @param getPosition () → { tick, playing, tempo }
 * @param onPointer (typ: 'Down'|'Move'|'Up', beat, event)
 */
const TabView = forwardRef(function TabView({ score, tracks, heat, loop, notes, onNote, getOrder, getPosition, onPointer }, ref) {
  const rootRef = useRef(null)
  const cursorRef = useRef(null)
  const barRef = useRef(null)
  const [width, setWidth] = useState(0)

  useLayoutEffect(() => {
    const el = rootRef.current
    const read = () => setWidth(Math.floor(el.clientWidth))
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const layout = useMemo(() => (width > 200 ? layoutScore(score, tracks, width, notes) : null), [score, tracks, width, notes])
  const live = useRef({})
  live.current.layout = layout
  live.current.getOrder = getOrder
  live.current.getPosition = getPosition

  const api = useRef(null)
  if (!api.current) {
    const st = { pos: null, at: 0, raf: 0, sys: -1 }
    const scroller = () => rootRef.current?.closest('.app-main') || document.scrollingElement
    const scrollToSystem = (sys, smooth = true) => {
      const root = rootRef.current
      const sc = scroller()
      if (!root || !sc) return
      const top = root.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop + sys.y - 70
      sc.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
    }
    const draw = (follow) => {
      const { layout: l, getOrder: order } = live.current
      if (!l || !st.pos || !cursorRef.current) return
      const { tick, playing, tempo } = st.pos
      const ahead = playing ? Math.min(EXTRAPOLATE_MS, performance.now() - st.at) * tempo * 960 / 60000 : 0
      const t = tick + ahead
      const list = order()
      let i = list.length - 1
      while (i > 0 && t < list[i].start) i--
      const o = list[i]
      const bar = o && l.bars[o.bar - 1]
      if (!bar) return
      const sys = l.systems[bar.sys]
      const h = sys.y1 - sys.y0 + 20
      const y = sys.y + sys.y0 - 10
      cursorRef.current.style.cssText = `transform:translate(${xInBar(bar, t - o.start).toFixed(1)}px,${y}px);height:${h}px`
      barRef.current.style.cssText = `transform:translate(${bar.x}px,${y}px);width:${bar.w}px;height:${h}px`
      if (st.sys !== bar.sys) {
        st.sys = bar.sys
        if (follow && playing) scrollToSystem(sys)
      }
    }
    const loopFrame = () => {
      draw(true)
      st.raf = st.pos?.playing ? requestAnimationFrame(loopFrame) : 0
    }
    api.current = {
      setPosition(tick, playing, tempo) {
        st.pos = { tick, playing, tempo: tempo || 120 }
        st.at = performance.now()
        if (playing && !st.raf) st.raf = requestAnimationFrame(loopFrame)
        else if (!playing) draw(false)
      },
      redraw() {
        const p = live.current.getPosition?.()
        if (p) this.setPosition(p.tick, p.playing, p.tempo)
      },
      scrollToCursor() {
        this.redraw()
        draw(false)
        const sys = live.current.layout?.systems[st.sys]
        if (sys) scrollToSystem(sys)
      },
      beatAt(clientX, clientY) {
        const r = rootRef.current?.getBoundingClientRect()
        return r && live.current.layout ? beatAtPoint(live.current.layout, clientX - r.left, clientY - r.top) : null
      },
      stop() { cancelAnimationFrame(st.raf); st.raf = 0 },
    }
  }
  useImperativeHandle(ref, () => api.current, [])
  useEffect(() => { api.current.redraw() }, [layout])
  useEffect(() => () => api.current.stop(), [])

  const send = (type) => (e) => {
    if (type === 'Down' && (e.button !== 0 || e.target.closest('.te-note'))) return
    const beat = api.current.beatAt(e.clientX, e.clientY)
    if (beat) onPointer(type, beat, e.nativeEvent)
  }

  return (
    <div ref={rootRef} className="te-root" style={{ height: layout?.height ?? 320 }}
      onMouseDown={send('Down')} onMouseMove={send('Move')} onMouseUp={send('Up')}>
      <div ref={barRef} className="te-curbar" />
      {layout?.systems.map((sys, i) => (
        <div key={i} className="te-system" style={{ top: sys.y, height: sys.h }}>
          <LoopRange sys={sys} loop={loop} />
          <Heat sys={sys} heat={heat} />
          <System sys={sys} si={i} multi={layout.staves.length > 1} />
          {sys.noteY != null && sys.bars.filter(b => notes[b.index + 1]).map(b => (
            <button key={b.index} className="te-note" style={{ left: b.x + 1, top: sys.noteY, maxWidth: b.w - 6 }}
              title={`Takt ${b.index + 1}: ${notes[b.index + 1]}\n(klik — edytuj)`} onClick={() => onNote(b.index + 1)}>{notes[b.index + 1]}</button>
          ))}
        </div>
      ))}
      <div ref={cursorRef} className="te-cursor" />
    </div>
  )
})

export default TabView
