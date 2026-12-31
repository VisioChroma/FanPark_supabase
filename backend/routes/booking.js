const express = require("express");
const router  = express.Router();
const auth    = require("../middleware/auth");
const {
  holdSeat,
  createOrder,
  verifyPayment,
  getBookings,
  getSeats,
} = require("../controllers/bookingController");

router.get ("/seats",            auth, getSeats);       // GET  /booking/seats?matchId=1
router.post("/seat/hold",        auth, holdSeat);       // POST /booking/seat/hold
router.post("/payment/create",   auth, createOrder);    // POST /booking/payment/create
router.post("/payment/verify",   auth, verifyPayment);  // POST /booking/payment/verify
router.get ("/my",               auth, getBookings);    // GET  /booking/my

module.exports = router;