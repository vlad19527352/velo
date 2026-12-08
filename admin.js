/* ==========================================================================
   «Велобайк» — логика раздела заявок.
   Блоки: сессия → вход → загрузка списка → карточка заявки → повтор.
   Текст заявок выводится через textContent: чужая разметка не исполняется.
   ========================================================================== */
(function () {
  'use strict';

  var loginPanel = document.getElementById('login-panel');
  var listPanel = document.getElementById('list-panel');
  var setupPanel = document.getElementById('setup-panel');

  var loginForm = document.getElementById('login-form');
  var loginBtn = document.getElementById('login-btn');
  var passwordInput = document.getElementById('password');
  var loginError = document.getElementById('login-error');

  var listNode = document.getElementById('request-list');
  var emptyNote = document.getElementById('empty-note');
  var limitInfo = document.getElementById('limit-info');
  var logoutBtn = document.getElementById('logout-btn');
  var refreshBtn = document.getElementById('refresh-btn');

  var limit = 5;

  /* ------------------------------------------------------------------------
     1. Сессия: показываем либо вход, либо список
     ------------------------------------------------------------------------ */
  function checkSession() {
    return fetch('/api/session', { headers: { Accept: 'application/json' } })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        if (!data.admin_ready) {
          show(setupPanel);
          return;
        }
        if (data.authorized) {
          showList();
        } else {
          show(loginPanel);
        }
      })
      .catch(function () {
        showFailure(loginError, passwordInput, 'Сервис не отвечает. Запущен ли сервер?');
        show(loginPanel);
      });
  }

  function show(panel) {
    [loginPanel, listPanel, setupPanel].forEach(function (node) {
      node.hidden = node !== panel;
    });
  }

  function showList() {
    show(listPanel);
    logoutBtn.hidden = false;
    limitInfo.hidden = false;
    loadRequests();
  }

  /* ------------------------------------------------------------------------
     2. Вход и выход
     ------------------------------------------------------------------------ */
  loginForm.addEventListener('submit', function (event) {
    event.preventDefault();

    var password = passwordInput.value;
    if (!password) {
      showFailure(loginError, passwordInput, 'Введите пароль.');
      passwordInput.focus();
      return;
    }

    loginBtn.disabled = true;
    loginBtn.textContent = 'Проверяем…';
    hideFailure(loginError, passwordInput);

    fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ password: password })
    })
      .then(function (response) {
        if (response.ok) {
          passwordInput.value = '';
          showList();
          return;
        }
        return response.json().then(function (data) {
          showFailure(
            loginError,
            passwordInput,
            data.message || 'Неверный пароль.'
          );
        });
      })
      .catch(function () {
        showFailure(loginError, passwordInput, 'Сервис не отвечает. Запущен ли сервер?');
      })
      .then(function () {
        loginBtn.disabled = false;
        loginBtn.textContent = 'Войти';
      });
  });

  logoutBtn.addEventListener('click', function () {
    fetch('/api/logout', { method: 'POST' })
      .then(function () {
        logoutBtn.hidden = true;
        limitInfo.hidden = true;
        listNode.innerHTML = '';
        show(loginPanel);
        passwordInput.focus();
      });
  });

  /* ------------------------------------------------------------------------
     3. Список заявок
     ------------------------------------------------------------------------ */
  refreshBtn.addEventListener('click', loadRequests);

  function loadRequests() {
    refreshBtn.disabled = true;

    fetch('/api/requests', { headers: { Accept: 'application/json' } })
      .then(function (response) {
        if (response.status === 401) {
          logoutBtn.hidden = true;
          limitInfo.hidden = true;
          show(loginPanel);
          return null;
        }
        return response.json();
      })
      .then(function (data) {
        if (!data) {
          return;
        }
        limit = data.limit || 5;
        renderLimit(data.attempts_today || 0, data.mode);
        renderList(data.items || []);
      })
      .catch(function () {
        emptyNote.hidden = false;
        emptyNote.textContent = 'Не удалось загрузить заявки. Проверьте, что сервер запущен.';
      })
      .then(function () {
        refreshBtn.disabled = false;
      });
  }

  function renderLimit(used, mode) {
    var left = Math.max(limit - used, 0);
    var modeNote = mode === 'demo' ? ' · демо-режим' : '';
    limitInfo.textContent = 'Попыток модели сегодня: ' + used + ' из ' + limit
      + ' · осталось ' + left + modeNote;
  }

  function renderList(items) {
    listNode.innerHTML = '';

    if (!items.length) {
      emptyNote.hidden = false;
      return;
    }

    emptyNote.hidden = true;

    items.forEach(function (item) {
      listNode.appendChild(buildCard(item));
    });
  }

  /* ------------------------------------------------------------------------
     4. Карточка заявки
     ------------------------------------------------------------------------ */
  function buildCard(item) {
    var card = document.createElement('li');
    card.className = 'request-card';
    if (item.needs_review) {
      card.classList.add('is-review');
    }

    var head = document.createElement('div');
    head.className = 'request-head';
    head.appendChild(text('span', 'request-number', '№' + item.id));
    head.appendChild(text('span', 'request-date', formatDate(item.created_at)));
    head.appendChild(buildBadge(item));
    card.appendChild(head);

    card.appendChild(text('p', 'request-subject', item.subject));
    card.appendChild(text('p', 'request-body', item.body));

    var meta = document.createElement('div');
    meta.className = 'request-meta';
    meta.appendChild(metaPair('Имя', item.name));
    meta.appendChild(metaPair('Контакт', item.contact));
    if (item.category) {
      meta.appendChild(metaPair('Категория', item.category));
    }
    card.appendChild(meta);

    if (item.summary) {
      card.appendChild(text('p', 'request-summary', item.summary));
    }

    if (item.needs_review) {
      card.appendChild(text('p', 'request-review-flag', 'Нужна ручная проверка'));
    }

    var actions = document.createElement('div');
    actions.className = 'request-actions';

    var retry = document.createElement('button');
    retry.className = 'btn btn-ghost';
    retry.type = 'button';
    retry.textContent = 'Повторить классификацию';
    retry.addEventListener('click', function () {
      retryRequest(item.id, retry);
    });
    actions.appendChild(retry);

    actions.appendChild(text('span', 'request-note', 'Повтор обновит эту же заявку.'));
    card.appendChild(actions);

    return card;
  }

  function buildBadge(item) {
    var badge = document.createElement('span');
    badge.className = 'request-badge';

    if (item.status === 'classified') {
      badge.classList.add('is-ok');
    } else if (item.status === 'limit') {
      badge.classList.add('is-limit');
    } else {
      badge.classList.add('is-warn');
    }

    badge.textContent = item.status_label || item.status;
    return badge;
  }

  /* ------------------------------------------------------------------------
     5. Повтор классификации: та же заявка, новая попытка
     ------------------------------------------------------------------------ */
  function retryRequest(id, button) {
    button.disabled = true;
    button.textContent = 'Классифицируем…';

    fetch('/api/requests/' + id + '/classify', {
      method: 'POST',
      headers: { Accept: 'application/json' }
    })
      .then(function (response) {
        if (response.status === 401) {
          logoutBtn.hidden = true;
          limitInfo.hidden = true;
          show(loginPanel);
          return null;
        }
        return response.json();
      })
      .then(function (data) {
        if (data) {
          loadRequests();
        }
      })
      .catch(function () {
        button.disabled = false;
        button.textContent = 'Повторить классификацию';
      });
  }

  /* ------------------------------------------------------------------------
     6. Мелочи: дата, текст, ошибки
     ------------------------------------------------------------------------ */
  function formatDate(value) {
    if (!value) {
      return '';
    }
    var date = new Date(value);
    if (isNaN(date.getTime())) {
      return value;
    }
    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function metaPair(label, value) {
    var node = document.createElement('span');
    node.appendChild(document.createTextNode(label + ': '));
    var strong = document.createElement('b');
    strong.textContent = value;
    node.appendChild(strong);
    return node;
  }

  function text(tag, className, value) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    node.textContent = value;
    return node;
  }

  function showFailure(node, input, message) {
    node.textContent = message;
    node.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
    }
  }

  function hideFailure(node, input) {
    node.textContent = '';
    node.hidden = true;
    if (input) {
      input.removeAttribute('aria-invalid');
    }
  }

  checkSession();
})();
