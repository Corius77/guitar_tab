import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getCoopNews } from '../../api/coop'
import { useCoop } from '../../context/CoopContext'
import { ago, newsLink, newsText } from '../../utils/coopNews'

// Nowości od kolegi. onlyUnseen + limit = skrót na ekranie „Dziś”.
export default function CoopNews({ onlyUnseen = false, limit, empty }) {
  const { version, unseen, markSeen } = useCoop()
  const [news, setNews] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => getCoopNews()
    .then(({ data }) => { setNews(data.news); setError('') })
    .catch(() => setError('Nie udało się wczytać nowości.')), [])
  useEffect(() => { load() }, [load, version])

  if (error) return <p className="coop-error">{error}</p>
  if (!news) return <div className="spinner" />
  const list = (onlyUnseen ? news.filter(n => !n.seen) : news).slice(0, limit)
  if (!list.length) return empty || null

  return (
    <>
      {!onlyUnseen && unseen > 0 && (
        <div className="coop-news-head">
          <span className="coop-muted">Nieprzeczytane: {unseen}</span>
          <button className="coop-btn" onClick={() => markSeen(null).then(load)}>Oznacz wszystko jako przeczytane</button>
        </div>
      )}
      <ul className="coop-news">
        {list.map(n => {
          const t = newsText(n)
          return (
            <li key={n.id}>
              <Link to={newsLink(n)} className={`coop-news-item ${n.seen ? '' : 'coop-news-item--new'}`}
                onClick={() => { if (!n.seen) markSeen([n.id]) }}>
                <span className="coop-news-main">
                  <span className="coop-news-lead"><b>{n.peer}</b> · {t.lead}</span>
                  <span className="coop-news-body">{t.body}</span>
                </span>
                <span className="coop-muted">{ago(n.created_at)}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </>
  )
}
