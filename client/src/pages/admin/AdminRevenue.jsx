import { useFetch } from '../../useFetch.js'
import { fmt } from '../../api.js'

export default function AdminRevenue() {
  const { data, error, loading } = useFetch('/admin/reports/revenue')
  const movies = data?.movies || []
  const total = movies.reduce((sum, m) => sum + Number(m.revenue), 0)
  const paid = movies.reduce((sum, m) => sum + Number(m.paid_bookings), 0)

  return (
    <>
      {error && <p className="alert">{error.message}</p>}
      {!loading && !error && (
        <div className="stats">
          <div className="card stat"><span className="small muted">Total revenue</span><strong>{fmt.money(total)}</strong></div>
          <div className="card stat"><span className="small muted">Paid bookings</span><strong>{paid}</strong></div>
        </div>
      )}

      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr><th>Movie</th><th className="num">Paid bookings</th><th className="num">Revenue</th></tr>
          </thead>
          <tbody>
            {movies.map((m) => (
              <tr key={m.movie_id}>
                <td><strong>{m.title}</strong></td>
                <td className="num">{m.paid_bookings}</td>
                <td className="num">{fmt.money(m.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">Counts successful payments only. Per-show occupancy and seat revenue are on the Shows tab.</p>
    </>
  )
}
