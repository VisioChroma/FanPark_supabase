const fs   = require("fs");
const path = require("path");
const pool = require("./db");

// ─── All green SVG section numbers from your stadium map ───
const GREEN_SECTIONS = [
  "122","123","124","125","126","127","128",
  "303","304","305","306",
  "321","322","323","324","325","326","327","328","329","330","331","332",
  "338","339","340","341","342","343","344"
];

const MATCH = {
  team1:      "Argentina",
  team2:      "Portugal",
  match_date: "2026-06-28 22:00:00",
  venue:      "La Bombonera",
  city:       "Buenos Aires",
  stage:      "Group Stage",
};

const SECTION = {
  name:  "Category A",
  price: 4500.00,
};

async function initializeDatabase() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Run all CREATE TABLE statements
    const sql = fs.readFileSync(path.join(__dirname, "init.sql"), "utf8");
    await client.query(sql);
    console.log("✅ Tables created.");

    // 2. Seed match — skip if already exists
    const matchCheck = await client.query(
      `SELECT id FROM matches WHERE team1 = $1 AND team2 = $2 LIMIT 1`,
      [MATCH.team1, MATCH.team2]
    );

    let matchId;

    if (matchCheck.rows.length > 0) {
      matchId = matchCheck.rows[0].id;
      console.log(`ℹ️  Match already exists (id=${matchId}), skipping seed.`);
    } else {
      const matchRes = await client.query(
        `INSERT INTO matches (team1, team2, match_date, venue, city, stage)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [MATCH.team1, MATCH.team2, MATCH.match_date, MATCH.venue, MATCH.city, MATCH.stage]
      );
      matchId = matchRes.rows[0].id;
      console.log(`✅ Match seeded (id=${matchId}).`);

      // 3. Seed section
      const sectionRes = await client.query(
        `INSERT INTO sections (match_id, name, price)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [matchId, SECTION.name, SECTION.price]
      );
      const sectionId = sectionRes.rows[0].id;
      console.log(`✅ Section seeded (id=${sectionId}).`);

      // 4. Seed every green SVG seat
      for (const seatNum of GREEN_SECTIONS) {
        await client.query(
          `INSERT INTO seats (section_id, match_id, seat_number, status)
           VALUES ($1, $2, $3, 'available')
           ON CONFLICT (section_id, seat_number) DO NOTHING`,
          [sectionId, matchId, seatNum]
        );
      }
      console.log(`✅ ${GREEN_SECTIONS.length} seats seeded.`);
    }

    await client.query("COMMIT");
    console.log("✅ Database initialization complete.");

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("❌ Database initialization failed — rolled back:");
    console.error(err);
  } finally {
    client.release();
  }
}

module.exports = initializeDatabase;