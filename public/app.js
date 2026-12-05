const byId = id => document.getElementById(id)

const state = {
  user: null,
  users: [],
  posts: [],
  view: 'all',
  profileId: null,
  registering: false
}

const openReplies = new Set()
let refreshStarted = 0
let refreshApplied = 0
let profilePhotoRemoved = false
let profilePhotoPreviewUrl

function node(tag, className, value) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (value !== undefined) element.textContent = value
  return element
}

function notice(message, error = false) {
  const banner = byId('notice')
  banner.textContent = message
  banner.classList.toggle('error', error)
  banner.hidden = !message
}

async function api(url, method = 'GET', data) {
  const options = { method }

  if (data) {
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(data)
  }

  const response = await fetch('/api' + url, options)
  const payload = await response.json()

  if (!response.ok) {
    throw Object.assign(new Error(payload.error), { status: response.status })
  }

  return payload
}

async function perform(control, action, errorMessage) {
  control.disabled = true
  notice('')

  try {
    await action()
  } catch (error) {
    if (error.status === 401 && state.user) {
      showAuth()
      notice(error.message, true)
    } else if (errorMessage) {
      errorMessage.textContent = error.message
      errorMessage.hidden = false
    } else {
      notice(error.message, true)
    }
  } finally {
    control.disabled = false
  }
}

function button(text, action, className = 'quiet') {
  const control = node('button', className, text)
  control.type = 'button'
  control.addEventListener('click', action)
  return control
}

function addIcon(control, name) {
  const icon = node('i', 'icon icon-' + name)
  icon.setAttribute('aria-hidden', 'true')
  control.prepend(icon)
}

function fillAvatar(avatar, person, photoUrl = person.avatar_version &&
  `/api/users/${person.id}/photo?v=${person.avatar_version}`) {
  avatar.textContent = person.name.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]?.toUpperCase()).join('')
  avatar.dataset.tone = person.id % 5
  avatar.setAttribute('aria-hidden', 'true')
  if (photoUrl) {
    const image = node('img', 'avatar-image')
    image.alt = ''
    image.src = photoUrl
    avatar.append(image)
  }
}

function renderAuth() {
  const form = byId('auth-form')
  const name = form.elements.name

  byId('name-field').hidden = !state.registering
  name.required = state.registering
  name.disabled = !state.registering
  const password = form.elements.password
  password.autocomplete = state.registering ? 'new-password' : 'current-password'
  password.minLength = state.registering ? 8 : 0
  password.maxLength = state.registering ? 128 : 1024
  if (state.registering) {
    form.elements.username.maxLength = 24
    form.elements.username.pattern = '[A-Za-z0-9_]{3,24}'
  } else {
    form.elements.username.removeAttribute('maxlength')
    form.elements.username.removeAttribute('pattern')
  }
  form.elements.username.title = state.registering ? 'Use 3–24 letters, numbers or underscores' : ''
  byId('auth-title').textContent = state.registering ? 'Join Pulse' : 'Welcome back'
  byId('auth-description').textContent = state.registering
    ? 'Create a profile to share your projects and meet people in your field.'
    : 'Sign in to follow people and share your work, ideas, and updates.'
  byId('auth-submit').textContent = state.registering ? 'Create account' : 'Sign in'
  byId('auth-switch-text').textContent = state.registering ? 'Already have an account?' : 'New to Pulse?'
  byId('sign-in-tab').hidden = !state.registering
  byId('create-account-tab').hidden = state.registering
  byId('password-hint').hidden = !state.registering
  setPasswordVisible(false)
  byId('auth-error').hidden = true
}

function setPasswordVisible(visible) {
  byId('auth-password').type = visible ? 'text' : 'password'
  const toggle = byId('password-toggle')
  toggle.textContent = visible ? 'Hide' : 'Show'
  toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password')
}

function showAuth() {
  state.user = null
  state.posts = []
  state.users = []
  state.profileId = null
  state.view = 'all'
  openReplies.clear()

  byId('feed').replaceChildren()
  byId('members').replaceChildren()
  byId('member-search').value = ''
  byId('top-search').reset()
  byId('profile-view').replaceChildren()
  byId('compose').reset()
  clearPhoto()
  byId('profile-dialog').close()
  byId('profile-form').reset()
  byId('auth-form').reset()
  byId('welcome').hidden = false
  byId('community').hidden = true
  byId('account-actions').hidden = true
  byId('account-menu').open = false
  byId('header-nav').hidden = true
  byId('top-search').hidden = true
  byId('guest-actions').hidden = false

  renderAuth()
}

async function showCommunity(user) {
  state.user = user
  byId('auth-form').reset()
  byId('welcome').hidden = true
  byId('community').hidden = false
  byId('account-actions').hidden = false
  byId('header-nav').hidden = false
  byId('top-search').hidden = false
  byId('guest-actions').hidden = true
  populateEditor()
  try {
    await refresh()
  } catch (error) {
    if (error.status === 401) showAuth()
    notice(error.message, true)
  }
}

function populateEditor() {
  const form = byId('profile-form')
  form.elements.name.value = state.user.name
  form.elements.bio.value = state.user.bio
  form.elements.headline.value = state.user.headline || ''
  form.elements.location.value = state.user.location || ''

  for (const id of ['header-avatar', 'composer-avatar', 'profile-avatar']) {
    fillAvatar(byId(id), state.user)
  }

  byId('account-name').textContent = state.user.name
  byId('account-username').textContent = '@' + state.user.username
  const headline = byId('account-headline')
  headline.textContent = state.user.headline || ''
  headline.hidden = !state.user.headline
  byId('header-name').textContent = state.user.name
  byId('menu-username').textContent = '@' + state.user.username
}

function editProfile() {
  populateEditor()
  profilePhotoRemoved = false
  clearProfilePhotoSelection()
  showProfilePhotoPreview()
  byId('profile-error').hidden = true
  byId('profile-dialog').showModal()
}

function clearProfilePhotoSelection() {
  if (profilePhotoPreviewUrl) URL.revokeObjectURL(profilePhotoPreviewUrl)
  profilePhotoPreviewUrl = undefined
  byId('profile-form').elements.photo.value = ''
}

function showProfilePhotoPreview() {
  fillAvatar(byId('avatar-preview'), state.user, profilePhotoRemoved ? null : profilePhotoPreviewUrl)
  byId('remove-avatar').hidden = profilePhotoRemoved || !(profilePhotoPreviewUrl || state.user.avatar_version)
}

function validPhoto(file) {
  return ['image/png', 'image/jpeg'].includes(file.type) && file.size <= 2 * 1024 * 1024
}

function clearPhoto() {
  const image = byId('preview-image')
  if (image.hasAttribute('src')) URL.revokeObjectURL(image.src)
  image.removeAttribute('src')
  byId('preview').hidden = true
  byId('compose').elements.photo.value = ''
}

function photoData(file) {
  if (!file) return Promise.resolve(null)

  if (!validPhoto(file)) {
    throw new Error('Choose a JPEG or PNG photo up to 2 MB.')
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('The photo could not be read.'))
    reader.readAsDataURL(file)
  })
}

async function refresh() {
  const user = state.user
  if (!user) return
  const request = ++refreshStarted
  const [users, posts] = await Promise.all([api('/users'), api('/posts')])

  if (state.user !== user || request < refreshApplied) return
  refreshApplied = request

  state.users = users.users
  state.posts = posts.posts
  const account = state.users.find(person => person.id === user.id)
  byId('account-followers').textContent = account?.followers ?? 0
  byId('account-following').textContent = account?.following ?? 0
  byId('account-posts').textContent = state.posts.filter(post => post.user_id === user.id).length
  render()
}

function openProfile(id) {
  state.profileId = id
  state.view = 'all'
  render()
  byId('feed-title').focus()
}

function identity(person, detail, extra) {
  const row = node('div', 'person')
  const avatar = node('span', 'avatar')
  fillAvatar(avatar, person)

  const names = node('div', 'identity')
  names.append(
    button(person.name, () => openProfile(person.id), 'text-button'),
    node('p', 'muted', detail)
  )
  if (extra) names.append(node('p', 'muted identity-extra', extra))

  row.append(avatar, names)
  return row
}

function followButton(person) {
  const action = person.followed ? 'Unfollow' : 'Follow'

  const control = button(action, () => perform(control, async () => {
    await api('/users/' + person.id + '/follow', person.followed ? 'DELETE' : 'PUT')
    await refresh()
  }))

  control.setAttribute('aria-label', action + ' ' + person.name)
  return control
}

function renderMembers() {
  const inDirectory = state.view === 'people'
  const query = inDirectory ? byId('member-search').value.trim().toLowerCase().replace(/^@/, '') : ''
  const members = state.users.filter(person => person.id !== state.user.id &&
    [person.name, person.username, person.headline, person.location]
      .some(value => (value || '').toLowerCase().includes(query)))
  const visibleMembers = inDirectory ? members : members.slice(0, 3)
  const list = byId('members')
  const results = byId('network-results')
  results.hidden = !inDirectory
  results.textContent = `${members.length} ${members.length === 1 ? 'member' : 'members'}`

  list.replaceChildren(...visibleMembers.map(person => {
    const row = identity(person, person.headline || '@' + person.username, inDirectory ? person.location : '')
    row.append(followButton(person))
    return row
  }))

  if (!members.length) {
    list.append(node('p', 'muted', query ? 'No people match your search.' : 'Other members will appear here when they join.'))
  }
}

function renderProfile(person) {
  const panel = byId('profile-view')
  panel.hidden = !person
  panel.replaceChildren()
  if (!person) return

  const details = node('div', 'profile-details')
  const avatar = node('span', 'avatar profile-avatar')
  fillAvatar(avatar, person)
  details.append(
    avatar,
    node('h2', '', person.name),
    node('p', 'muted', '@' + person.username)
  )
  if (person.headline) details.append(node('p', 'profile-headline', person.headline))
  if (person.location) details.append(node('p', 'muted profile-location', person.location))
  details.append(
    node('p', 'account-stats', `${person.followers} followers · ${person.following} following`),
    node('p', 'bio', person.bio || 'No bio yet.')
  )
  details.append(person.id === state.user.id ? button('Edit profile', editProfile) : followButton(person))
  panel.append(node('div', 'profile-cover'), details)
}

function renderPost(post, draft, people) {
  const article = node('article', 'panel post-card')
  const postedAt = new Date(post.created_at)
  const date = node('time', 'post-date muted', postedAt.toLocaleDateString([], {
    month: 'short',
    day: 'numeric'
  }))
  if (!Number.isNaN(postedAt.valueOf())) {
    date.dateTime = postedAt.toISOString()
    date.title = postedAt.toLocaleString()
  }

  const author = people.get(post.user_id)
  const header = node('header', 'post-header')
  header.append(identity(
    author || { id: post.user_id, name: post.name },
    author?.headline || '@' + post.username
  ), date)
  article.append(header)

  if (post.body) article.append(node('p', 'post-text', post.body))

  if (post.has_photo) {
    const photo = node('img', 'post-photo')
    photo.src = '/api/posts/' + post.id + '/photo'
    photo.alt = 'Photo shared by ' + post.name
    photo.loading = 'lazy'
    article.append(photo)
  }

  const like = button((post.liked ? 'Liked' : 'Like') + ' · ' + post.likes, () => perform(like, async () => {
    await api('/posts/' + post.id + '/like', post.liked ? 'DELETE' : 'PUT')
    await refresh()
  }))

  addIcon(like, post.liked ? 'liked' : 'heart')
  like.setAttribute('aria-pressed', String(Boolean(post.liked)))

  const actions = node('div', 'post-actions')
  const replies = node('div')
  replies.id = 'replies-' + post.id
  replies.hidden = !openReplies.has(post.id)

  const replyButton = button('Comments · ' + post.comments.length, () => {
    replies.hidden = !replies.hidden
    replyButton.setAttribute('aria-expanded', String(!replies.hidden))

    if (replies.hidden) openReplies.delete(post.id)
    else openReplies.add(post.id)
  })

  addIcon(replyButton, 'comment')
  replyButton.setAttribute('aria-expanded', String(!replies.hidden))
  replyButton.setAttribute('aria-controls', replies.id)
  actions.append(like, replyButton)
  article.append(actions, replies)

  const comments = node('ul', 'comment-list')
  comments.setAttribute('aria-label', 'Comments')

  for (const comment of post.comments) {
    const item = node('li')
    const author = people.get(comment.user_id)
    const avatar = node('span', 'avatar')
    fillAvatar(avatar, author || { id: comment.user_id, name: comment.name })
    const bubble = node('div', 'comment-bubble')
    bubble.append(
      author ? button(author.name, () => openProfile(author.id), 'text-button') : node('strong', '', comment.name),
      node('p', '', comment.body)
    )
    item.append(avatar, bubble)
    comments.append(item)
  }

  if (post.comments.length) replies.append(comments)

  const form = node('form', 'comment-form')
  form.dataset.post = post.id

  const input = node('input')
  input.setAttribute('aria-label', 'Add a comment')
  input.placeholder = 'Write a comment…'
  input.name = 'body'
  input.maxLength = 220
  input.required = true
  input.value = draft || ''
  const submit = node('button', 'quiet', 'Send')
  const avatar = node('span', 'avatar')
  fillAvatar(avatar, state.user)
  form.append(avatar, input, submit)

  form.addEventListener('submit', event => {
    event.preventDefault()

    perform(submit, async () => {
      await api('/posts/' + post.id + '/comments', 'POST', { body: input.value })
      input.value = ''
      await refresh()
    })
  })

  replies.append(form)
  return article
}

function render() {
  const people = new Map(state.users.map(user => [user.id, user]))
  const person = people.get(state.profileId)
  const following = new Set(state.users.filter(user => user.followed).map(user => user.id))

  const posts = state.posts.filter(post => {
    if (person) return post.user_id === person.id
    return state.view !== 'following' || following.has(post.user_id)
  })

  byId('community').dataset.view = person ? 'profile' : state.view
  byId('feed-title').textContent = person ? 'Profile' : 'Feed'
  byId('all').setAttribute('aria-pressed', String(!person && state.view !== 'people'))
  byId('latest').setAttribute('aria-pressed', String(state.view !== 'following'))
  byId('following').setAttribute('aria-pressed', String(!person && state.view === 'following'))
  byId('feed-filters').hidden = Boolean(person)
  byId('people-link').setAttribute('aria-pressed', String(state.view === 'people'))
  byId('people-title').textContent = state.view === 'people' ? 'Find people' : 'Suggested connections'
  byId('people-card-link').hidden = state.view === 'people'
  byId('member-search-field').hidden = state.view !== 'people'
  byId('compose').hidden = Boolean(person) || state.view === 'following'

  renderProfile(person)
  renderMembers()

  const feed = byId('feed')
  const drafts = new Map(Array.from(
    feed.querySelectorAll('form[data-post]'),
    form => [Number(form.dataset.post), form.elements.body.value]
  ))

  feed.replaceChildren(...posts.map(post => renderPost(post, drafts.get(post.id), people)))

  if (!posts.length) {
    let message = 'No posts yet. Share the first update.'
    if (person) message = 'No posts yet.'
    else if (state.view === 'following') message = 'Posts from people you follow will appear here.'

    feed.append(node('p', 'panel muted empty', message))
  }
}

function showFeed(view) {
  state.profileId = null
  state.view = view
  render()
}

byId('all').addEventListener('click', () => {
  showFeed('all')
  byId('feed-title').focus()
})
byId('new-post').addEventListener('click', () => {
  showFeed('all')
  byId('post-body').focus()
})
byId('latest').addEventListener('click', () => showFeed('all'))
byId('following').addEventListener('click', () => showFeed('following'))

for (const id of ['sign-in-tab', 'create-account-tab']) {
  byId(id).addEventListener('click', () => {
    state.registering = id === 'create-account-tab'
    notice('')
    renderAuth()
    const fields = byId('auth-form').elements
    const firstField = state.registering ? fields.name : fields.username
    firstField.focus()
  })
}

for (const control of document.querySelectorAll('[data-auth-tab]')) {
  control.addEventListener('click', () => byId(control.dataset.authTab).click())
}

byId('password-toggle').addEventListener('click', () => {
  setPasswordVisible(byId('auth-password').type === 'password')
})

byId('auth-form').addEventListener('submit', event => {
  event.preventDefault()
  const errorMessage = byId('auth-error')
  errorMessage.hidden = true
  const data = Object.fromEntries(new FormData(event.currentTarget))

  perform(byId('auth-submit'), async () => {
    const { user } = await api(state.registering ? '/register' : '/login', 'POST', data)
    await showCommunity(user)
  }, errorMessage)
})

byId('handle').addEventListener('click', () => {
  byId('account-menu').open = false
  if (state.users.some(user => user.id === state.user.id)) openProfile(state.user.id)
})

byId('people-link').addEventListener('click', () => {
  state.profileId = null
  state.view = 'people'
  render()
  byId('member-search').focus()
})

byId('top-search').addEventListener('submit', event => {
  event.preventDefault()
  byId('member-search').value = byId('top-search-input').value.trim()
  byId('people-link').click()
})

byId('member-search').addEventListener('input', event => {
  byId('top-search-input').value = event.currentTarget.value
  renderMembers()
})
byId('profile-card-link').addEventListener('click', () => byId('handle').click())
byId('people-card-link').addEventListener('click', () => byId('people-link').click())

const accountMenu = byId('account-menu')
document.addEventListener('click', event => {
  if (accountMenu.open && !accountMenu.contains(event.target)) accountMenu.open = false
})

accountMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape' && accountMenu.open) {
    accountMenu.open = false
    byId('account-menu-toggle').focus()
  }
})

for (const control of document.querySelectorAll('[data-dialog]')) {
  control.addEventListener('click', () => byId(control.dataset.dialog).showModal())
}

byId('compose').elements.photo.addEventListener('change', event => {
  const file = event.currentTarget.files[0]

  if (!file || !validPhoto(file)) {
    clearPhoto()
    if (file) notice('Choose a JPEG or PNG photo up to 2 MB.', true)
    return
  }

  notice('')
  const image = byId('preview-image')
  if (image.hasAttribute('src')) URL.revokeObjectURL(image.src)
  image.src = URL.createObjectURL(file)
  byId('preview').hidden = false
})

byId('remove-photo').addEventListener('click', () => {
  clearPhoto()
  byId('compose').elements.photo.focus()
})

byId('compose').addEventListener('submit', event => {
  event.preventDefault()
  const form = event.currentTarget

  perform(byId('publish'), async () => {
    const body = form.elements.body.value
    const photo = await photoData(form.elements.photo.files[0])
    await api('/posts', 'POST', { body, photo })
    form.reset()
    clearPhoto()
    await refresh()
    notice('Post published.')
  })
})

byId('cancel-profile').addEventListener('click', () => byId('profile-dialog').close())
byId('profile-dialog').addEventListener('close', clearProfilePhotoSelection)

byId('profile-form').elements.photo.addEventListener('change', event => {
  const input = event.currentTarget
  const file = input.files[0]
  if (profilePhotoPreviewUrl) URL.revokeObjectURL(profilePhotoPreviewUrl)
  profilePhotoPreviewUrl = undefined
  byId('profile-error').hidden = true

  if (file && validPhoto(file)) {
    profilePhotoRemoved = false
    profilePhotoPreviewUrl = URL.createObjectURL(file)
  } else if (file) {
    input.value = ''
    byId('profile-error').textContent = 'Choose a JPEG or PNG profile photo up to 2 MB.'
    byId('profile-error').hidden = false
  }
  showProfilePhotoPreview()
})

byId('remove-avatar').addEventListener('click', () => {
  clearProfilePhotoSelection()
  profilePhotoRemoved = true
  showProfilePhotoPreview()
  byId('profile-form').elements.photo.focus()
})

byId('profile-form').addEventListener('submit', event => {
  event.preventDefault()
  const form = event.currentTarget
  const errorMessage = byId('profile-error')
  errorMessage.hidden = true

  perform(form.querySelector('[type="submit"]'), async () => {
    const data = {
      name: form.elements.name.value,
      bio: form.elements.bio.value,
      headline: form.elements.headline.value,
      location: form.elements.location.value
    }
    const file = form.elements.photo.files[0]
    if (file) data.avatar = await photoData(file)
    else if (profilePhotoRemoved) data.avatar = null
    const { user } = await api('/me', 'PATCH', data)
    state.user = user
    populateEditor()
    byId('profile-dialog').close()
    await refresh()
    notice('Profile saved.')
  }, errorMessage)
})

byId('logout').addEventListener('click', () => perform(byId('logout'), async () => {
  await api('/logout', 'POST')
  state.registering = false
  showAuth()
  byId('auth-form').elements.username.focus()
}))

api('/me').then(({ user }) => showCommunity(user)).catch(error => {
  showAuth()
  if (error.status !== 401) notice(error.message, true)
})
