import express from 'express';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db/database.js';

const isDemo = process.argv.includes('--demo');
if (isDemo) {
  if (process.env.DATABASE_URL) throw new Error('Запусти демо без DATABASE_URL.');
  process.env.LOCAL_DB_PATH ??= './.skillswap-demo-data';
}
const db = await openDatabase();
const app = express();
const deriveKey = promisify(scrypt);
const sessionSeconds = 7 * 24 * 60 * 60;
app.disable('x-powered-by');

const clean = value => typeof value === 'string' ? value.trim() : '';
const validId = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const meetingFormats = new Set(['online', 'campus', 'either']);
function futureTimestamp(value) {
  const date = new Date(value);
  return /^\d{4}-/.test(value) && date.getTime() > Date.now() && date.toISOString() === value;
}

const hashToken = token => createHash('sha256').update(token).digest('hex');
const tokenFrom = req => req.headers.cookie?.match(/(?:^|;\s*)skill_session=([a-f0-9]{64})(?:;|$)/)?.[1];

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const key = await deriveKey(password, salt, 64);
  return salt + ':' + key.toString('hex');
}

async function startSession(res, userId) {
  const token = randomBytes(32).toString('hex');
  await db.query('INSERT INTO sessions VALUES ($1, $2, $3)', [
    hashToken(token), userId, new Date(Date.now() + sessionSeconds * 1000)
  ]);
  res.cookie('skill_session', token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: sessionSeconds * 1000
  });
}

function skillList(value) {
  const items = clean(value).split(',').map(item => item.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const distinct = [...new Map(items.map(item => [item.toLowerCase(), item])).values()];
  if (distinct.length > 8 || distinct.some(item => item.length > 60)) {
    throw Object.assign(new Error('Укажи до 8 навыков в каждом поле, до 60 символов на навык.'), { status: 400 });
  }
  return distinct;
}

async function updateProfile(client, id, { name, bio, teach, learn, meetingFormat }) {
  await client.query(`
    UPDATE users SET name = $1, bio = $2,
      meeting_format = CASE WHEN $4::text IS NULL THEN meeting_format ELSE NULLIF($4, '') END
    WHERE id = $3
  `, [name, bio, id, meetingFormat ?? null]);
  await client.query('DELETE FROM user_skills WHERE user_id = $1', [id]);
  const entries = [...teach.map(name => [name, 'teach']), ...learn.map(name => [name, 'learn'])];
  entries.sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()));
  for (const [name, direction] of entries) {
    const { rows } = await client.query(`
      INSERT INTO skills (name, normalized_name) VALUES ($1, $2)
      ON CONFLICT (normalized_name) DO UPDATE SET normalized_name = EXCLUDED.normalized_name
      RETURNING id
    `, [name, name.toLowerCase()]);
    await client.query('INSERT INTO user_skills VALUES ($1, $2, $3)', [id, rows[0].id, direction]);
  }
}

const profileColumns = `
  u.id, u.name, u.bio, u.meeting_format,
  ARRAY(SELECT s.name FROM user_skills us JOIN skills s ON s.id = us.skill_id
        WHERE us.user_id = u.id AND us.direction = 'teach' ORDER BY s.name) AS teach,
  ARRAY(SELECT s.name FROM user_skills us JOIN skills s ON s.id = us.skill_id
        WHERE us.user_id = u.id AND us.direction = 'learn' ORDER BY s.name) AS learn
`;

if (isDemo) {
  const demos = [
    ['demo@skillswap.local', 'Алия Сулеймен', 'Люблю объяснять SQL на примерах. Хочу научиться собирать макеты.', ['SQL', 'PostgreSQL'], ['Figma'], 'either'],
    ['aruzhan@skillswap.local', 'Аружан Касымова', 'Делаю прототипы приложений. Могу разобрать твой первый макет вместе с тобой.', ['Figma', 'UI/UX'], ['SQL'], 'online'],
    ['daniyar@skillswap.local', 'Данияр Иманов', 'Пишу на Python и хочу научиться проводить исследования для интерфейсов.', ['Python', 'Git'], ['Figma', 'UI/UX'], 'either'],
    ['kamila@skillswap.local', 'Камила Омарова', 'Помогаю с английским для презентаций и хочу освоить основы разработки.', ['Английский', 'Презентации'], ['JavaScript'], 'campus'],
    ['timur@skillswap.local', 'Тимур Алимов', 'Помогу собрать первый сайт. Ищу партнёра для практики английского.', ['JavaScript', 'HTML/CSS'], ['Английский'], 'online'],
    ['ayana@skillswap.local', 'Аяна Нурлан', 'Объясняю Auto Layout и компоненты. Хочу научиться писать запросы к базе.', ['Figma'], ['SQL', 'PostgreSQL'], 'campus'],
    ['askar@skillswap.local', 'Аскар Жумабек', 'Разбираю учебные задачи по базам данных и учусь визуализировать результаты.', ['SQL', 'Excel'], ['Python'], 'either']
  ];
  await db.transaction(async client => {
    for (const [email, name, bio, teach, learn, meetingFormat] of demos) {
      const { rows } = await client.query(`
        INSERT INTO users (email, name, bio, password_hash) VALUES ($1, $2, $3, $4)
        ON CONFLICT (email) DO NOTHING RETURNING id
      `, [email, name, bio, await passwordHash('SkillSwapDemo2026')]);
      if (rows.length) await updateProfile(client, rows[0].id, { name, bio, teach, learn, meetingFormat });
    }
  });
}

app.use('/api', express.json({ limit: '12kb' }));
app.use('/api', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (['POST', 'PATCH'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Ожидается JSON.' });
  }
  const token = tokenFrom(req);
  if (token) {
    const { rows } = await db.query(`
      SELECT ${profileColumns} FROM sessions ss JOIN users u ON u.id = ss.user_id
      WHERE ss.token_hash = $1 AND ss.expires_at > now()
    `, [hashToken(token)]);
    req.user = rows[0];
  }
  next();
});

function signedIn(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Войди, чтобы выполнить это действие.' });
  next();
}

app.get('/api/session', (req, res) => res.json({ user: req.user || null, demo: isDemo }));

app.post('/api/register', async (req, res) => {
  const name = clean(req.body?.name);
  const email = clean(req.body?.email).toLowerCase();
  const password = req.body?.password;
  if (name.length < 2 || name.length > 70 || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Проверь имя, email и пароль. Пароль должен содержать от 8 до 128 символов.' });
  }
  const { rows } = await db.query(`
    INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
    ON CONFLICT (email) DO NOTHING RETURNING id
  `, [name, email, await passwordHash(password)]);
  if (!rows.length) return res.status(409).json({ error: 'У этого email уже есть аккаунт.' });
  await startSession(res, rows[0].id);
  res.status(201).json({ ok: true });
});

app.post('/api/login', async (req, res) => {
  const email = clean(req.body?.email).toLowerCase();
  const password = req.body?.password;
  if (email.length > 254 || typeof password !== 'string' || password.length > 128) {
    return res.status(400).json({ error: 'Проверь email и пароль.' });
  }
  const { rows } = await db.query('SELECT id, password_hash FROM users WHERE email = $1', [email]);
  const storedHash = rows[0]?.password_hash || ('0'.repeat(32) + ':' + '0'.repeat(128));
  const actual = await passwordHash(password, storedHash.split(':')[0]);
  if (!rows.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(storedHash))) {
    return res.status(401).json({ error: 'Неверный email или пароль.' });
  }
  await startSession(res, rows[0].id);
  res.json({ ok: true });
});

app.post('/api/logout', async (req, res) => {
  const token = tokenFrom(req);
  if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  res.clearCookie('skill_session', { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true' });
  res.json({ ok: true });
});

app.patch('/api/profile', signedIn, async (req, res) => {
  const name = clean(req.body?.name);
  const bio = clean(req.body?.bio);
  if (name.length < 2 || name.length > 70 || bio.length > 300) {
    return res.status(400).json({ error: 'Проверь имя и описание. Описание может содержать до 300 символов.' });
  }
  const teach = skillList(req.body?.teach);
  const learn = skillList(req.body?.learn);
  const meetingFormat = req.body?.meetingFormat;
  if (meetingFormat !== undefined && meetingFormat !== '' && !meetingFormats.has(meetingFormat)) {
    return res.status(400).json({ error: 'Выбери доступный формат занятий.' });
  }
  await db.transaction(client => updateProfile(client, req.user.id, { name, bio, teach, learn, meetingFormat }));
  res.json({ ok: true });
});

app.get('/api/people', async (req, res) => {
  const current = req.user?.id || null;
  const query = clean(req.query.q).slice(0, 80);
  const onlyMatches = req.query.matches === 'true';
  const onlyFavorites = req.query.favorites === 'true';
  const teaches = clean(req.query.teaches).replace(/\s+/g, ' ').slice(0, 60);
  const learns = clean(req.query.learns).replace(/\s+/g, ' ').slice(0, 60);
  const format = clean(req.query.format);
  if (onlyFavorites && !current) return res.status(401).json({ error: 'Войди, чтобы открыть избранное.' });
  if (format && !meetingFormats.has(format)) return res.status(400).json({ error: 'Такого формата занятий нет.' });
  const { rows } = await db.query(`
    WITH catalog AS (
      SELECT ${profileColumns}, ratings.average_rating, ratings.review_count,
        (f.student_id IS NOT NULL) AS favorite,
        ARRAY(SELECT s.name FROM user_skills theirs
              JOIN user_skills mine ON mine.skill_id = theirs.skill_id
              JOIN skills s ON s.id = theirs.skill_id
              WHERE theirs.user_id = u.id AND theirs.direction = 'teach'
                AND mine.user_id = $1 AND mine.direction = 'learn' ORDER BY s.name) AS they_can_teach,
        ARRAY(SELECT s.name FROM user_skills theirs
              JOIN user_skills mine ON mine.skill_id = theirs.skill_id
              JOIN skills s ON s.id = theirs.skill_id
              WHERE theirs.user_id = u.id AND theirs.direction = 'learn'
                AND mine.user_id = $1 AND mine.direction = 'teach' ORDER BY s.name) AS you_can_teach,
        EXISTS (
          SELECT 1 FROM exchange_requests r WHERE status IN ('pending', 'accepted')
          AND ((sender_id = $1 AND recipient_id = u.id) OR (recipient_id = $1 AND sender_id = u.id))
        ) AS active_request
      FROM users u
      LEFT JOIN favorite_students f ON f.student_id = u.id AND f.user_id = $1
      CROSS JOIN LATERAL (
        SELECT avg(rating)::float8 AS average_rating, count(*)::int AS review_count
        FROM exchange_reviews WHERE reviewee_id = u.id
      ) ratings
      WHERE u.id IS DISTINCT FROM $1
        AND CASE WHEN $4 THEN f.student_id IS NOT NULL
          ELSE EXISTS (SELECT 1 FROM user_skills us WHERE us.user_id = u.id) END
        AND ($2 = '' OR strpos(lower(u.name), lower($2)) > 0 OR EXISTS (
          SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
          WHERE us.user_id = u.id AND strpos(s.normalized_name, lower($2)) > 0
        ))
        AND ($5 = '' OR EXISTS (
          SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
          WHERE us.user_id = u.id AND us.direction = 'teach' AND strpos(s.normalized_name, lower($5)) > 0
        ))
        AND ($6 = '' OR EXISTS (
          SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
          WHERE us.user_id = u.id AND us.direction = 'learn' AND strpos(s.normalized_name, lower($6)) > 0
        ))
        AND ($7 = '' OR u.meeting_format IN ($7, 'either'))
    ), ranked AS (
      SELECT *, cardinality(they_can_teach) > 0 AND cardinality(you_can_teach) > 0 AS matched FROM catalog
    )
    SELECT * FROM ranked WHERE NOT $3 OR matched
    ORDER BY matched DESC, name, id
  `, [current, query, onlyMatches, onlyFavorites, teaches, learns, format]);
  res.json({ people: rows });
});

app.patch('/api/favorites/:id', signedIn, async (req, res) => {
  const studentId = Number(req.params.id);
  const favorite = req.body?.favorite;
  const userId = req.user.id;
  if (!validId(studentId) || studentId === userId || typeof favorite !== 'boolean') {
    return res.status(400).json({ error: 'Выбери другого студента, чтобы изменить избранное.' });
  }
  if (favorite) {
    const { rows: [result] } = await db.query(`
      WITH student AS (SELECT id FROM users WHERE id = $2 FOR KEY SHARE),
      saved AS (
        INSERT INTO favorite_students (user_id, student_id)
        SELECT $1, id FROM student ON CONFLICT DO NOTHING
      )
      SELECT EXISTS (SELECT 1 FROM student) AS found
    `, [userId, studentId]);
    if (!result.found) return res.status(404).json({ error: 'Профиль больше недоступен.' });
  } else {
    await db.query('DELETE FROM favorite_students WHERE user_id = $1 AND student_id = $2', [userId, studentId]);
  }
  res.json({ favorite });
});

app.get('/api/people/:id/reviews', async (req, res) => {
  const id = Number(req.params.id);
  const before = req.query.before === undefined ? null : Number(req.query.before);
  if (!validId(id) || (before !== null && !validId(before))) {
    return res.status(400).json({ error: 'Отзывы недоступны.' });
  }
  const pageSize = 10;
  const { rows } = await db.query(`
    SELECT r.id, r.rating, r.comment, r.created_at, u.name AS author
    FROM exchange_reviews r
    JOIN users u ON u.id = r.reviewer_id
    WHERE r.reviewee_id = $1 AND ($2::integer IS NULL OR r.id < $2)
    ORDER BY r.id DESC LIMIT $3
  `, [id, before, pageSize + 1]);
  const reviews = rows.slice(0, pageSize);
  res.json({ reviews, nextBefore: rows.length > pageSize ? reviews.at(-1).id : null });
});

app.get('/api/requests', signedIn, async (req, res) => {
  const { rows } = await db.query(`
    SELECT r.id, r.status, r.message, r.created_at, u.name AS partner,
      (r.recipient_id = $1) AS incoming,
      concat_ws(' ↔ ', matching.sender_teaches, matching.recipient_teaches) AS suggested_topic,
      to_jsonb(meeting) AS meeting, to_jsonb(reschedule) AS reschedule
    FROM exchange_requests r
    JOIN users u ON u.id = CASE WHEN r.sender_id = $1 THEN r.recipient_id ELSE r.sender_id END
    LEFT JOIN LATERAL (
      SELECT min(s.name) FILTER (WHERE sender.direction = 'teach') AS sender_teaches,
        min(s.name) FILTER (WHERE sender.direction = 'learn') AS recipient_teaches
      FROM user_skills sender
      JOIN user_skills recipient ON recipient.skill_id = sender.skill_id
        AND recipient.direction <> sender.direction AND recipient.user_id = r.recipient_id
      JOIN skills s ON s.id = sender.skill_id
      WHERE sender.user_id = r.sender_id AND r.status = 'accepted'
    ) matching ON true
    LEFT JOIN LATERAL (
      SELECT m.id, m.topic, m.starts_at, (m.proposer_id = $1) AS proposed_by_me,
        CASE WHEN m.status = 'pending' AND m.starts_at <= now() THEN 'expired' ELSE m.status END AS status,
        m.starts_at <= now() AS started,
        (SELECT count(*)::int FROM exchange_session_completions c WHERE c.session_id = m.id) AS completion_count,
        EXISTS (
          SELECT 1 FROM exchange_session_completions c WHERE c.session_id = m.id AND c.user_id = $1
        ) AS marked_by_me,
        EXISTS (
          SELECT 1 FROM exchange_reviews v WHERE v.session_id = m.id AND v.reviewer_id = $1
        ) AS reviewed_by_me
      FROM exchange_sessions m WHERE m.request_id = r.id ORDER BY m.id DESC LIMIT 1
    ) meeting ON true
    LEFT JOIN LATERAL (
      SELECT id, starts_at, (proposer_id = $1) AS proposed_by_me
      FROM exchange_session_reschedules
      WHERE session_id = meeting.id AND status = 'pending' AND starts_at > now()
    ) reschedule ON true
    WHERE r.sender_id = $1 OR r.recipient_id = $1
    ORDER BY r.created_at DESC, r.id DESC
  `, [req.user.id]);
  res.json({ requests: rows });
});

app.post('/api/requests', signedIn, async (req, res) => {
  const recipient = req.body?.recipient;
  const message = clean(req.body?.message);
  if (!validId(recipient) || recipient === req.user.id || message.length > 500) {
    return res.status(400).json({ error: 'Проверь получателя и длину сообщения.' });
  }
  const { rows } = await db.query(`
    INSERT INTO exchange_requests (sender_id, recipient_id, message)
    SELECT $1, id, $3 FROM users WHERE id = $2
    ON CONFLICT DO NOTHING RETURNING id
  `, [req.user.id, recipient, message]);
  if (!rows.length) return res.status(409).json({ error: 'У вас уже есть активная заявка или профиль недоступен.' });
  res.status(201).json({ ok: true });
});

app.patch('/api/requests/:id', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!validId(id) || !['accepted', 'declined', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Действие недоступно.' });
  }
  const { rows } = await db.query(`
    UPDATE exchange_requests SET status = $1
    WHERE id = $2 AND status = 'pending' AND (
      ($1 = 'cancelled' AND sender_id = $3) OR ($1 IN ('accepted', 'declined') AND recipient_id = $3)
    )
    RETURNING id
  `, [status, id, req.user.id]);
  if (!rows.length) return res.status(409).json({ error: 'Эта заявка уже обработана или тебе недоступна.' });
  res.json({ ok: true });
});

app.post('/api/requests/:id/meetings', signedIn, async (req, res) => {
  const requestId = Number(req.params.id);
  const topic = clean(req.body?.topic);
  const startsAt = clean(req.body?.startsAt);
  if (!validId(requestId) || topic.length < 2 || topic.length > 140 || !futureTimestamp(startsAt)) {
    return res.status(400).json({ error: 'Укажи тему занятия и выбери дату и время в будущем.' });
  }

  const result = await db.transaction(async client => {
    const { rows: requests } = await client.query(`
      SELECT id FROM exchange_requests
      WHERE id = $1 AND status = 'accepted' AND $2 IN (sender_id, recipient_id)
      FOR UPDATE
    `, [requestId, req.user.id]);
    if (!requests.length) return 'unavailable';

    await client.query(`
      UPDATE exchange_sessions SET status = 'expired'
      WHERE request_id = $1 AND status = 'pending' AND starts_at <= now()
    `, [requestId]);
    const { rows } = await client.query(`
      INSERT INTO exchange_sessions (request_id, proposer_id, topic, starts_at)
      SELECT $1, $2, $3, $4::timestamptz WHERE $4::timestamptz > now()
      ON CONFLICT DO NOTHING RETURNING id
    `, [requestId, req.user.id, topic, startsAt]);
    return rows.length ? 'created' : 'conflict';
  });

  if (result === 'unavailable') {
    return res.status(404).json({ error: 'Предложить время можно только по своей принятой заявке.' });
  }
  if (result === 'conflict') {
    return res.status(409).json({ error: 'Это время уже прошло или у обмена уже есть действующее предложение.' });
  }
  res.status(201).json({ ok: true });
});

app.patch('/api/meetings/:id', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!validId(id) || !['confirmed', 'declined', 'withdrawn'].includes(status)) {
    return res.status(400).json({ error: 'Действие недоступно.' });
  }

  const { rows } = await db.query(`
    UPDATE exchange_sessions m SET status = $1
    FROM exchange_requests r
    WHERE m.id = $2 AND m.request_id = r.id AND m.status = 'pending'
      AND m.starts_at > now() AND r.status = 'accepted' AND $3 IN (r.sender_id, r.recipient_id)
      AND (($1 = 'withdrawn' AND m.proposer_id = $3)
        OR ($1 IN ('confirmed', 'declined') AND m.proposer_id <> $3))
    RETURNING m.id
  `, [status, id, req.user.id]);
  if (!rows.length) {
    return res.status(409).json({ error: 'Это предложение уже обработано, истекло или тебе недоступно.' });
  }
  res.json({ ok: true });
});

async function lockConfirmedMeeting(client, id, userId) {
  const { rows } = await client.query(`
    SELECT m.id, m.starts_at
    FROM exchange_sessions m
    JOIN exchange_requests r ON r.id = m.request_id
    WHERE m.id = $1 AND m.status = 'confirmed' AND r.status = 'accepted' AND $2 IN (r.sender_id, r.recipient_id)
    FOR UPDATE OF m
  `, [id, userId]);
  return rows[0];
}

app.post('/api/meetings/:id/reschedules', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const startsAt = clean(req.body?.startsAt);
  const userId = req.user.id;
  if (!validId(id) || !futureTimestamp(startsAt)) {
    return res.status(400).json({ error: 'Выбери новую дату и время в будущем.' });
  }
  const result = await db.transaction(async client => {
    if (!await lockConfirmedMeeting(client, id, userId)) return 'unavailable';
    await client.query(`
      UPDATE exchange_session_reschedules SET status = 'expired'
      WHERE session_id = $1 AND status = 'pending' AND starts_at <= clock_timestamp()
    `, [id]);
    const { rows } = await client.query(`
      INSERT INTO exchange_session_reschedules (session_id, proposer_id, starts_at)
      SELECT m.id, $2, $3::timestamptz FROM exchange_sessions m
      WHERE m.id = $1 AND $3::timestamptz > clock_timestamp() AND $3::timestamptz <> m.starts_at
        AND NOT EXISTS (SELECT 1 FROM exchange_session_completions c WHERE c.session_id = m.id)
      ON CONFLICT DO NOTHING RETURNING id
    `, [id, userId, startsAt]);
    return rows.length ? 'created' : 'conflict';
  });
  if (result === 'unavailable') return res.status(404).json({ error: 'Подтверждённое занятие недоступно.' });
  if (result === 'conflict') {
    return res.status(409).json({ error: 'Выбери другое время. Если уже есть предложение или отметка о занятии, перенос недоступен.' });
  }
  res.status(201).json({ ok: true });
});

app.patch('/api/meetings/:id/reschedules/:proposalId', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const proposalId = Number(req.params.proposalId);
  const status = req.body?.status;
  const userId = req.user.id;
  if (!validId(id) || !validId(proposalId) || !['accepted', 'declined', 'withdrawn'].includes(status)) {
    return res.status(400).json({ error: 'Действие недоступно.' });
  }
  const updated = await db.transaction(async client => {
    if (!await lockConfirmedMeeting(client, id, userId)) return false;
    const { rows } = await client.query(`
      UPDATE exchange_session_reschedules SET status = $1
      WHERE id = $2 AND session_id = $3 AND status = 'pending' AND starts_at > clock_timestamp()
        AND (($1 = 'withdrawn' AND proposer_id = $4)
          OR ($1 IN ('accepted', 'declined') AND proposer_id <> $4))
      RETURNING starts_at
    `, [status, proposalId, id, userId]);
    if (!rows.length) return false;
    if (status === 'accepted') {
      await client.query('UPDATE exchange_sessions SET starts_at = $1 WHERE id = $2', [rows[0].starts_at, id]);
    }
    return true;
  });
  if (!updated) return res.status(409).json({ error: 'Предложение о переносе уже закрыто или тебе недоступно.' });
  res.json({ ok: true });
});

app.post('/api/meetings/:id/completions', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const userId = req.user.id;
  if (!validId(id)) return res.status(400).json({ error: 'Действие недоступно.' });
  const result = await db.transaction(async client => {
    const meeting = await lockConfirmedMeeting(client, id, userId);
    if (!meeting) return 'unavailable';
    if (new Date(meeting.starts_at).getTime() > Date.now()) return 'early';
    await client.query(`
      INSERT INTO exchange_session_completions (session_id, user_id) VALUES ($1, $2)
      ON CONFLICT DO NOTHING
    `, [id, userId]);
    await client.query(`
      UPDATE exchange_session_reschedules SET status = 'withdrawn'
      WHERE session_id = $1 AND status = 'pending'
    `, [id]);
    return 'marked';
  });
  if (result === 'unavailable') return res.status(404).json({ error: 'Подтверждённое занятие недоступно.' });
  if (result === 'early') return res.status(409).json({ error: 'Отметить занятие можно после наступления его времени.' });
  res.json({ ok: true });
});

app.post('/api/meetings/:id/reviews', signedIn, async (req, res) => {
  const id = Number(req.params.id);
  const rating = req.body?.rating;
  const comment = clean(req.body?.comment);
  const userId = req.user.id;
  if (!validId(id) || !Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 400 ||
      (req.body?.comment !== undefined && typeof req.body.comment !== 'string')) {
    return res.status(400).json({ error: 'Выбери оценку от 1 до 5. Комментарий может содержать до 400 символов.' });
  }
  const { rows } = await db.query(`
    INSERT INTO exchange_reviews (session_id, reviewer_id, reviewee_id, rating, comment)
    SELECT m.id, $2, CASE WHEN r.sender_id = $2 THEN r.recipient_id ELSE r.sender_id END, $3, $4
    FROM exchange_sessions m
    JOIN exchange_requests r ON r.id = m.request_id
    JOIN exchange_session_completions sender ON sender.session_id = m.id AND sender.user_id = r.sender_id
    JOIN exchange_session_completions recipient ON recipient.session_id = m.id AND recipient.user_id = r.recipient_id
    WHERE m.id = $1 AND m.status = 'confirmed' AND r.status = 'accepted' AND $2 IN (r.sender_id, r.recipient_id)
    ON CONFLICT (session_id, reviewer_id) DO NOTHING RETURNING id
  `, [id, userId, rating, comment]);
  if (!rows.length) {
    return res.status(409).json({ error: 'Отзыв можно оставить один раз после того, как оба участника отметят занятие.' });
  }
  res.status(201).json({ ok: true });
});

app.get('/api/notifications/unread', signedIn, async (req, res) => {
  const { rows: [result] } = await db.query(`
    SELECT count(*)::int AS unread FROM exchange_notifications WHERE user_id = $1 AND read_at IS NULL
  `, [req.user.id]);
  res.json(result);
});

app.get('/api/notifications', signedIn, async (req, res) => {
  const { rows: [result] } = await db.query(`
    SELECT
      (SELECT count(*)::int FROM exchange_notifications WHERE user_id = $1 AND read_at IS NULL) AS unread,
      COALESCE((SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.id DESC) FROM (
        SELECT n.id, n.request_id, n.kind, n.created_at, n.read_at, u.name AS partner
        FROM exchange_notifications n
        JOIN exchange_requests r ON r.id = n.request_id
        JOIN users u ON u.id = CASE WHEN r.sender_id = n.user_id THEN r.recipient_id ELSE r.sender_id END
        WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT 50
      ) recent), '[]'::jsonb) AS notifications
  `, [req.user.id]);
  res.json(result);
});

app.patch('/api/notifications/read', signedIn, async (req, res) => {
  const { id, throughId } = req.body || {};
  if (validId(id) === validId(throughId)) {
    return res.status(400).json({ error: 'Выбери уведомление или отметь список прочитанным.' });
  }
  if (validId(id)) {
    await db.query(`
      UPDATE exchange_notifications SET read_at = now()
      WHERE user_id = $1 AND id = $2 AND read_at IS NULL
    `, [req.user.id, id]);
  } else {
    await db.query(`
      UPDATE exchange_notifications SET read_at = now()
      WHERE user_id = $1 AND id <= $2 AND read_at IS NULL
    `, [req.user.id, throughId]);
  }
  res.json({ ok: true });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Такой адрес не найден.' }));
app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));
app.use((error, _req, res, _next) => {
  if (error.status === 400) return res.status(400).json({ error: error.type ? 'Проверь формат данных.' : error.message });
  if (error.status === 413) return res.status(413).json({ error: 'Данные слишком длинные.' });
  console.error(error);
  res.status(500).json({ error: 'Не удалось выполнить действие. Попробуй ещё раз.' });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`SkillSwap ALT: http://localhost:${port}`));
