import { useState } from 'react'
import { useFetch } from '../../useFetch.js'
import { api, fmt } from '../../api.js'

const EMPTY = { title: '', duration_min: '', language: '' }

function MovieForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [form, setForm] = useState(initial)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    try {
      const ok = await onSubmit({ ...form, duration_min: Number(form.duration_min) })
      if (ok && !onCancel) setForm(EMPTY)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="form-row" onSubmit={submit}>
      <label className="grow">Title<input value={form.title} onChange={set('title')} maxLength={200} required /></label>
      <label>Minutes<input type="number" min="1" value={form.duration_min} onChange={set('duration_min')} required /></label>
      <label>Language<input value={form.language} onChange={set('language')} maxLength={50} required /></label>
      <button className="btn btn-sm" disabled={busy}>{submitLabel}</button>
      {onCancel && <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>Cancel</button>}
    </form>
  )
}

export default function AdminMovies() {
  const movies = useFetch('/movies')
  const [editing, setEditing] = useState(null)
  const [msg, setMsg] = useState(null)

  // run an admin call, show its result, then refresh the list
  async function run(fn, ok) {
    setMsg(null)
    try {
      await fn()
      setMsg({ ok: true, text: ok })
      setEditing(null)
      await movies.reload()
      return true
    } catch (err) {
      setMsg({ ok: false, text: err.message })
      return false
    }
  }

  const add = (body) => run(() => api('/admin/movies', { method: 'POST', body }), `Added “${body.title}”.`)
  const update = (id, body) =>
    run(() => api(`/admin/movies/${id}`, { method: 'PUT', body }), `Saved “${body.title}”.`)
  const remove = (m) => {
    if (!confirm(`Delete “${m.title}”?`)) return
    run(() => api(`/admin/movies/${m.movie_id}`, { method: 'DELETE' }), `Deleted “${m.title}”.`)
  }

  return (
    <>
      <section className="card panel">
        <h3>Add a movie</h3>
        <MovieForm initial={EMPTY} submitLabel="Add movie" onSubmit={add} />
      </section>

      {msg && <p className={msg.ok ? 'notice' : 'alert'}>{msg.text}</p>}
      {movies.error && <p className="alert">{movies.error.message}</p>}

      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr><th>#</th><th>Title</th><th>Runtime</th><th>Language</th><th /></tr>
          </thead>
          <tbody>
            {(movies.data || []).map((m) =>
              editing === m.movie_id ? (
                <tr key={m.movie_id}>
                  <td colSpan={5}>
                    <MovieForm
                      initial={{ title: m.title, duration_min: String(m.duration_min), language: m.language }}
                      submitLabel="Save"
                      onSubmit={(body) => update(m.movie_id, body)}
                      onCancel={() => setEditing(null)}
                    />
                  </td>
                </tr>
              ) : (
                <tr key={m.movie_id}>
                  <td className="muted">{m.movie_id}</td>
                  <td><strong>{m.title}</strong></td>
                  <td>{fmt.duration(m.duration_min)}</td>
                  <td>{m.language}</td>
                  <td className="actions">
                    <button className="btn btn-sm btn-ghost" onClick={() => setEditing(m.movie_id)}>Edit</button>
                    <button className="btn btn-sm btn-danger" onClick={() => remove(m)}>Delete</button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <p className="small muted">A movie that still has shows can’t be deleted. Delete its shows first.</p>
    </>
  )
}
