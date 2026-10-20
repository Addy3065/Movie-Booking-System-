const { pool } = require("../../db/db");

const getAllCinemas = async () => {
  const [rows] = await pool.query("SELECT * FROM cinemas ORDER BY city, name");
  return rows;
};

const getCinemaById = async (cinemaId) => {
  const [rows] = await pool.query(
    "SELECT * FROM cinemas WHERE cinema_id = ?",
    [cinemaId],
  );
  return rows[0];
};

// cinemas with upcoming shows of a movie, optionally only in one city
const getCinemasForMovie = async (movieId, city) => {
  const conditions = ["s.movie_id = ?", "s.show_time > NOW()"];
  const params = [movieId];

  if (city) {
    params.push(city);
    conditions.push("c.city = ?");
  }

  const [rows] = await pool.query(
    `SELECT c.cinema_id, c.name, c.city, COUNT(*) AS show_count
     FROM cinemas c
     JOIN screens sc ON sc.cinema_id = c.cinema_id
     JOIN shows s ON s.screen_id = sc.screen_id
     WHERE ${conditions.join(" AND ")}
     GROUP BY c.cinema_id, c.name, c.city
     ORDER BY c.city, c.name`,
    params,
  );
  return rows;
};

const getCinemasByCity = async (city) => {
  const [rows] = await pool.query(
    "SELECT * FROM cinemas WHERE city = ? ORDER BY name",
    [city],
  );
  return rows;
};

const getScreensByCinema = async (cinemaId) => {
  const [rows] = await pool.query(
    `SELECT screen_id, screen_name, total_seats
     FROM screens WHERE cinema_id = ? ORDER BY screen_name`,
    [cinemaId],
  );
  return rows;
};

module.exports = {
  getAllCinemas,
  getCinemaById,
  getCinemasForMovie,
  getCinemasByCity,
  getScreensByCinema,
};
