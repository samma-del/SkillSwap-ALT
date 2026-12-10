const $ = selector => document.querySelector(selector);
const state = { user: null, demo: false, catalogFilter: 'all', catalogRequest: 0 };
const catalogFilters = document.querySelectorAll('[data-catalog-filter]');
const catalogOptions = $('#catalog-options-form');
const meetingFormatLabels = { online: 'Онлайн', campus: 'В университете', either: 'Онлайн и в университете' };
const authDialog = $('#auth-dialog');
const authForm = $('#auth-form');
const exchangeDialog = $('#exchange-dialog');
const exchangeForm = $('#exchange-form');
const meetingDialog = $('#meeting-dialog');
const meetingForm = $('#meeting-form');
const reviewDialog = $('#review-dialog');
const reviewForm = $('#review-form');
const reviewsDialog = $('#reviews-dialog');
const statusNames = {
  pending: 'Ожидает ответа', accepted: 'Принята', declined: 'Отклонена', cancelled: 'Отозвана'
};
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium' });
const ratingFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const reviewPlural = new Intl.PluralRules('ru');
const reviewWords = { one: 'отзыв', few: 'отзыва', many: 'отзывов', other: 'отзыва' };
const meetingDateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
});
const meetingStatusNames = {
  confirmed: 'Подтверждено', declined: 'Время отклонено', withdrawn: 'Предложение отозвано', expired: 'Время прошло'
};
const notificationTitles = {
  request_created: 'Новая заявка на обмен',
  request_accepted: 'Заявка принята',
  request_declined: 'Заявка отклонена',
  meeting_proposed: 'Предложено время занятия',
  meeting_confirmed: 'Время занятия подтверждено',
  meeting_declined: 'Время занятия отклонено',
  reschedule_proposed: 'Предложен перенос занятия',
  reschedule_accepted: 'Перенос занятия подтверждён',
  reschedule_declined: 'Перенос занятия отклонён',
  meeting_marked: 'Партнёр отметил, что занятие состоялось'
};
let authMode = 'login';
let recipient = null;
let pendingRecipient = null;
let searchTimer;
let meetingFormPath;
let reviewingMeetingId;
let notificationTicket = 0;
let displayedUnread = 0;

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
  const route = location.hash.slice(1).split('/')[0];
  return ['catalog', 'profile', 'requests', 'notifications'].includes(route) ? route : 'catalog';
}

async function refreshSession() {
  const session = await api('/session');
  state.user = session.user;
  state.demo = session.demo;
  $('#auth').textContent = state.user ? 'Мой аккаунт' : 'Войти';
  refreshNotificationBadge();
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
for (const dialog of [authDialog, exchangeDialog, meetingDialog, reviewDialog, reviewsDialog]) {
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

function localDateInput(date) {
  const localTime = date.getTime() - date.getTimezoneOffset() * 60_000;
  return new Date(localTime).toISOString().slice(0, 16);
}

function openMeeting(request, rescheduling = false) {
  meetingFormPath = rescheduling
    ? '/meetings/' + request.meeting.id + '/reschedules'
    : '/requests/' + request.id + '/meetings';
  meetingForm.reset();
  meetingForm.elements.topic.value = request.meeting?.topic || request.suggested_topic;
  meetingForm.elements.topic.disabled = rescheduling;
  meetingForm.elements.startsAt.min = localDateInput(new Date(Date.now() + 60_000));
  notice(meetingForm.querySelector('.form-message'), '');
  $('#meeting-partner').textContent = 'Партнёр — ' + request.partner;
  $('#meeting-title').textContent = rescheduling ? 'Перенести занятие' : 'Предложить время';
  $('#meeting-topic-field').hidden = rescheduling;
  const current = $('#meeting-current');
  current.hidden = !rescheduling;
  current.textContent = rescheduling ? 'Текущее время — ' + meetingDateFormat.format(new Date(request.meeting.starts_at)) : '';
  meetingDialog.showModal();
}

meetingForm.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, meetingForm.querySelector('.form-message'), async () => {
    const selectedTime = meetingForm.elements.startsAt.value;
    const date = new Date(selectedTime);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now() || localDateInput(date) !== selectedTime) {
      throw new Error('Выбери доступную дату и время в будущем.');
    }
    const data = { startsAt: date.toISOString() };
    if (!meetingForm.elements.topic.disabled) data.topic = meetingForm.elements.topic.value;
    await api(meetingFormPath, 'POST', data);
    meetingDialog.close();
    await renderRequests();
  });
});

function personCard(person) {
  const card = element('article', 'card');
  const top = element('div', 'card-top');
  const initials = person.name.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
  const avatar = element('span', 'avatar', initials);
  avatar.setAttribute('aria-hidden', 'true');
  top.append(avatar, element('h3', '', person.name));
  const favoriteMessage = element('p', 'form-message');
  favoriteMessage.setAttribute('role', 'status');
  if (state.user) top.append(favoriteButton(person, favoriteMessage));
  card.append(top);
  if (person.meeting_format) card.append(element('p', 'format-tag', meetingFormatLabels[person.meeting_format]));
  if (person.review_count) {
    const ratings = element('div', 'review-actions');
    const summary = ratingSummary(person);
    ratings.append(element('span', 'rating-summary', '★ ' + summary),
      button('Читать отзывы', () => openReviews(person), 'outline compact'));
    card.append(ratings);
  }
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
  card.append(favoriteMessage);
  return card;
}

function favoriteButton(person, message) {
  const control = element('button', 'favorite-button');
  const icon = element('span');
  icon.setAttribute('aria-hidden', 'true');
  control.append(icon);
  control.type = 'button';
  control.setAttribute('aria-label', 'Избранное — ' + person.name);

  function draw(favorite) {
    person.favorite = favorite;
    control.setAttribute('aria-pressed', String(favorite));
    control.title = favorite ? 'Убрать из избранного' : 'Добавить в избранное';
    icon.textContent = favorite ? '♥' : '♡';
  }

  draw(person.favorite);
  control.addEventListener('click', () => run(control, message, async () => {
    const { favorite } = await api('/favorites/' + person.id, 'PATCH', { favorite: !person.favorite });
    draw(favorite);
    if (!favorite && state.catalogFilter === 'favorites' && currentView() === 'catalog') {
      await renderCatalog();
      $('[data-catalog-filter="favorites"]').focus();
    } else {
      notice(message, favorite ? 'Добавлено в избранное.' : 'Удалено из избранного.', 'success');
    }
  }));
  return control;
}

function ratingSummary(person) {
  const count = person.review_count;
  return ratingFormat.format(person.average_rating) + ' из 5 · ' + count + ' ' + reviewWords[reviewPlural.select(count)];
}

function reviewCard(review) {
  const card = element('article', 'request');
  const header = element('div', 'review-heading');
  header.append(element('h3', '', review.author), element('span', 'rating-summary', '★ ' + review.rating + ' из 5'));
  const date = element('time', 'meta', dateFormat.format(new Date(review.created_at)));
  date.dateTime = review.created_at;
  card.append(header, date);
  if (review.comment) card.append(element('p', 'request-message', review.comment));
  return card;
}

function openReviews(person) {
  $('#reviews-partner').textContent = person.name + ' · ' + ratingSummary(person);
  const list = element('div', 'request-list');
  const message = element('p', 'form-message');
  message.setAttribute('role', 'status');
  const more = button('Показать ещё', loadReviews);
  more.hidden = true;
  const loading = element('p', 'field-help', 'Загрузка отзывов…');
  $('#public-reviews').replaceChildren(list, loading, message, more);
  reviewsDialog.showModal();
  let before = null;

  async function loadReviews() {
    await run(more, message, async () => {
      try {
        const path = '/people/' + person.id + '/reviews' + (before ? '?before=' + before : '');
        const { reviews, nextBefore } = await api(path);
        list.append(...reviews.map(reviewCard));
        if (!list.children.length) emptyState(list, 'Отзывов пока нет.');
        before = nextBefore;
        more.hidden = !before;
        more.textContent = 'Показать ещё';
      } catch (error) {
        more.hidden = false;
        more.textContent = 'Повторить';
        throw error;
      } finally {
        loading.hidden = true;
      }
    });
  }
  loadReviews();
}

async function renderCatalog() {
  const ticket = ++state.catalogRequest;
  const people = $('#people');
  const count = $('#count');
  const matches = state.catalogFilter === 'matches';
  const favorites = state.catalogFilter === 'favorites';
  const filters = Object.fromEntries(Array.from(new FormData(catalogOptions), ([key, value]) => [key, value.trim()]));
  const activeFilters = Object.values(filters).filter(Boolean).length;
  const filterCount = $('#active-filters');
  filterCount.hidden = activeFilters === 0;
  filterCount.textContent = String(activeFilters);
  $('#reset-catalog-options').disabled = activeFilters === 0;
  for (const filter of catalogFilters) {
    filter.setAttribute('aria-pressed', String(filter.dataset.catalogFilter === state.catalogFilter));
  }
  count.textContent = '';
  if ((matches || favorites) && !state.user) {
    const message = favorites ? 'Войди, чтобы открыть избранное.' : 'Войди и укажи навыки, чтобы увидеть совпадения.';
    return emptyState(people, message, button('Войти', () => openAuth()));
  }
  if (matches && (!state.user.teach.length || !state.user.learn.length)) {
    return emptyState(people, 'Добавь навыки в оба списка своего профиля.',
      button('Открыть профиль', () => { location.hash = 'profile'; }));
  }

  try {
    const params = new URLSearchParams({
      ...filters, q: $('#search').value, matches: String(matches), favorites: String(favorites)
    });
    const data = await api('/people?' + params);
    if (ticket !== state.catalogRequest) return;
    count.textContent = 'Найдено: ' + data.people.length;
    if (!data.people.length) {
      let message = 'В каталоге пока нет заполненных профилей.';
      if ($('#search').value) message = 'По этому запросу ничего не найдено.';
      else if (activeFilters) message = 'По выбранным фильтрам ничего не найдено.';
      else if (matches) message = 'Пока нет студентов с взаимными совпадениями.';
      else if (favorites) message = 'Нажми на сердечко в карточке студента, чтобы сохранить его здесь.';
      return emptyState(people, message);
    }
    people.replaceChildren(...data.people.map(personCard));
  } catch (error) {
    if (ticket === state.catalogRequest) emptyState(people, error.message, button('Повторить', renderCatalog));
  }
}

function scheduleCatalogRender() {
  state.catalogRequest++;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderCatalog, 200);
}

$('#search').addEventListener('input', scheduleCatalogRender);
catalogOptions.addEventListener('input', scheduleCatalogRender);
catalogOptions.addEventListener('reset', scheduleCatalogRender);
catalogOptions.addEventListener('submit', event => {
  event.preventDefault();
  clearTimeout(searchTimer);
  renderCatalog();
});
for (const filter of catalogFilters) {
  filter.addEventListener('click', () => {
    state.catalogFilter = filter.dataset.catalogFilter;
    renderCatalog();
  });
}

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
  form.elements.meetingFormat.value = state.user.meeting_format || '';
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
      state.catalogFilter = 'all';
      await refreshSession();
      location.hash = 'catalog';
    });
  });
  renderProfileMeetings($('#profile-meetings'), $('#meeting-history'));
}

function meetingStatus(meeting) {
  if (meeting.status === 'pending') return meeting.proposed_by_me ? 'Ожидает подтверждения' : 'Нужно подтвердить время';
  if (meeting.completion_count === 2) return 'Занятие состоялось';
  if (meeting.marked_by_me) return 'Ожидает отметки партнёра';
  if (meeting.completion_count === 1) return 'Партнёр отметил занятие';
  return meetingStatusNames[meeting.status];
}

function meetingTime(startsAt) {
  const date = element('time', 'meeting-date', meetingDateFormat.format(new Date(startsAt)));
  date.dateTime = startsAt;
  return date;
}

function meetingSummary(meeting, heading, partner) {
  const info = element('div', 'meeting-summary');
  const badge = element('span', 'meeting-status', meetingStatus(meeting));
  badge.dataset.status = meeting.completion_count === 2 ? 'completed' : meeting.status;
  info.append(element(heading, '', meeting.topic));
  if (partner) info.append(element('p', 'meta', 'Партнёр — ' + partner));
  const details = element('div', 'meeting-details');
  details.append(meetingTime(meeting.starts_at), badge);
  info.append(details);
  return info;
}

function openReview(meeting, partner) {
  reviewingMeetingId = meeting.id;
  reviewForm.reset();
  $('#review-partner').textContent = 'Партнёр — ' + partner;
  notice(reviewForm.querySelector('.form-message'), '');
  reviewDialog.showModal();
}

reviewForm.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, reviewForm.querySelector('.form-message'), async () => {
    await api('/meetings/' + reviewingMeetingId + '/reviews', 'POST', {
      rating: Number(reviewForm.elements.rating.value),
      comment: reviewForm.elements.comment.value
    });
    reviewDialog.close();
    if (currentView() === 'profile') await renderProfileMeetings($('#profile-meetings'), $('#meeting-history'));
  });
});

function profileMeetingCard({ meeting, partner, reschedule }) {
  const card = element('article', 'request');
  card.append(meetingSummary(meeting, 'h3', partner));
  if (reschedule) card.append(element('p', 'meta', 'Предложен перенос. Ответить можно в заявках.'));
  if (meeting.completion_count < 2) {
    const link = element('a', 'meeting-link', 'Открыть заявки');
    link.href = '#requests';
    card.append(link);
  } else if (meeting.reviewed_by_me) {
    card.append(element('p', 'meta', 'Отзыв опубликован'));
  } else {
    const actions = element('div', 'form-actions');
    actions.append(button('Оставить отзыв', () => openReview(meeting, partner), 'primary'));
    card.append(actions);
  }
  return card;
}

async function renderProfileMeetings(container, history) {
  container.replaceChildren(element('p', 'empty', 'Загрузка занятий…'));
  try {
    const { requests } = await api('/requests');
    const scheduled = requests
      .filter(({ meeting }) => ['pending', 'confirmed'].includes(meeting?.status) && meeting.completion_count < 2)
      .sort((a, b) => new Date(a.meeting.starts_at) - new Date(b.meeting.starts_at));
    const completed = requests
      .filter(({ meeting }) => meeting?.completion_count === 2)
      .sort((a, b) => new Date(b.meeting.starts_at) - new Date(a.meeting.starts_at));
    history.replaceChildren(...completed.map(profileMeetingCard));
    history.closest('section').hidden = completed.length === 0;
    if (!scheduled.length) {
      return emptyState(container, 'Нет запланированных занятий.',
        button('Открыть заявки', () => { location.hash = 'requests'; }));
    }
    container.replaceChildren(...scheduled.map(profileMeetingCard));
  } catch (error) {
    emptyState(container, error.message, button('Повторить', () => renderProfileMeetings(container, history)));
  }
}

function requestControls(card, path, choices, method = 'PATCH') {
  const actions = element('div', 'form-actions');
  const message = element('p', 'form-message');
  message.setAttribute('role', 'status');
  const controls = choices.map(([label, status, style]) => button(label, event => {
    for (const control of controls) control.disabled = true;
    run(event.currentTarget, message, async () => {
      await api(path, method, status ? { status } : {});
      await renderRequests();
    }).finally(() => {
      for (const control of controls) control.disabled = false;
    });
  }, style));
  actions.append(...controls);
  card.append(actions, message);
}

function appendConfirmedMeetingActions(section, request) {
  const { meeting, reschedule } = request;
  const path = '/meetings/' + meeting.id;
  if (reschedule) {
    const proposal = element('div', 'reschedule-proposal');
    const label = reschedule.proposed_by_me ? 'Предложено новое время' : 'Партнёр предлагает новое время';
    proposal.append(element('strong', '', label), meetingTime(reschedule.starts_at));
    const choices = reschedule.proposed_by_me
      ? [['Отозвать перенос', 'withdrawn']]
      : [['Подтвердить перенос', 'accepted', 'primary'], ['Отклонить перенос', 'declined']];
    requestControls(proposal, path + '/reschedules/' + reschedule.id, choices);
    section.append(proposal);
  } else if (meeting.completion_count === 0) {
    const actions = element('div', 'form-actions');
    actions.append(button('Перенести занятие', () => openMeeting(request, true)));
    section.append(actions);
  }
  if (meeting.started && !meeting.marked_by_me) {
    requestControls(section, path + '/completions', [['Занятие состоялось', null, 'primary']], 'POST');
  }
}

function appendMeeting(card, request) {
  const { meeting } = request;
  const section = element('div', 'request-meeting');
  if (meeting) section.append(meetingSummary(meeting, 'h4'));
  if (meeting?.status === 'pending') {
    const choices = meeting.proposed_by_me
      ? [['Отозвать время', 'withdrawn']]
      : [['Подтвердить время', 'confirmed', 'primary'], ['Отклонить время', 'declined']];
    requestControls(section, '/meetings/' + meeting.id, choices);
  } else if (meeting?.status === 'confirmed') {
    if (meeting.completion_count < 2) appendConfirmedMeetingActions(section, request);
  } else {
    const label = meeting ? 'Предложить другое время' : 'Предложить время';
    const actions = element('div', 'form-actions');
    actions.append(button(label, () => openMeeting(request), 'primary'));
    section.append(actions);
  }
  card.append(section);
}

async function renderRequests(focusRequest = false) {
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
      card.id = 'request-' + request.id;
      card.tabIndex = -1;
      const direction = request.incoming ? 'Входящая' : 'Исходящая';
      const date = dateFormat.format(new Date(request.created_at));
      card.append(element('h3', '', request.partner),
        element('p', 'meta', [direction, statusNames[request.status], date].join(' · ')));
      if (request.message) card.append(element('p', 'request-message', request.message));
      if (request.status === 'pending') {
        const choices = request.incoming
          ? [['Принять', 'accepted', 'primary'], ['Отклонить', 'declined']]
          : [['Отозвать', 'cancelled']];
        requestControls(card, '/requests/' + request.id, choices);
      }
      if (request.status === 'accepted') appendMeeting(card, request);
      return card;
    }));
    const requestId = location.hash.match(/^#requests\/(\d+)$/)?.[1];
    if (focusRequest && requestId) {
      const card = document.getElementById('request-' + requestId);
      if (card) {
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: 'start' });
      }
    }
  } catch (error) {
    emptyState(container, error.message, button('Повторить', renderRequests));
  }
}

function updateNotificationBadge(unread) {
  displayedUnread = unread;
  const badge = $('#notification-badge');
  badge.hidden = unread === 0;
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.parentElement.setAttribute('aria-label', unread ? 'Уведомления, непрочитанных: ' + unread : 'Уведомления');
}

async function refreshNotificationBadge(refreshList = false) {
  const ticket = ++notificationTicket;
  if (!state.user) return updateNotificationBadge(0);
  try {
    const { unread } = await api('/notifications/unread');
    if (ticket !== notificationTicket) return;
    if (refreshList && currentView() === 'notifications' && unread !== displayedUnread) {
      await renderNotifications();
    } else {
      updateNotificationBadge(unread);
    }
  } catch {
    // The next refresh can recover from a temporary network failure.
  }
}

function notificationCard(notification) {
  const card = element('article', 'request notification-card');
  const title = element('h3', '', notificationTitles[notification.kind]);
  const date = element('time', 'meta', meetingDateFormat.format(new Date(notification.created_at)));
  date.dateTime = notification.created_at;
  if (!notification.read_at) {
    card.classList.add('notification-unread');
    title.append(element('span', 'notification-marker', 'Новое'));
  }
  card.append(title, element('p', 'meta', 'Партнёр — ' + notification.partner), date);
  const message = element('p', 'form-message');
  message.setAttribute('role', 'status');
  const actions = element('div', 'form-actions');
  actions.append(button('Открыть заявку', event => {
    run(event.currentTarget, message, async () => {
      if (!notification.read_at) await api('/notifications/read', 'PATCH', { id: notification.id });
      location.hash = 'requests/' + notification.request_id;
    });
  }));
  card.append(actions, message);
  return card;
}

async function renderNotifications() {
  const ticket = ++notificationTicket;
  const container = $('#notification-list');
  const message = $('#notification-message');
  const markAll = $('#read-notifications');
  markAll.hidden = true;
  notice(message, '');
  if (!state.user) return emptyState(container, 'Войди, чтобы увидеть уведомления.', button('Войти', () => openAuth()));
  container.replaceChildren(element('p', 'empty', 'Загрузка уведомлений…'));
  try {
    const { notifications, unread } = await api('/notifications');
    if (currentView() !== 'notifications') return;
    if (ticket === notificationTicket) updateNotificationBadge(unread);
    if (!notifications.length) return emptyState(container, 'Новых событий пока нет.');
    container.replaceChildren(...notifications.map(notificationCard));
    markAll.hidden = unread === 0;
    markAll.onclick = () => run(markAll, message, async () => {
      await api('/notifications/read', 'PATCH', { throughId: notifications[0].id });
      await renderNotifications();
    });
  } catch (error) {
    emptyState(container, error.message, button('Повторить', renderNotifications));
  }
}

async function render() {
  const view = currentView();
  for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== view;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'notifications') return renderNotifications();
  refreshNotificationBadge();
  if (view === 'profile') renderProfile();
  else if (view === 'requests') await renderRequests(true);
  else await renderCatalog();
}

try {
  await refreshSession();
  $('#boot-status').hidden = true;
  window.addEventListener('hashchange', render);
  setInterval(() => {
    if (!document.hidden) refreshNotificationBadge(true);
  }, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshNotificationBadge(true);
  });
  await render();
} catch {
  $('#boot-status').textContent = 'Не удалось подключиться к серверу. Обнови страницу.';
}
