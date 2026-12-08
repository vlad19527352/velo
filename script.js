/* ==========================================================================
   «Велобайк» — логика страницы.
   Блоки: элементы → расчёт суммы → проверка полей → ОТПРАВКА ЗАЯВКИ
   → панель результата → якоря → липкая панель.
   Заявка уходит на сервер, сервер сохраняет её в SQLite и классифицирует.
   ========================================================================== */
(function () {
  'use strict';

  var SUBJECT_LIMIT = 80;
  var BODY_LIMIT = 2000;

  /* ------------------------------------------------------------------------
     1. Элементы страницы.
        Цены продублированы в data-price у чекбоксов — меняем там же.
     ------------------------------------------------------------------------ */
  var options = Array.prototype.slice.call(document.querySelectorAll('.option-input'));
  var sumNodes = Array.prototype.slice.call(document.querySelectorAll('[data-sum]'));
  var sumHint = document.querySelector('[data-sum-hint]');
  var servicesError = document.getElementById('services-error');

  var form = document.getElementById('booking-form');
  var submitBtn = document.getElementById('submit-btn');

  var fields = {
    subject: {
      input: document.getElementById('subject'),
      error: document.getElementById('subject-error')
    },
    body: {
      input: document.getElementById('body'),
      error: document.getElementById('body-error')
    },
    name: {
      input: document.getElementById('name'),
      error: document.getElementById('name-error')
    },
    contact: {
      input: document.getElementById('contact'),
      error: document.getElementById('contact-error')
    }
  };

  var consentInput = document.getElementById('consent');
  var consentError = document.getElementById('consent-error');

  var result = document.getElementById('form-result');

  var stickyBar = document.getElementById('sticky-bar');
  var stickyGo = document.getElementById('sticky-go');
  var hero = document.querySelector('.hero');

  var rub = new Intl.NumberFormat('ru-RU');

  /* ------------------------------------------------------------------------
     2. Счётчики символов: человек видит, сколько осталось до предела
     ------------------------------------------------------------------------ */
  document.querySelectorAll('[data-counter-for]').forEach(function (counter) {
    var target = document.getElementById(counter.dataset.counterFor);
    if (!target) {
      return;
    }

    var limit = Number(target.getAttribute('maxlength')) || 0;

    function update() {
      counter.textContent = target.value.length + ' / ' + limit;
      counter.classList.toggle('is-over', limit > 0 && target.value.length > limit);
    }

    target.addEventListener('input', update);
    update();
  });

  /* ------------------------------------------------------------------------
     3. Расчёт суммы: отмечаем услуги → складываем → обновляем все места,
        где показывается итог (блок расчёта и липкая панель).
     ------------------------------------------------------------------------ */
  function selectedServices() {
    return options
      .filter(function (option) { return option.checked; })
      .map(function (option) {
        return {
          label: option.dataset.label,
          price: Number(option.dataset.price)
        };
      });
  }

  function totalOf(list) {
    return list.reduce(function (acc, item) { return acc + item.price; }, 0);
  }

  function formatSum(value) {
    return rub.format(value) + ' ₽';
  }

  function recalc() {
    var list = selectedServices();
    var sum = totalOf(list);

    sumNodes.forEach(function (node) { node.textContent = formatSum(sum); });

    sumHint.textContent = list.length
      ? 'Отмечено услуг: ' + list.length
      : 'Выберите хотя бы одну услугу';

    if (list.length) {
      clearError(servicesError, null);
    }

    hideResult();
  }

  /* ------------------------------------------------------------------------
     4. Проверка полей — та же логика, что на сервере.
        Контакт один: если есть «@» — почта, иначе телефон.
     ------------------------------------------------------------------------ */
  function setError(node, input, message) {
    node.textContent = message;
    node.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
    }
  }

  function clearError(node, input) {
    node.textContent = '';
    node.hidden = true;
    if (input) {
      input.removeAttribute('aria-invalid');
    }
  }

  function validateSubject(value) {
    var subject = value.trim();
    if (!subject) {
      return { ok: false, message: 'Укажите тему заявки — одну короткую фразу.' };
    }
    if (subject.length > SUBJECT_LIMIT) {
      return { ok: false, message: 'Тема не должна быть длиннее ' + SUBJECT_LIMIT + ' символов.' };
    }
    return { ok: true };
  }

  function validateBody(value) {
    var body = value.trim();
    if (!body) {
      return { ok: false, message: 'Опишите, что нужно сделать.' };
    }
    if (body.length > BODY_LIMIT) {
      return { ok: false, message: 'Текст не должен быть длиннее ' + BODY_LIMIT + ' символов.' };
    }
    return { ok: true };
  }

  function validateName(value) {
    var name = value.trim();
    if (!name) {
      return { ok: false, message: 'Укажите имя — как к вам обращаться.' };
    }
    if (name.length < 2) {
      return { ok: false, message: 'Имя слишком короткое: нужно хотя бы две буквы.' };
    }
    if (!/[A-Za-zА-Яа-яЁё]/.test(name)) {
      return { ok: false, message: 'Имя должно содержать буквы.' };
    }
    return { ok: true };
  }

  function validateContact(value) {
    var contact = value.trim();

    if (!contact) {
      return { ok: false, message: 'Укажите телефон или почту — один способ связи.' };
    }

    if (contact.indexOf('@') !== -1) {
      var emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact);
      return emailOk
        ? { ok: true }
        : { ok: false, message: 'Проверьте адрес почты — например, name@mail.ru.' };
    }

    if (!/^[+\d\s()\-]+$/.test(contact)) {
      return { ok: false, message: 'Похоже на опечатку: нужен телефон или адрес почты.' };
    }

    var digits = contact.replace(/\D/g, '');
    if (digits.length < 10) {
      return { ok: false, message: 'Проверьте номер телефона: нужно не меньше 10 цифр.' };
    }
    if (digits.length > 15) {
      return { ok: false, message: 'В номере телефона слишком много цифр.' };
    }
    return { ok: true };
  }

  function validateConsent() {
    return consentInput.checked
      ? { ok: true }
      : { ok: false, message: 'Отметьте согласие на обработку данных — без него заявку отправить нельзя.' };
  }

  /* ------------------------------------------------------------------------
     5. ОТПРАВКА ЗАЯВКИ НА СЕРВЕР.
     Сервер сам проверяет поля, пишет заявку в SQLite и запускает
     классификацию. Здесь только запрос и показ ответа.
     ------------------------------------------------------------------------ */
  function sendRequest(payload) {
    return fetch('/api/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return { status: response.status, data: data };
      });
    });
  }

  function setSending(state) {
    submitBtn.disabled = state;
    submitBtn.textContent = state ? 'Отправляем…' : 'Отправить заявку';
    form.setAttribute('aria-busy', state ? 'true' : 'false');
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();

    var list = selectedServices();
    var firstInvalid = null;

    var checks = [
      ['subject', validateSubject(fields.subject.input.value)],
      ['body', validateBody(fields.body.input.value)],
      ['name', validateName(fields.name.input.value)],
      ['contact', validateContact(fields.contact.input.value)]
    ];

    checks.forEach(function (pair) {
      var key = pair[0];
      var check = pair[1];
      var field = fields[key];

      if (check.ok) {
        clearError(field.error, field.input);
      } else {
        setError(field.error, field.input, check.message);
        firstInvalid = firstInvalid || field.input;
      }
    });

    if (!list.length) {
      setError(servicesError, null, 'Выберите хотя бы одну услугу — без этого заявку не собрать.');
      firstInvalid = firstInvalid || options[0];
    }

    var consentCheck = validateConsent();
    if (!consentCheck.ok) {
      setError(consentError, consentInput, consentCheck.message);
      firstInvalid = firstInvalid || consentInput;
    } else {
      clearError(consentError, consentInput);
    }

    if (firstInvalid) {
      hideResult();
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ block: 'center' });
      return;
    }

    var payload = {
      subject: fields.subject.input.value.trim(),
      body: fields.body.input.value.trim(),
      name: fields.name.input.value.trim(),
      contact: fields.contact.input.value.trim(),
      consent: true,
      services: list.map(function (item) { return item.label; }),
      total: totalOf(list)
    };

    setSending(true);
    hideResult();

    sendRequest(payload)
      .then(function (response) {
        if (response.status === 201) {
          showSaved(response.data);
          clearForm();
          return;
        }

        if (response.status === 422 && response.data.errors) {
          showFieldErrors(response.data.errors);
          return;
        }

        showFailure(
          response.data.message
            || 'Сервис не принял заявку. Проверьте поля и попробуйте ещё раз.'
        );
      })
      .catch(function () {
        showFailure(
          'Не удалось связаться с сервисом. Похоже, сервер не запущен: '
          + 'на опубликованной странице сохранение недоступно. '
          + 'Введённые данные сохранены.'
        );
      })
      .then(function () {
        setSending(false);
      });
  });

  /* Ошибки с сервера раскладываются по тем же местам, что и локальные */
  function showFieldErrors(errors) {
    var firstInvalid = null;

    Object.keys(errors).forEach(function (key) {
      if (fields[key]) {
        setError(fields[key].error, fields[key].input, errors[key]);
        firstInvalid = firstInvalid || fields[key].input;
      } else if (key === 'consent') {
        setError(consentError, consentInput, errors[key]);
        firstInvalid = firstInvalid || consentInput;
      }
    });

    if (firstInvalid) {
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ block: 'center' });
    }
  }

  /* После сохранения: услуги остаются, текстовые поля очищаются */
  function clearForm() {
    ['subject', 'body', 'name', 'contact'].forEach(function (key) {
      fields[key].input.value = '';
      clearError(fields[key].error, fields[key].input);
    });
    consentInput.checked = false;
    clearError(consentError, consentInput);

    document.querySelectorAll('[data-counter-for]').forEach(function (counter) {
      var target = document.getElementById(counter.dataset.counterFor);
      if (target) {
        counter.textContent = '0 / ' + (Number(target.getAttribute('maxlength')) || 0);
      }
    });
  }

  /* Ошибки снимаются, как только человек начинает править поле */
  Object.keys(fields).forEach(function (key) {
    fields[key].input.addEventListener('input', function () {
      if (!fields[key].error.hidden) {
        clearError(fields[key].error, fields[key].input);
      }
      hideResult();
    });
  });

  consentInput.addEventListener('change', function () {
    if (!consentError.hidden) {
      clearError(consentError, consentInput);
    }
    hideResult();
  });

  /* ------------------------------------------------------------------------
     6. Панель результата: номер заявки, состав и состояние классификации.
        Значения собираются через textContent — без вставки HTML из полей.
     ------------------------------------------------------------------------ */
  function showSaved(data) {
    var request = data.request || {};
    var classification = data.classification || {};

    result.className = 'form-result';
    result.innerHTML = '';

    result.appendChild(textLine('p', 'result-title', 'Заявка №' + request.id + ' сохранена'));

    result.appendChild(textLine(
      'p',
      'result-contact',
      'Тема: ' + (request.subject || '')
    ));

    result.appendChild(classificationBlock(classification));

    result.hidden = false;
    result.focus();
  }

  function classificationBlock(classification) {
    var box = document.createElement('div');
    box.className = 'result-status';

    var status = classification.status;

    if (status === 'classified') {
      box.classList.add('is-ok');

      var row = document.createElement('p');
      row.className = 'result-status-line';
      row.appendChild(textLine('span', 'result-status-label', 'Категория'));
      row.appendChild(textLine('span', 'result-status-value', classification.category || ''));
      box.appendChild(row);

      if (classification.summary) {
        box.appendChild(textLine('p', 'result-note', classification.summary));
      }

      if (classification.needs_review) {
        box.appendChild(textLine('p', 'result-note', 'Нужна ручная проверка мастерской.'));
      }

      return box;
    }

    box.classList.add('is-warn');
    box.appendChild(textLine(
      'p',
      'result-note',
      classification.message || 'Заявка сохранена, классификация пока недоступна'
    ));

    if (typeof classification.attempts_left === 'number') {
      box.appendChild(textLine(
        'p',
        'result-note',
        'Попыток обращения к модели сегодня осталось: ' + classification.attempts_left
      ));
    }

    return box;
  }

  function showFailure(message) {
    result.className = 'form-result is-error';
    result.innerHTML = '';
    result.appendChild(textLine('p', 'result-title', 'Заявка не отправлена'));
    result.appendChild(textLine('p', 'result-contact', message));
    result.hidden = false;
    result.focus();
  }

  function textLine(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    node.textContent = text;
    return node;
  }

  function hideResult() {
    if (!result.hidden) {
      result.hidden = true;
      result.innerHTML = '';
      result.className = 'form-result';
    }
  }

  /* ------------------------------------------------------------------------
     7. Переходы к расчёту: плавный скролл делает CSS,
        после него ставим фокус на первый чекбокс.
     ------------------------------------------------------------------------ */
  document.querySelectorAll('[data-scroll-to-calc]').forEach(function (link) {
    link.addEventListener('click', function () {
      window.setTimeout(function () {
        options[0].focus({ preventScroll: true });
      }, 450);
    });
  });

  /* ------------------------------------------------------------------------
     8. Липкая панель на телефоне: показываем, когда герой пройден,
        и скрываем, когда на экране настоящая кнопка отправки.
     ------------------------------------------------------------------------ */
  var submitVisible = false;

  function updateStickyBar() {
    var pastHero = window.scrollY > hero.offsetHeight * 0.7;
    var show = pastHero && !submitVisible;

    stickyBar.classList.toggle('is-visible', show);

    if (show) {
      stickyBar.removeAttribute('inert');
    } else {
      stickyBar.setAttribute('inert', '');
    }
  }

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      submitVisible = entries[0].isIntersecting;
      updateStickyBar();
    }, { threshold: 0.6 }).observe(submitBtn);
  }

  window.addEventListener('scroll', updateStickyBar, { passive: true });
  window.addEventListener('resize', updateStickyBar);

  stickyGo.addEventListener('click', function () {
    document.getElementById('booking').scrollIntoView();
    window.setTimeout(function () {
      fields.subject.input.focus({ preventScroll: true });
    }, 450);
  });

  /* ------------------------------------------------------------------------
     9. Стартовое состояние: ничего не выбрано, сумма 0 ₽.
     ------------------------------------------------------------------------ */
  options.forEach(function (option) {
    option.addEventListener('change', recalc);
  });

  recalc();
  updateStickyBar();
})();
