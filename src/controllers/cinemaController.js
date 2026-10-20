const {
  getAllCinemas,
  getCinemaById,
  getCinemasForMovie,
  getCinemasByCity,
  getScreensByCinema,
} = require("../queries/cinemaQueries");
const { httpError } = require("../utils/httpError");
const { parsePositiveInt, parseString } = require("../utils/validate");

const listCinemas = async (req, res) => {
  const { movie_id, city } = req.query;
  const movieId =
    movie_id === undefined ? undefined : parsePositiveInt(movie_id, "movie_id");
  const cityFilter =
    city === undefined ? undefined : parseString(city, "city", { max: 100 });

  let cinemas;
  if (movieId) {
    cinemas = await getCinemasForMovie(movieId, cityFilter);
  } else if (cityFilter) {
    cinemas = await getCinemasByCity(cityFilter);
  } else {
    cinemas = await getAllCinemas();
  }
  res.json(cinemas);
};

const showCinema = async (req, res) => {
  const id = parsePositiveInt(req.params.id, "id");
  const cinema = await getCinemaById(id);
  if (!cinema) {
    throw httpError(404, "Cinema not found");
  }
  res.json(cinema);
};

const listScreens = async (req, res) => {
  const id = parsePositiveInt(req.params.id, "id");
  const cinema = await getCinemaById(id);
  if (!cinema) {
    throw httpError(404, "Cinema not found");
  }
  res.json(await getScreensByCinema(id));
};

module.exports = { listCinemas, showCinema, listScreens };
