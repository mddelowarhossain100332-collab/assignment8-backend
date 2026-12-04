require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
const { createRemoteJWKSet, jwtVerify } = require("jose");

const app = express();

// const allowedOrigins = [
//   ...(process.env.CLIENT_ORIGIN || "").split(","),
//   "https://assignment8-frontend-zeta.vercel.app",
//   "http://localhost:3000",
//   "http://localhost:5173",
// ]
//   .map((o) => o.trim().replace(/\/+$/, ""))
//   .filter(Boolean);

// const corsOptions = {
//   origin: (origin, callback) => {
//     if (!origin) return callback(null, true);
//     const cleanOrigin = origin.trim().replace(/\/+$/, "");
//     if (allowedOrigins.includes(cleanOrigin)) {
//       return callback(null, true);
//     }
//     return callback(null, false);
//   },
//   credentials: true,
//   methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
//   allowedHeaders: ["Content-Type", "Authorization"],
//   optionsSuccessStatus: 204,
// };


app.use(cors({
  origin:["https://assignment8-frontend-zeta.vercel.app","http://localhost:3000","http://localhost:5173"],
  credentials:true,
}));
app.use((req, res, next) => {
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json());

const client = new MongoClient(process.env.MONGODB_URI);
let db, events, joins;
async function init() {
  if (db) return;
  await client.connect();
  db = client.db(process.env.DB_NAME || "assignmentScic");
  events = db.collection("events");
  joins = db.collection("joinedEvents");
  await joins.createIndex({ eventId: 1, userEmail: 1 }, { unique: true });
  await events.createIndex({ eventDate: 1 });
}
app.use(async (_req, res, next) => {
  try { await init(); next(); } catch (e) { res.status(500).json({ message: "Database connect hoyni" }); }
});


const JWKS = createRemoteJWKSet(new URL(`${process.env.AUTH_URL}/api/auth/jwks`));
async function auth(req, res, next) {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "Token nai" });
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: process.env.AUTH_URL });
    if (!payload.email) throw new Error("no email");
    req.user = { email: payload.email, name: payload.name, image: payload.image };
    next();
  } catch {
    res.status(401).json({ message: "Token valid na ba expire hoyeche" });
  }
}


const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const TYPES = ["Cleanup", "Plantation", "Donation", "Blood Donation", "Education", "Food Distribution", "Other"];
function validate(b) {
  const e = [];
  if (!b.title?.trim() || b.title.trim().length < 5) e.push("Title kompokkhe 5 character hote hobe");
  if (!b.description?.trim() || b.description.trim().length < 20) e.push("Description kompokkhe 20 character hote hobe");
  if (!TYPES.includes(b.eventType)) e.push("Event type valid na");
  if (!/^https?:\/\/.+/i.test(b.thumbnail || "")) e.push("Thumbnail valid URL hote hobe");
  if (!b.location?.trim()) e.push("Location lagbe");
  const d = new Date(b.eventDate);
  if (isNaN(d) || d < startOfToday()) e.push("Event date future er hote hobe");
  return e;
}
const pick = (b) => ({
  title: b.title.trim(), description: b.description.trim(), eventType: b.eventType,
  thumbnail: b.thumbnail.trim(), location: b.location.trim(), eventDate: new Date(b.eventDate),
});
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);


app.get("/", (_req, res) => res.json({ ok: true, name: "Social Events API" }));


app.get("/events", async (req, res) => {
  const q = { eventDate: { $gte: startOfToday() } };
  if (req.query.type && req.query.type !== "all") q.eventType = req.query.type;
  if (req.query.search) q.title = { $regex: req.query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  let cur = events.find(q).sort({ eventDate: 1 });
  const limit = parseInt(req.query.limit);
  if (limit > 0) cur = cur.limit(limit);
  res.json(await cur.toArray());
});


app.get("/events/:id", async (req, res) => {
  const _id = oid(req.params.id);
  if (!_id) return res.status(400).json({ message: "Invalid id" });
  const ev = await events.findOne({ _id });
  if (!ev) return res.status(404).json({ message: "Event pawa jayni" });
  ev.participants = await joins.countDocuments({ eventId: _id });
  res.json(ev);
});

app.post("/events", auth, async (req, res) => {
  const errors = validate(req.body);
  if (errors.length) return res.status(400).json({ message: errors[0], errors });
  const doc = { ...pick(req.body), creatorEmail: req.user.email, creatorName: req.user.name, createdAt: new Date() };
  const r = await events.insertOne(doc);
  res.status(201).json({ _id: r.insertedId, ...doc });
});

app.get("/my-events", auth, async (req, res) => {
  res.json(await events.find({ creatorEmail: req.user.email }).sort({ eventDate: 1 }).toArray());
});


async function ownEvent(req, res) {
  const _id = oid(req.params.id);
  if (!_id) { res.status(400).json({ message: "Invalid id" }); return null; }
  const ev = await events.findOne({ _id });
  if (!ev) { res.status(404).json({ message: "Event pawa jayni" }); return null; }
  if (ev.creatorEmail !== req.user.email) { res.status(403).json({ message: "Shudhu nijer event edit/delete kora jabe" }); return null; }
  return ev;
}

app.put("/events/:id", auth, async (req, res) => {
  const ev = await ownEvent(req, res); if (!ev) return;
  const errors = validate(req.body);
  if (errors.length) return res.status(400).json({ message: errors[0], errors });
  const data = pick(req.body);
  await events.updateOne({ _id: ev._id }, { $set: data });
  await joins.updateMany({ eventId: ev._id }, { $set: { eventTitle: data.title, eventDate: data.eventDate, thumbnail: data.thumbnail, location: data.location } });
  res.json({ ...ev, ...data });
});

app.delete("/events/:id", auth, async (req, res) => {
  const ev = await ownEvent(req, res); if (!ev) return;
  await events.deleteOne({ _id: ev._id });
  await joins.deleteMany({ eventId: ev._id });
  res.json({ deleted: true });
});

app.post("/events/:id/join", auth, async (req, res) => {
  const _id = oid(req.params.id);
  if (!_id) return res.status(400).json({ message: "Invalid id" });
  const ev = await events.findOne({ _id });
  if (!ev) return res.status(404).json({ message: "Event pawa jayni" });
  if (ev.eventDate < startOfToday()) return res.status(400).json({ message: "Ei event er date shesh" });
  try {
    await joins.insertOne({
      eventId: _id, userEmail: req.user.email, userName: req.user.name, joinedAt: new Date(),
      eventTitle: ev.title, eventDate: ev.eventDate, eventType: ev.eventType, thumbnail: ev.thumbnail, location: ev.location,
    });
    res.status(201).json({ joined: true });
  } catch (e) {
    if (e.code === 11000) return res.status(409).json({ message: "Apni already join korechen" });
    throw e;
  }
});

app.get("/joined", auth, async (req, res) => {
  res.json(await joins.find({ userEmail: req.user.email }).sort({ eventDate: 1 }).toArray());
});

app.get("/events/:id/joined-status", auth, async (req, res) => {
  const _id = oid(req.params.id);
  res.json({ joined: !!(_id && await joins.findOne({ eventId: _id, userEmail: req.user.email })) });
});

app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ message: "Server error" }); });

if (!process.env.VERCEL) app.listen(process.env.PORT || 5000, () => console.log("Server running"));
module.exports = app;