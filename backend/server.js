const express = require("express");
const cors = require("cors");
const pool = require("./database/db");
const initializeDatabase = require("./database/initDb");
const authRoutes = require("./routes/auth");
const profileRoutes = require("./routes/profile");
const bookingRoutes = require("./routes/booking");

require("dotenv").config();

const app = express();

// ✅ Middleware FIRST — before any routes
app.use(cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: false
}));
app.use(express.json());

// ✅ Routes AFTER middleware
app.use("/auth", authRoutes);
app.use("/profile", profileRoutes);
app.use("/booking", bookingRoutes);
app.get("/", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");
        res.json({
            message: "FanPark Backend Connected",
            databaseTime: result.rows[0].now,
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            message: "Database Connection Failed",
        });
    }
});

initializeDatabase();

app.listen(process.env.PORT, () => {
    console.log(`Server running on port ${process.env.PORT}`);
});