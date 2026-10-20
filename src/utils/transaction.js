// this file maintains the required ACID properties for all transacitons (no dirty read and allowd non repeatable reads )

const { pool } = require("../../db/db");

async function withTransaction(callback) {
  const client = await pool.getConnection();
  let broken = false;
  try {
    await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"); // by default sql has level : repeatable read
    await client.beginTransaction(); //BEGIN
    const result = await callback(client);
    await client.commit(); //COMMIT
    return result;
  } catch (err) {
    try {
      await client.rollback(); //ROLLBACK
    } catch (rollbackErr) {
      broken = true; // connection if broken destroy it on release
      console.error("ROLLBACK failed:", rollbackErr);
    }
    throw err;
  } finally {
    if (broken) {
      client.destroy();
    } else {
      client.release();
    }
  }
}

module.exports = { withTransaction };
