const express = require("express");
const router = express.Router();
const {
  listCinemas,
  showCinema,
  listScreens,
} = require("../controllers/cinemaController");

router.get("/", listCinemas); // GET /api/cinemas  or  /api/cinemas?movie_id=5&city=Pune
router.get("/:id", showCinema); // GET /api/cinemas/:id
router.get("/:id/screens", listScreens); // GET /api/cinemas/:id/screens

module.exports = router;
