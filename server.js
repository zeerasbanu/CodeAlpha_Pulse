const express = require('express')
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, scryptSync, timingSafeEqual, createHash } = require('node:crypto')
const { mkdirSync } = require('node:fs')
const path = require('node:path')
const bcrypt = require('bcryptjs')
const initializeData = require('./initialize-data')

const app = express()
const directory = path.join(__dirname, 'data')
mkdirSync(directory, { recursive: true })
const db = new DatabaseSync(process.env.CIRCLE_DB || path.join(directory, 'circle.sqlite'))

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ'))
  );

  CREATE TABLE IF NOT EXISTS post_photos (
    post_id INTEGER PRIMARY KEY REFERENCES posts(id),
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profile_photos (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    version TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profile_details (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    headline TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS likes (
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (post_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS follows (
    follower_id INTEGER NOT NULL REFERENCES users(id),
    followed_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (follower_id, followed_id),
    CHECK (follower_id <> followed_id)
  );
`)

initializeData(db)

app.disable('x-powered-by')

const readJson = express.json({ limit: '8kb' })
const readPhotoJson = express.json({ limit: '3mb' })

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

const cookieName = 'circle_session'
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/'
}
const sessionDuration = 7 * 24 * 60 * 60 * 1000
const hashToken = token => createHash('sha256').update(token).digest('hex')
const clean = value => typeof value === 'string' ? value.trim() : ''
const publicFields = `users.id, username, name, bio, profile_photos.version AS avatar_version,
  COALESCE(profile_details.headline, '') AS headline, COALESCE(profile_details.location, '') AS location`
const profileJoins = `
  LEFT JOIN profile_photos ON profile_photos.user_id = users.id
  LEFT JOIN profile_details ON profile_details.user_id = users.id
`
const publicUser = id => db.prepare(`
  SELECT ${publicFields} FROM users ${profileJoins}
  WHERE users.id = ?
`).get(id)

function sessionToken(req) {
  return (req.headers.cookie || '').match(/(?:^|;\s*)circle_session=([a-f0-9]{64})(?:;|$)/)?.[1]
}

function signIn(req, res, id) {
  const previous = sessionToken(req)
  if (previous) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(previous))
  }

  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())

  const token = randomBytes(32).toString('hex')
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)')
    .run(hashToken(token), id, Date.now() + sessionDuration)

  res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionDuration })
  res.json({ user: publicUser(id) })
}

app.post('/api/register', readJson, (req, res) => {
  const username = clean(req.body?.username).toLowerCase()
  const name = clean(req.body?.name)
  const password = req.body?.password

  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    return res.status(400).json({ error: 'Use 3–24 letters, numbers or underscores for your username.' })
  }

  if (!name || name.length > 50 || typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Enter a name up to 50 characters and a password of 8–128 characters.' })
  }

  if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username)) {
    return res.status(409).json({ error: 'That username is already taken.' })
  }

  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64).toString('hex')
  const result = db.prepare(`
    INSERT INTO users (username, name, salt, password_hash)
    VALUES (?, ?, ?, ?)
  `).run(username, name, salt, hash)

  signIn(req, res, result.lastInsertRowid)
})

app.post('/api/login', readJson, async (req, res) => {
  const password = req.body?.password
  const username = typeof req.body?.username === 'string' ? req.body.username : ''
  const findUser = db.prepare('SELECT * FROM users WHERE username = ?')
  const user = findUser.get(username) || findUser.get(username.trim().toLowerCase())

  if (typeof password !== 'string' || password.length > 1024) {
    return res.status(401).json({ error: 'Incorrect username or password.' })
  }

  if (user?.salt === 'legacy-bcrypt') {
    if (await bcrypt.compare(password, user.password_hash)) return signIn(req, res, user.id)
    return res.status(401).json({ error: 'Incorrect username or password.' })
  }

  const candidate = scryptSync(password, user?.salt || 'circle-no-matching-account', 64)
  if (!user || password.length > 128 || !timingSafeEqual(candidate, Buffer.from(user.password_hash, 'hex'))) {
    return res.status(401).json({ error: 'Incorrect username or password.' })
  }

  signIn(req, res, user.id)
})

// Every API route below this point requires a signed-in account.
app.use('/api', (req, res, next) => {
  const token = sessionToken(req)
  const session = token && db.prepare(`
    SELECT user_id FROM sessions WHERE token_hash = ? AND expires > ?
  `).get(hashToken(token), Date.now())

  if (!session) return res.status(401).json({ error: 'Sign in to continue.' })

  req.userId = session.user_id
  next()
})

app.get('/api/me', (req, res) => {
  res.json({ user: publicUser(req.userId) })
})

app.post('/api/logout', (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(sessionToken(req)))
  res.clearCookie(cookieName, cookieOptions).json({})
})

app.patch('/api/me', readPhotoJson, (req, res) => {
  const name = clean(req.body?.name)
  const bio = clean(req.body?.bio)
  const headline = req.body?.headline === undefined ? null : clean(req.body.headline)
  const location = req.body?.location === undefined ? null : clean(req.body.location)
  const avatar = req.body?.avatar
  const photo = avatar == null ? null : readPhoto(avatar)

  if (!name || name.length > 50 || bio.length > 180) {
    return res.status(400).json({ error: 'Use a name of 1–50 characters and a bio up to 180 characters.' })
  }

  if (headline?.length > 90 || location?.length > 80) {
    return res.status(400).json({ error: 'Use up to 90 characters for your headline and 80 for your location.' })
  }

  if (avatar != null && !photo) {
    return res.status(400).json({ error: 'Choose a JPEG or PNG profile photo up to 2 MB.' })
  }

  db.exec('BEGIN')
  try {
    db.prepare('UPDATE users SET name = ?, bio = ? WHERE id = ?').run(name, bio, req.userId)
    if (headline !== null || location !== null) {
      db.prepare(`
        INSERT INTO profile_details (user_id, headline, location)
        VALUES (?, COALESCE(?, ''), COALESCE(?, ''))
        ON CONFLICT(user_id) DO UPDATE SET
          headline = COALESCE(?, profile_details.headline),
          location = COALESCE(?, profile_details.location)
      `).run(req.userId, headline, location, headline, location)
    }
    if (photo) {
      db.prepare(`
        INSERT INTO profile_photos (user_id, mime, bytes, version) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, version = excluded.version
      `).run(req.userId, photo.mime, photo.bytes, randomBytes(8).toString('hex'))
    } else if (avatar === null) {
      db.prepare('DELETE FROM profile_photos WHERE user_id = ?').run(req.userId)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  res.json({ user: publicUser(req.userId) })
})

app.get('/api/users/:id/photo', (req, res) => {
  const id = Number(req.params.id)
  const photo = Number.isSafeInteger(id) &&
    db.prepare('SELECT mime, bytes FROM profile_photos WHERE user_id = ?').get(id)

  if (!photo) return res.status(404).json({ error: 'Photo unavailable.' })
  res.type(photo.mime).set('X-Content-Type-Options', 'nosniff').send(Buffer.from(photo.bytes))
})

app.get('/api/users', (req, res) => {
  const users = db.prepare(`
    SELECT ${publicFields},
      (SELECT count(*) FROM follows WHERE followed_id = users.id) AS followers,
      (SELECT count(*) FROM follows WHERE follower_id = users.id) AS following,
      EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = users.id) AS followed
    FROM users ${profileJoins}
    ORDER BY name COLLATE NOCASE, users.id
  `).all(req.userId)

  res.json({ users })
})

function setFollow(req, res, follow) {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || !publicUser(id) || id === req.userId) {
    return res.status(404).json({ error: 'Member unavailable.' })
  }

  if (follow) {
    db.prepare('INSERT OR IGNORE INTO follows VALUES (?, ?)').run(req.userId, id)
  } else {
    db.prepare('DELETE FROM follows WHERE follower_id = ? AND followed_id = ?').run(req.userId, id)
  }

  res.json({})
}

app.put('/api/users/:id/follow', (req, res) => setFollow(req, res, true))
app.delete('/api/users/:id/follow', (req, res) => setFollow(req, res, false))

app.get('/api/posts', (req, res) => {
  const posts = db.prepare(`
    SELECT posts.*, users.name, users.username,
      EXISTS(SELECT 1 FROM post_photos WHERE post_id = posts.id) AS has_photo,
      (SELECT count(*) FROM likes WHERE post_id = posts.id) AS likes,
      EXISTS(SELECT 1 FROM likes WHERE post_id = posts.id AND likes.user_id = ?) AS liked
    FROM posts
    JOIN users ON posts.user_id = users.id
    ORDER BY posts.id DESC
  `).all(req.userId)

  const getComments = db.prepare(`
    SELECT comments.id, comments.body, comments.user_id, users.name
    FROM comments
    JOIN users ON comments.user_id = users.id
    WHERE post_id = ?
    ORDER BY comments.id
  `)

  res.json({ posts: posts.map(post => ({ ...post, comments: getComments.all(post.id) })) })
})

function readPhoto(value) {
  const match = typeof value === 'string' && /^data:image\/(png|jpeg);base64,([\w+/]+=*?)$/.exec(value)
  if (!match) return null

  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[2]) return null

  const mime = match[1] === 'png' ? 'image/png' : 'image/jpeg'
  const signature = Buffer.from(mime === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff', 'hex')
  if (!bytes.subarray(0, signature.length).equals(signature)) return null

  return { mime, bytes }
}

app.post('/api/posts', readPhotoJson, (req, res) => {
  const body = clean(req.body?.body)
  const photo = req.body?.photo ? readPhoto(req.body.photo) : null

  if (req.body?.photo && !photo) {
    return res.status(400).json({ error: 'Choose a JPEG or PNG photo up to 2 MB.' })
  }

  if ((!body && !photo) || body.length > 500) {
    return res.status(400).json({ error: 'Add a photo or write a post up to 500 characters.' })
  }

  db.exec('BEGIN')
  try {
    const post = db.prepare('INSERT INTO posts (user_id, body) VALUES (?, ?)').run(req.userId, body)

    if (photo) {
      db.prepare('INSERT INTO post_photos VALUES (?, ?, ?)')
        .run(post.lastInsertRowid, photo.mime, photo.bytes)
    }

    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  res.status(201).json({})
})

app.use('/api/posts/:id', (req, res, next) => {
  const id = Number(req.params.id)

  if (!Number.isSafeInteger(id) || !db.prepare('SELECT 1 FROM posts WHERE id = ?').get(id)) {
    return res.status(404).json({ error: 'Post unavailable.' })
  }

  req.postId = id
  next()
})

app.get('/api/posts/:id/photo', (req, res) => {
  const photo = db.prepare('SELECT mime, bytes FROM post_photos WHERE post_id = ?').get(req.postId)

  if (!photo) return res.status(404).json({ error: 'Photo unavailable.' })

  res.type(photo.mime)
    .set('X-Content-Type-Options', 'nosniff')
    .send(Buffer.from(photo.bytes))
})

app.post('/api/posts/:id/comments', readJson, (req, res) => {
  const body = clean(req.body?.body)

  if (!body || body.length > 220) {
    return res.status(400).json({ error: 'Write a comment of 1–220 characters.' })
  }

  db.prepare('INSERT INTO comments (post_id, user_id, body) VALUES (?, ?, ?)')
    .run(req.postId, req.userId, body)

  res.status(201).json({})
})

app.put('/api/posts/:id/like', (req, res) => {
  db.prepare('INSERT OR IGNORE INTO likes VALUES (?, ?)').run(req.postId, req.userId)
  res.json({})
})

app.delete('/api/posts/:id/like', (req, res) => {
  db.prepare('DELETE FROM likes WHERE post_id = ? AND user_id = ?').run(req.postId, req.userId)
  res.json({})
})

app.use('/api', (req, res) => res.status(404).json({ error: 'Page unavailable.' }))
app.use(express.static(path.join(__dirname, 'public')))

app.use((error, req, res, next) => {
  if (error.status === 400 || error.status === 413) {
    return res.status(error.status).json({ error: 'The request could not be read.' })
  }

  console.error(error)
  res.status(500).json({ error: 'Something went wrong. Try again.' })
})

const port = Number(process.env.PORT || 3000)
const server = app.listen(port, process.env.CIRCLE_HOST || '127.0.0.1', () => {
  console.log('Pulse is running on port ' + server.address().port)
})
