import { useState } from 'react'
import { useFetch } from '../../useFetch.js'
import { api, fmt } from '../../api.js'

const EMPTY = { movie_id: '', cinema_id: '', screen_id: '', show_time: '', base_price: '' }

// the server keeps show times in UTC; datetime-local is the admin's local time
const toServerTime = (local) => new Date(local).toISOString().slice(0, 19)

function ShowForm({ movies, onCreate }) {
  const cinemas = useFetch('/cinemas')
  const [form, setForm] = useState(EMPTY)
  const screens = useFetch(form.cinema_id ? `/cinemas/${form.cinema_id}/screens` : null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    const ok = await onCreate({
      movie_id: Number(form.movie_id),
      screen_id: Number(form.screen_id),
      show_time: toServerTime(form.show_time),
      base_price: form.base_price,
    })
    setBusy(false)
    if (ok) setForm({ ...EMPTY, movie_id: form.movie_id, cinema_id: form.cinema_id, screen_id: form.screen_id })
  }

  return (
    <form className="form-row" onSubmit={submit}>
      <label className="grow">Movie
        <select value={form.movie_id} onChange={set('movie_id')} required>
          <option value="">Choose…</option>
          {movies.map((m) => <option key={m.movie_id} value={m.movie_id}>{m.title}</option>)}
        </select>
      </label>
      <label className="grow">Cinema
        <select value={form.cinema_id} onChange={(e) => setForm({ ...form, cinema_id: e.target.value, screen_id: '' })} required>
          <option value="">Choose…</option>
          {(cinemas.data || []).map((c) => (
            <option key={c.cinema_id} value={c.cinema_id}>{c.name}, {c.city}</option>
          ))}
        </select>
      </label>
      <label>Screen
        <select value={form.screen_id} onChange={set('screen_id')} required disabled={!form.cinema_id}>
          <option value="">Choose…</option>
          {form.cinema_id && (screens.data || []).map((s) => (
            <option key={s.screen_id} value={s.screen_id}>{s.screen_name}</option>
          ))}
        </select>
      </label>
      <label>Starts<input type="datetime-local" value={form.show_time} onChange={set('show_time')} required /></label>
      <label>Base price (₹)<input type="number" min="1" step="0.01" value={form.base_price} onChange={set('base_price')} required /></label>
      <button className="btn btn-sm" disabled={busy}>Add show</button>
    </form>
  )
}

export default function AdminShows() {
  const movies = useFetch('/movies')
  const [movieId, setMovieId] = useState('')
  const shows = useFetch(`/admin/reports/shows${movieId ? `?movie_id=${movieId}` : ''}`)
  const [msg, setMsg] = useState(null)

  async function run(fn, ok) {
    setMsg(null)
    try {
      await fn()
      setMsg({ ok: true, text: ok })
      await shows.reload()
      return true
    } catch (err) {
      setMsg({ ok: false, text: err.message })
      return false
    }
  }

  const create = (body) => run(() => api('/admin/shows', { method: 'POST', body }), 'Show added.')
  const remove = (s) => {
    if (!confirm(`Delete the ${fmt.date(s.show_time)} ${fmt.time(s.show_time)} show of “${s.movie_title}”?`)) return
    run(() => api(`/admin/shows/${s.show_id}`, { method: 'DELETE' }), 'Show deleted.')
  }

  const now = new Date()

  return (
    <>
      <section className="card panel">
        <h3>Add a show</h3>
        <ShowForm movies={movies.data || []} onCreate={create} />
      </section>

      {msg && <p className={msg.ok ? 'notice' : 'alert'}>{msg.text}</p>}

      <div className="toolbar">
        <label>Movie
          <select value={movieId} onChange={(e) => setMovieId(e.target.value)}>
            <option value="">All movies</option>
            {(movies.data || []).map((m) => <option key={m.movie_id} value={m.movie_id}>{m.title}</option>)}
          </select>
        </label>
        <span className="small muted">{shows.data ? `${shows.data.shows.length} shows` : ''}</span>
      </div>

      {shows.error && <p className="alert">{shows.error.message}</p>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr><th>#</th><th>Movie</th><th>Cinema</th><th>When</th><th>Booked</th><th>Held</th><th>Seat revenue</th><th /></tr>
          </thead>
          <tbody>
            {(shows.data?.shows || []).map((s) => (
              <tr key={s.show_id} className={new Date(s.show_time) < now ? 'past' : ''}>
                <td className="muted">{s.show_id}</td>
                <td><strong>{s.movie_title}</strong></td>
                <td>{s.cinema_name}<span className="muted"> · {s.screen_name}</span></td>
                <td>{fmt.date(s.show_time)}, {fmt.time(s.show_time)}</td>
                <td>{s.booked_seats}/{s.total_seats}<span className="muted"> ({s.occupancy_pct ?? 0}%)</span></td>
                <td>{s.held_seats}</td>
                <td>{fmt.money(s.seat_revenue)}</td>
                <td className="actions">
                  <button className="btn btn-sm btn-danger" onClick={() => remove(s)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        Shows with bookings or seats on hold can’t be deleted. Shows can’t be edited (the API has no update endpoint), so delete and re-add one to change it.
      </p>
    </>
  )
}
