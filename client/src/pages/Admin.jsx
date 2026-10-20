import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from '../auth.jsx'
import AdminMovies from './admin/AdminMovies.jsx'
import AdminShows from './admin/AdminShows.jsx'
import AdminBookings from './admin/AdminBookings.jsx'
import AdminRevenue from './admin/AdminRevenue.jsx'
import './admin/admin.css'

export default function Admin() {
  const { user } = useAuth()
  if (user?.role !== 'admin') return <p className="alert">Admin access required.</p>

  return (
    <>
      <section className="hero hero-sm">
        <p className="eyebrow">Admin</p>
        <h1>Manage Marquee</h1>
      </section>

      <nav className="tabs">
        <NavLink to="/admin/movies">Movies</NavLink>
        <NavLink to="/admin/shows">Shows</NavLink>
        <NavLink to="/admin/bookings">Bookings</NavLink>
        <NavLink to="/admin/revenue">Revenue</NavLink>
      </nav>

      <Routes>
        <Route index element={<Navigate to="/admin/movies" replace />} />
        <Route path="movies" element={<AdminMovies />} />
        <Route path="shows" element={<AdminShows />} />
        <Route path="bookings" element={<AdminBookings />} />
        <Route path="revenue" element={<AdminRevenue />} />
      </Routes>
    </>
  )
}
