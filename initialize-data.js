const { randomBytes } = require('node:crypto')
const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')

function hasUsers(db) {
  return Boolean(db.prepare('SELECT 1 FROM users LIMIT 1').get())
}

function importMiniSocial(db) {
  db.exec(`
    INSERT INTO users (id, username, name, bio, salt, password_hash)
    SELECT id, username, username, COALESCE(bio, ''), 'legacy-bcrypt', password
    FROM minisocial.users;

    INSERT INTO posts (id, user_id, body, created_at)
    SELECT p.id, p.user_id, p.content,
      COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', p.created_at), '1970-01-01T00:00:00.000Z')
    FROM minisocial.posts p JOIN users u ON p.user_id = u.id;

    INSERT INTO comments (id, post_id, user_id, body)
    SELECT c.id, c.post_id, c.user_id, c.content
    FROM minisocial.comments c JOIN posts p ON c.post_id = p.id JOIN users u ON c.user_id = u.id;

    INSERT INTO likes (post_id, user_id)
    SELECT l.post_id, l.user_id
    FROM minisocial.likes l JOIN posts p ON l.post_id = p.id JOIN users u ON l.user_id = u.id;

    INSERT INTO follows (follower_id, followed_id)
    SELECT f.follower_id, f.following_id
    FROM minisocial.follows f JOIN users a ON f.follower_id = a.id JOIN users b ON f.following_id = b.id
    WHERE f.follower_id <> f.following_id;
  `)
}

function seedDemo(db) {
  const addUser = db.prepare('INSERT INTO users (username, name, bio, salt, password_hash) VALUES (?, ?, ?, ?, ?)')
  const addDetails = db.prepare('INSERT INTO profile_details (user_id, headline, location) VALUES (?, ?, ?)')
  const addPost = db.prepare('INSERT INTO posts (user_id, body, created_at) VALUES (?, ?, ?)')
  const addPhoto = db.prepare("INSERT INTO post_photos (post_id, mime, bytes) VALUES (?, 'image/jpeg', ?)")
  const addComment = db.prepare('INSERT INTO comments (post_id, user_id, body) VALUES (?, ?, ?)')
  const addLike = db.prepare('INSERT INTO likes (post_id, user_id) VALUES (?, ?)')
  const addFollow = db.prepare('INSERT INTO follows (follower_id, followed_id) VALUES (?, ?)')

  const people = [
    ['dinuki', 'Dinuki Perera', 'Interested in databases and student-led tech projects.', 'study-session.jpg',
      'Our study group built a small library database this week. Testing what happens when a book is borrowed twice helped us spot a problem in our design.'],
    ['kavishan', 'Kavishan Siva', 'I take the long way home and photograph what I see.', 'evening-walk.jpg',
      'I’m building a photography portfolio around familiar places in changing light. This courtyard after the rain is the first image I’ve selected.'],
    ['anika', 'Anika Fernando', 'Building small web apps and learning accessible design.', 'campus-cafe.jpg',
      'I finished the first draft of my web portfolio over tea between classes. My next step is to test it on a phone. What do you usually check before sharing a project?']
  ]

  const headlines = ['IT undergraduate', 'Photography and visual storytelling', 'Student and aspiring web developer']
  const users = people.map(([username, name, bio], index) => {
    const user = addUser.run(username, name, bio, randomBytes(16).toString('hex'), randomBytes(64).toString('hex'))
    addDetails.run(user.lastInsertRowid, headlines[index], 'Sri Lanka')
    return user.lastInsertRowid
  })

  const posts = people.map(([, , , filename, body], index) => {
    const created = new Date(Date.now() - (3 - index) * 90 * 60 * 1000).toISOString()
    const postId = addPost.run(users[index], body, created).lastInsertRowid
    addPhoto.run(postId, readFileSync(path.join(__dirname, 'public', 'assets', filename)))
    return postId
  })

  addComment.run(posts[2], users[0], 'I check whether I can read and use everything on a small screen.')
  addComment.run(posts[1], users[2], 'The reflection in the path would work well in a series.')
  addLike.run(posts[2], users[0])
  addLike.run(posts[2], users[1])
  addLike.run(posts[1], users[2])
  addFollow.run(users[0], users[2])
  addFollow.run(users[2], users[1])
}

module.exports = function initializeData(db) {
  if (hasUsers(db)) return

  const legacyPath = process.env.CIRCLE_LEGACY_DB || path.join(__dirname, 'social.db')
  const importLegacy = existsSync(legacyPath) && (!process.env.CIRCLE_DB || process.env.CIRCLE_LEGACY_DB)
  if (!importLegacy && process.env.CIRCLE_DEMO === '0') return

  db.exec('BEGIN IMMEDIATE')
  let attached = false
  try {
    if (!hasUsers(db)) {
      if (importLegacy) {
        db.prepare('ATTACH DATABASE ? AS minisocial').run(legacyPath)
        attached = true
        importMiniSocial(db)
      } else {
        seedDemo(db)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    if (attached) db.exec('DETACH DATABASE minisocial')
  }
}
