import { useState } from 'react'
import { useFetch } from '../../useFetch.js'
import { fmt } from '../../api.js'

const PAGE = 25

export default function AdminBookings() {
  const [filters, setFilters] = useState({ status: '', from: '', to: '' })
  const [offset, setOffset] = useState(0)

  const params = new URLSearchParams({ limit: PAGE, offset })
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v)
  const { data, error, loading } = useFetch(`/admin/bookings?${params}`)

  const set = (k) => (e) => {
    setFilters({ ...filters, [k]: e.target.value })
    setOffset(0)
  }

  return (
    <>
      <div className="toolbar">
        <label>Status
          <select value={filters.status} onChange={set('status')}>
            <option value="">Any</option>
            <option value="confirmed">Confirmed</option>
            <option value="pending">Pending</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
        <label>Booked from<input type="date" value={filters.from} onChange={set('from')} /></label>
        <label>to<input type="date" value={filters.to} onChange={set('to')} /></label>
      </div>

      {error && <p className="alert">{error.message}</p>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr><th>#</th><th>Booked</th><th>Customer</th><th>Show</th><th>Seats</th><th>Amount</th><th>Status</th><th>Payment</th></tr>
          </thead>
          <tbody>
            {(data?.bookings || []).map((b) => (
              <tr key={b.booking_id}>
                <td className="muted">{b.booking_id}</td>
                <td>{fmt.date(b.booking_time)}, {fmt.time(b.booking_time)}</td>
                <td>{b.user_name}<div className="small muted">{b.email}</div></td>
                <td>
                  {b.movie_title || '—'}
                  {b.show_time && (
                    <div className="small muted">
                      {b.cinema_name} · {fmt.date(b.show_time)}, {fmt.time(b.show_time)}
                    </div>
                  )}
                </td>
                <td>{b.seats.join(', ') || '—'}</td>
                <td>{fmt.money(b.total_amount)}</td>
                <td><span className={`badge ${b.status}`}>{b.status}</span></td>
                <td className="muted">{b.payment_status || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && data?.bookings.length === 0 && <p className="muted empty">No bookings match.</p>}
      </div>

      <div className="pager">
        <button className="btn btn-sm btn-ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          ← Newer
        </button>
        <span className="small muted">
          {data && data.count > 0 ? `${offset + 1}–${offset + data.count}` : ''}
        </span>
        <button className="btn btn-sm btn-ghost" disabled={!data || data.count < PAGE} onClick={() => setOffset(offset + PAGE)}>
          Older →
        </button>
      </div>
    </>
  )
}
