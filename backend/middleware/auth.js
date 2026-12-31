const { createClient } = require("@supabase/supabase-js");
const ws = require("ws");
const pool = require("../database/db");

// Service role client — verifies tokens server-side, never exposed to frontend
const supabaseAdmin = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    {
        realtime: {
            transport: ws,
        },
    }
);

const auth = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
        return res.status(401).json({ message: "Missing token" });
    }

    const token = authHeader.split(" ")[1];

    try {
        // 1. Verify the token with Supabase and get the auth user
        const { data, error } = await supabaseAdmin.auth.getUser(token);

        if (error || !data?.user) {
            return res.status(401).json({ message: "Invalid or expired token" });
        }

        const { id: supabaseUid, email, user_metadata } = data.user;

        // 2. Look up (or create) the matching row in our own users table
        let result = await pool.query(
            `SELECT id, name, email FROM users WHERE supabase_uid = $1`,
            [supabaseUid]
        );

        let user;
        if (result.rows.length === 0) {
            // First time we've seen this Supabase user — create their profile row
            const insertResult = await pool.query(
                `INSERT INTO users (supabase_uid, name, email)
                 VALUES ($1, $2, $3)
                 RETURNING id, name, email`,
                [
                    supabaseUid,
                    user_metadata?.full_name || user_metadata?.name || email.split("@")[0],
                    email,
                ]
            );
            user = insertResult.rows[0];
        } else {
            user = result.rows[0];
        }

        // 3. Attach to request — all controllers use req.user.id, unchanged
        req.user        = user;
        req.supabaseUid = supabaseUid;

        next();
    } catch (err) {
        console.error("Auth error:", err.message);
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

module.exports = auth;