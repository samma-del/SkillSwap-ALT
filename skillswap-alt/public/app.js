const $ = selector => document.querySelector(selector);
const state = { user: null, demo: false, matches: false, catalogRequest: 0 };
const authDialog = $('#auth-dialog');
const authForm = $('#auth-form');
const exchangeDialog = $('#exchange-dialog');
const exchangeForm = $('#exchange-form');
const statusNames = {
  pending: 'Ожидает ответа', accepted: 'Принята', declined: 'Отклонена', cancelled: 'Отозвана'
};
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium' });
let authMode = 'login';
let recipient = null;
let pendingRecipient = null;
let searchTimer;

async function api(path, method = 'GET', body = {}) {
  const options = method === 'GET' ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  };
  const response = await fetch('/api' + path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Действие не выполнено.');
  return data;
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, handler, style = 'outline') {
  const node = element('button', 'button ' + style, label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function notice(node, text, type = 'error') {
  node.textContent = text;
  node.className = 'form-message ' + type;
}

async function run(button, message, action) {
  button.disabled = true;
  notice(message, '');
  try {
    await action();
  } catch (error) {
    notice(message, error.message);
  } finally {
    button.disabled = false;
  }
}

function currentView() {
  const route = location.hash.slice(1);
  return ['catalog', 'profile', 'requests'].includes(route) ? route : 'catalog';
}

async function refreshSession() {
  const session = await api('/session');
  state.user = session.user;
  state.demo = session.demo;
  $('#auth').textContent = state.user ? 'Мой аккаунт' : 'Войти';
}

function setAuthMode(mode) {
  authMode = mode;
  const register = mode === 'register';
  $('#auth-title').textContent = register ? 'Создать аккаунт' : 'Вход';
  $('#auth-submit').textContent = register ? 'Зарегистрироваться' : 'Войти';
  $('#auth-switch').textContent = register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт';
  $('#name-field').hidden = !register;
  authForm.elements.name.required = register;
  authForm.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  $('#demo').hidden = !state.demo || register;
  notice(authForm.querySelector('.form-message'), '');
}

function openAuth(mode = 'login', nextRecipient = null) {
  pendingRecipient = nextRecipient;
  authForm.reset();
  setAuthMode(mode);
  authDialog.showModal();
}

async function authenticate(credentials, mode) {
  await api('/' + mode, 'POST', credentials);
  await refreshSession();
  const nextRecipient = pendingRecipient;
  authDialog.close();
  pendingRecipient = null;
  if (mode === 'register' && !nextRecipient && currentView() !== 'profile') location.hash = 'profile';
  else await render();
  if (nextRecipient) openExchange(nextRecipient);
}

$('#auth').addEventListener('click', () => {
  if (state.user) location.hash = 'profile';
  else openAuth();
});
$('#auth-switch').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
authForm.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, authForm.querySelector('.form-message'), () => {
    return authenticate(Object.fromEntries(new FormData(authForm)), authMode);
  });
});
$('#demo').addEventListener('click', event => {
  run(event.currentTarget, authForm.querySelector('.form-message'), () => authenticate({
    email: 'demo@skillswap.local', password: 'SkillSwapDemo2026'
  }, 'login'));
});
for (const dialog of [authDialog, exchangeDialog]) {
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());
}

function emptyState(container, message, action) {
  const box = element('div', 'empty');
  box.append(element('p', '', message));
  if (action) {
    action.style.marginTop = '12px';
    box.append(action);
  }
  container.replaceChildren(box);
}

function skillGroup(label, skills, shared) {
  const group = element('div', 'skill-set');
  const tags = element('div', 'tags');
  if (!skills.length) tags.append(element('span', '', 'Пока не указано'));
  for (const skill of skills) {
    tags.append(element('span', shared.includes(skill) ? 'tag shared' : 'tag', skill));
  }
  group.append(element('strong', '', label), tags);
  return group;
}

function openExchange(person) {
  if (!state.user) return openAuth('login', person);
  recipient = person;
  exchangeForm.reset();
  notice(exchangeForm.querySelector('.form-message'), '');
  $('#recipient-label').textContent = 'Получатель — ' + person.name;
  if (person.matched) {
    exchangeForm.elements.message.value =
      'Привет! Могу помочь с ' + person.you_can_teach[0] +
      ' и хочу разобраться в ' + person.they_can_teach[0] + '. Давай обменяемся навыками?';
  }
  exchangeDialog.showModal();
}

exchangeForm.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, exchangeForm.querySelector('.form-message'), async () => {
    await api('/requests', 'POST', { recipient: recipient.id, message: exchangeForm.elements.message.value });
    exchangeDialog.close();
    location.hash = 'requests';
  });
});

function personCard(person) {
  const card = element('article', 'card');
  const top = element('div', 'card-top');
  const initials = person.name.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
  const avatar = element('span', 'avatar', initials);
  avatar.setAttribute('aria-hidden', 'true');
  top.append(avatar, element('h3', '', person.name));
  card.append(top);
  if (person.bio) card.append(element('p', 'bio', person.bio));
  card.append(
    skillGroup('Может научить', person.teach, person.they_can_teach),
    skillGroup('Хочет изучить', person.learn, person.you_can_teach)
  );
  if (person.matched) card.append(element('p', 'match', '✓ Взаимное совпадение'));
  if (person.active_request) {
    const link = element('a', 'button outline', 'Открыть заявки');
    link.href = '#requests';
    card.append(link);
  } else {
    card.append(button('Предложить обмен', () => openExchange(person)));
  }
  return card;
}

async function renderCatalog() {
  const ticket = ++state.catalogRequest;
  const people = $('#people');
  const count = $('#count');
  $('#all').setAttribute('aria-pressed', String(!state.matches));
  $('#matches').setAttribute('aria-pressed', String(state.matches));
  count.textContent = '';
  if (state.matches && !state.user) {
    return emptyState(people, 'Войди и укажи навыки, чтобы увидеть совпадения.', button('Войти', () => openAuth()));
  }
  if (state.matches && (!state.user.teach.length || !state.user.learn.length)) {
    return emptyState(people, 'Добавь навыки в оба списка своего профиля.',
      button('Открыть профиль', () => { location.hash = 'profile'; }));
  }

  try {
    const params = new URLSearchParams({ q: $('#search').value, matches: String(state.matches) });
    const data = await api('/people?' + params);
    if (ticket !== state.catalogRequest) return;
    count.textContent = 'Найдено: ' + data.people.length;
    if (!data.people.length) {
      const message = $('#search').value ? 'По этому запросу ничего не найдено.' :
        state.matches ? 'Пока нет студентов с взаимными совпадениями.' : 'В каталоге пока нет заполненных профилей.';
      return emptyState(people, message);
    }
    people.replaceChildren(...data.people.map(personCard));
  } catch (error) {
    if (ticket === state.catalogRequest) emptyState(people, error.message, button('Повторить', renderCatalog));
  }
}

$('#search').addEventListener('input', () => {
  state.catalogRequest++;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderCatalog, 200);
});
$('#all').addEventListener('click', () => {
  state.matches = false;
  renderCatalog();
});
$('#matches').addEventListener('click', () => {
  state.matches = true;
  renderCatalog();
});

function renderProfile() {
  const container = $('#profile-content');
  if (!state.user) {
    return emptyState(container, 'Создай аккаунт или войди, чтобы сохранить свои навыки.',
      button('Создать аккаунт', () => openAuth('register'), 'primary'));
  }
  container.replaceChildren($('#profile-template').content.cloneNode(true));
  const form = $('#profile-form');
  const message = form.querySelector('.form-message');
  for (const field of ['name', 'bio', 'teach', 'learn']) {
    const value = state.user[field];
    form.elements[field].value = Array.isArray(value) ? value.join(', ') : value;
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    run(event.submitter, message, async () => {
      await api('/profile', 'PATCH', Object.fromEntries(new FormData(form)));
      await refreshSession();
      notice(message, 'Профиль сохранён.', 'success');
    });
  });
  $('#logout').addEventListener('click', event => {
    run(event.currentTarget, message, async () => {
      await api('/logout', 'POST');
      state.matches = false;
      await refreshSession();
      location.hash = 'catalog';
    });
  });
}

async function renderRequests() {
  const container = $('#request-list');
  if (!state.user) return emptyState(container, 'Войди, чтобы просматривать заявки.', button('Войти', () => openAuth()));
  container.replaceChildren(element('p', 'empty', 'Загрузка заявок…'));
  try {
    const { requests } = await api('/requests');
    if (!requests.length) {
      return emptyState(container, 'У тебя пока нет заявок.',
        button('Открыть каталог', () => { location.hash = 'catalog'; }));
    }
    container.replaceChildren(...requests.map(request => {
      const card = element('article', 'request');
      const direction = request.incoming ? 'Входящая' : 'Исходящая';
      const date = dateFormat.format(new Date(request.created_at));
      card.append(element('h3', '', request.partner),
        element('p', 'meta', [direction, statusNames[request.status], date].join(' · ')));
      if (request.message) card.append(element('p', 'request-message', request.message));
      if (request.status === 'pending') {
        const actions = element('div', 'form-actions');
        const message = element('p', 'form-message');
        message.setAttribute('role', 'status');
        function action(label, status, style) {
          return button(label, event => {
            const controls = [...actions.querySelectorAll('button')];
            for (const control of controls) control.disabled = true;
            run(event.currentTarget, message, async () => {
              await api('/requests/' + request.id, 'PATCH', { status });
              await renderRequests();
            }).finally(() => {
              for (const control of controls) control.disabled = false;
            });
          }, style);
        }
        if (request.incoming) actions.append(action('Принять', 'accepted', 'primary'), action('Отклонить', 'declined'));
        else actions.append(action('Отозвать', 'cancelled'));
        card.append(actions, message);
      }
      return card;
    }));
  } catch (error) {
    emptyState(container, error.message, button('Повторить', renderRequests));
  }
}

async function render() {
  const view = currentView();
  for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== view;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'profile') renderProfile();
  else if (view === 'requests') await renderRequests();
  else await renderCatalog();
}

try {
  await refreshSession();
  $('#boot-status').hidden = true;
  window.addEventListener('hashchange', render);
  await render();
} catch {
  $('#boot-status').textContent = 'Не удалось подключиться к серверу. Обнови страницу.';
}
