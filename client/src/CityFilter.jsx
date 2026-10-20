import { useEffect, useState } from 'react'
import { useFetch } from './useFetch.js'
import './filters.css'

// City pills for one movie, backed by GET /cinemas?movie_id=&city=.
// Reports the cinema ids of the picked city (null = all cities) to the parent.
export default function CityFilter({ movieId, onChange }) {
  const [city, setCity] = useState('')
  const all = useFetch(`/cinemas?movie_id=${movieId}`)
  const picked = useFetch(city ? `/cinemas?movie_id=${movieId}&city=${encodeURIComponent(city)}` : null)

  const cities = [...new Set((all.data || []).map((c) => c.city))]
  // ignore the previous city's result while the new one loads
  const cinemas = city && picked.data?.every((c) => c.city === city) ? picked.data : null

  useEffect(() => {
    onChange(cinemas ? cinemas.map((c) => c.cinema_id) : null)
  }, [cinemas, onChange])

  if (cities.length < 2) return null

  return (
    <div className="city-filter">
      <div className="pills">
        <button className={`pill ${city === '' ? 'on' : ''}`} onClick={() => setCity('')}>
          All cities
        </button>
        {cities.map((c) => (
          <button key={c} className={`pill ${city === c ? 'on' : ''}`} onClick={() => setCity(c)}>
            {c}
          </button>
        ))}
      </div>
      {cinemas && (
        <p className="small muted">
          {cinemas.length} {cinemas.length === 1 ? 'cinema' : 'cinemas'} in {city}:{' '}
          {cinemas.map((c) => `${c.name} (${c.show_count} ${c.show_count === 1 ? 'show' : 'shows'})`).join(', ')}
        </p>
      )}
    </div>
  )
}
