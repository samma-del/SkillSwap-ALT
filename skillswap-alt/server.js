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

async function updateProfile(client, id, { name, bio, teach, learn }) {
  await client.query('UPDATE users SET name = $1, bio = $2 WHERE id = $3', [name, bio, id]);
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
  u.id, u.name, u.bio,
  ARRAY(SELECT s.name FROM user_skills us JOIN skills s ON s.id = us.skill_id
        WHERE us.user_id = u.id AND us.direction = 'teach' ORDER BY s.name) AS teach,
  ARRAY(SELECT s.name FROM user_skills us JOIN skills s ON s.id = us.skill_id
        WHERE us.user_id = u.id AND us.direction = 'learn' ORDER BY s.name) AS learn
`;

if (isDemo) {
  const demos = [
    ['demo@skillswap.local', 'Алия Сулеймен', 'Люблю объяснять SQL на примерах. Хочу научиться собирать макеты.', ['SQL', 'PostgreSQL'], ['Figma']],
    ['aruzhan@skillswap.local', 'Аружан Касымова', 'Делаю прототипы приложений. Могу разобрать твой первый макет вместе с тобой.', ['Figma', 'UI/UX'], ['SQL']],
    ['daniyar@skillswap.local', 'Данияр Иманов', 'Пишу на Python и хочу научиться проводить исследования для интерфейсов.', ['Python', 'Git'], ['Figma', 'UI/UX']],
    ['kamila@skillswap.local', 'Камила Омарова', 'Помогаю с английским для презентаций и хочу освоить основы разработки.', ['Английский', 'Презентации'], ['JavaScript']],
    ['timur@skillswap.local', 'Тимур Алимов', 'Помогу собрать первый сайт. Ищу партнёра для практики английского.', ['JavaScript', 'HTML/CSS'], ['Английский']],
    ['ayana@skillswap.local', 'Аяна Нурлан', 'Объясняю Auto Layout и компоненты. Хочу научиться писать запросы к базе.', ['Figma'], ['SQL', 'PostgreSQL']],
    ['askar@skillswap.local', 'Аскар Жумабек', 'Разбираю учебные задачи по базам данных и учусь визуализировать результаты.', ['SQL', 'Excel'], ['Python']]
  ];
  await db.transaction(async client => {
    for (const [email, name, bio, teach, learn] of demos) {
      const { rows } = await client.query(`
        INSERT INTO users (email, name, bio, password_hash) VALUES ($1, $2, $3, $4)
        ON CONFLICT (email) DO NOTHING RETURNING id
      `, [email, name, bio, await passwordHash('SkillSwapDemo2026')]);
      if (rows.length) await updateProfile(client, rows[0].id, { name, bio, teach, learn });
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
  await db.transaction(client => updateProfile(client, req.user.id, { name, bio, teach, learn }));
  res.json({ ok: true });
});

app.get('/api/people', async (req, res) => {
  const current = req.user?.id || null;
  const query = clean(req.query.q).slice(0, 80);
  const onlyMatches = req.query.matches === 'true';
  const { rows } = await db.query(`
    WITH catalog AS (
      SELECT ${profileColumns},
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
      WHERE u.id IS DISTINCT FROM $1
        AND EXISTS (SELECT 1 FROM user_skills us WHERE us.user_id = u.id)
        AND ($2 = '' OR strpos(lower(u.name), lower($2)) > 0 OR EXISTS (
          SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
          WHERE us.user_id = u.id AND strpos(s.normalized_name, lower($2)) > 0
        ))
    ), ranked AS (
      SELECT *, cardinality(they_can_teach) > 0 AND cardinality(you_can_teach) > 0 AS matched FROM catalog
    )
    SELECT * FROM ranked WHERE NOT $3 OR matched
    ORDER BY matched DESC, name, id
  `, [current, query, onlyMatches]);
  res.json({ people: rows });
});

app.get('/api/requests', signedIn, async (req, res) => {
  const { rows } = await db.query(`
    SELECT r.id, r.status, r.message, r.created_at, u.name AS partner,
      (r.recipient_id = $1) AS incoming
    FROM exchange_requests r
    JOIN users u ON u.id = CASE WHEN r.sender_id = $1 THEN r.recipient_id ELSE r.sender_id END
    WHERE r.sender_id = $1 OR r.recipient_id = $1
    ORDER BY r.created_at DESC, r.id DESC
  `, [req.user.id]);
  res.json({ requests: rows });
});

app.post('/api/requests', signedIn, async (req, res) => {
  const recipient = req.body?.recipient;
  const message = clean(req.body?.message);
  if (!Number.isInteger(recipient) || recipient < 1 || recipient > 2147483647 ||
      recipient === req.user.id || message.length > 500) {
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
  if (!Number.isInteger(id) || id < 1 || id > 2147483647 ||
      !['accepted', 'declined', 'cancelled'].includes(status)) {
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
