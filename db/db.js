require("dotenv").config();
const mysql = require("mysql2/promise");

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  connectionLimit: 10,
});

async function checkConnection() {
  const [rows] = await pool.query("SELECT NOW() AS now");
  // rows is an array of object like [{col_1:value,col_2:value....}] -----> index 0 : 1st row, index 1 :2nd row
  console.log("✅ Database connected at", rows[0].now);
}

module.exports = { pool, checkConnection };
