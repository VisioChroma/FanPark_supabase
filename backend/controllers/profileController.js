const pool = require("../database/db");

const getProfile = async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT name, email, mobile, birthday FROM users WHERE id = $1",
            [req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ message: "User not found" });
        }
        res.json({ user: result.rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Failed to fetch profile" });
    }
};

const updateProfile = async (req, res) => {
    const { name, mobile, birthday } = req.body;
    try {
        const result = await pool.query(
            `UPDATE users
             SET name = COALESCE($1, name),
                 mobile = COALESCE($2, mobile),
                 birthday = COALESCE($3, birthday)
             WHERE id = $4
             RETURNING name, email, mobile, birthday`,
            [name, mobile, birthday, req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ message: "User not found" });
        }
        res.json({ user: result.rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Failed to update profile" });
    }
};

module.exports = { getProfile, updateProfile };