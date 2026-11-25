/* ==========================================================================
   «Велобайк» — логика страницы.
   Блоки: настройки → элементы → расчёт → проверка полей → ОТПРАВКА ЗАЯВКИ
   (Web3Forms) → переходы к расчёту → липкая панель.
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     1. НАСТРОЙКИ ОТПРАВКИ (Web3Forms).
        Ключ привязан к ящику мастерской — vladimir19527352@gmail.com.
        Меняем здесь: ключ, тему письма, подпись отправителя.
     ------------------------------------------------------------------------ */
  var WEB3FORMS = {
    endpoint: 'https://api.web3forms.com/submit',
    accessKey: 'b77bdfcf-5a04-4eef-a9f2-c6d66231a76b',
    subject: 'Заявка на обслуживание велосипеда',
    fromName: 'Велобайк',
    ownerEmail: 'vladimir19527352@gmail.com'
  };

  /* ------------------------------------------------------------------------
     2. Элементы страницы.
        Цены продублированы в data-price у чекбоксов — меняем там же.
     ------------------------------------------------------------------------ */
  var options = Array.prototype.slice.call(document.querySelectorAll('.option-input'));
  var sumNodes = Array.prototype.slice.call(document.querySelectorAll('[data-sum]'));
  var sumHint = document.querySelector('[data-sum-hint]');
  var servicesError = document.getElementById('services-error');

  var form = document.getElementById('booking-form');
  var nameInput = document.getElementById('name');
  var nameError = document.getElementById('name-error');
  var contactInput = document.getElementById('contact');
  var contactError = document.getElementById('contact-error');
  var consentInput = document.getElementById('consent');
  var consentError = document.getElementById('consent-error');
  var botcheck = form.querySelector('input[name="botcheck"]');

  var result = document.getElementById('form-result');
  var submitBtn = document.getElementById('submit-btn');

  var stickyBar = document.getElementById('sticky-bar');
  var stickyGo = document.getElementById('sticky-go');
  var hero = document.querySelector('.hero');

  var rub = new Intl.NumberFormat('ru-RU');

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
     4. Проверка полей.
        Контакт один: если есть «@» — проверяем почту, иначе телефон.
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

  /* ========================================================================
     5. ОТПРАВКА ЗАЯВКИ — Web3Forms.
     Отдельный блок: здесь только то, что касается отправки.
     ─ Собираем письмо: услуги, итог, имя, контакт.
     ─ Отправляем POST на api.web3forms.com с нашим access_key.
     ─ Успех → панель «Заявка отправлена», поля очищаются.
     ─ Ошибка → панель с просьбой повторить, введённое остаётся.
     Чтобы сменить получателя, достаточно нового ключа в блоке 1.
     ======================================================================== */

  /* Письмо для владельца: всё, что он просил видеть сразу */
  function buildPayload(list, name, contact) {
    var sum = totalOf(list);
    var serviceNames = list.map(function (item) { return item.label; });
    var isEmail = contact.indexOf('@') !== -1;

    var payload = {
      access_key: WEB3FORMS.accessKey,
      subject: WEB3FORMS.subject,
      from_name: WEB3FORMS.fromName,
      name: name,
      contact: contact,
      services: serviceNames.join(', '),
      total: formatSum(sum),
      message: [
        'Услуги: ' + serviceNames.join(', '),
        'Итого: ' + formatSum(sum),
        'Имя: ' + name,
        'Контакт: ' + contact
      ].join('\n'),
      consent: 'Да, согласие на обработку персональных данных получено'
    };

    /* Если контакт — почта, отвечать можно прямо из письма */
    if (isEmail) {
      payload.replyto = contact;
    }

    /* Скрытая ловушка: у человека она пустая, у бота — заполнена */
    payload.botcheck = botcheck && botcheck.checked ? 'on' : '';

    return payload;
  }

  /* Сам запрос. Возвращает промис с результатом Web3Forms */
  function sendToWeb3Forms(payload) {
    return fetch(WEB3FORMS.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload)
    }).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok || !data.success) {
          throw new Error((data && data.message) || 'Сервис отправки вернул ошибку');
        }
        return data;
      });
    });
  }

  /* Блокировка кнопки на время запроса — чтобы не отправить дважды */
  function setSending(state) {
    submitBtn.disabled = state;
    submitBtn.textContent = state ? 'Отправляем…' : 'Отправить заявку';
    form.setAttribute('aria-busy', state ? 'true' : 'false');
  }

  /* ------------------------------------------------------------------------
     6. Отправка формы: проверка → запрос → панель результата.
        Первое неверное поле получает фокус.
     ------------------------------------------------------------------------ */
  form.addEventListener('submit', function (event) {
    event.preventDefault();

    var list = selectedServices();
    var firstInvalid = null;

    if (!list.length) {
      setError(servicesError, null, 'Выберите хотя бы одну услугу — без этого заявку не собрать.');
      firstInvalid = options[0];
    }

    var nameCheck = validateName(nameInput.value);
    if (!nameCheck.ok) {
      setError(nameError, nameInput, nameCheck.message);
      firstInvalid = firstInvalid || nameInput;
    }

    var contactCheck = validateContact(contactInput.value);
    if (!contactCheck.ok) {
      setError(contactError, contactInput, contactCheck.message);
      firstInvalid = firstInvalid || contactInput;
    }

    var consentCheck = validateConsent();
    if (!consentCheck.ok) {
      setError(consentError, consentInput, consentCheck.message);
      firstInvalid = firstInvalid || consentInput;
    }

    if (firstInvalid) {
      hideResult();
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ block: 'center' });
      return;
    }

    var name = nameInput.value.trim();
    var contact = contactInput.value.trim();

    setSending(true);
    hideResult();

    sendToWeb3Forms(buildPayload(list, name, contact))
      .then(function () {
        showSent(list, name, contact);
        clearForm();
      })
      .catch(function () {
        showSendError();
      })
      .then(function () {
        setSending(false);
      });
  });

  /* После успешной отправки: услуги остаются отмеченными (видно итог),
     а имя, контакт и согласие очищаются — случайно не отправить повторно */
  function clearForm() {
    nameInput.value = '';
    contactInput.value = '';
    consentInput.checked = false;
    clearError(nameError, nameInput);
    clearError(contactError, contactInput);
    clearError(consentError, consentInput);
  }

  /* Ошибки снимаются, как только человек начинает править поле */
  nameInput.addEventListener('input', function () {
    if (!nameError.hidden) {
      clearError(nameError, nameInput);
    }
    hideResult();
  });

  contactInput.addEventListener('input', function () {
    if (!contactError.hidden) {
      clearError(contactError, contactInput);
    }
    hideResult();
  });

  consentInput.addEventListener('change', function () {
    if (!consentError.hidden) {
      clearError(consentError, consentInput);
    }
    hideResult();
  });

  /* ------------------------------------------------------------------------
     7. Панель результата: подтверждение отправки или ошибка.
        Значения собираются через textContent — без вставки HTML из полей.
     ------------------------------------------------------------------------ */
  function showSent(list, name, contact) {
    var sum = totalOf(list);

    result.className = 'form-result';
    result.innerHTML = '';

    result.appendChild(textLine('p', 'result-title', 'Заявка отправлена'));

    var items = document.createElement('ul');
    items.className = 'result-list';
    list.forEach(function (item) {
      var row = document.createElement('li');
      row.appendChild(textLine('span', '', item.label));
      row.appendChild(textLine('span', '', formatSum(item.price)));
      items.appendChild(row);
    });
    result.appendChild(items);

    var totalRow = document.createElement('p');
    totalRow.className = 'result-total';
    totalRow.appendChild(textLine('span', '', 'Итого'));
    totalRow.appendChild(textLine('span', '', formatSum(sum)));
    result.appendChild(totalRow);

    var contactRow = document.createElement('p');
    contactRow.className = 'result-contact';
    contactRow.appendChild(document.createTextNode('Имя: ' + name));
    contactRow.appendChild(document.createElement('br'));
    contactRow.appendChild(document.createTextNode('Контакт: ' + contact));
    result.appendChild(contactRow);

    result.appendChild(textLine(
      'p',
      'result-note',
      'Письмо ушло на ' + WEB3FORMS.ownerEmail + '. Свяжемся с вами и договоримся о времени.'
    ));

    result.hidden = false;
    result.focus();
  }

  function showSendError() {
    result.className = 'form-result is-error';
    result.innerHTML = '';
    result.appendChild(textLine('p', 'result-title', 'Не удалось отправить заявку'));
    result.appendChild(textLine(
      'p',
      'result-contact',
      'Проверьте интернет-соединение и нажмите «Отправить заявку» ещё раз. '
      + 'Введённые данные сохранены.'
    ));
    result.hidden = false;
    result.focus();
  }

  /* Короткий помощник: элемент с классом и текстом */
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
     8. Переходы к расчёту: плавный скролл делает CSS,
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
     9. Липкая панель на телефоне: показываем, когда герой пройден,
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
      nameInput.focus({ preventScroll: true });
    }, 450);
  });

  /* ------------------------------------------------------------------------
     10. Стартовое состояние: ничего не выбрано, сумма 0 ₽.
     ------------------------------------------------------------------------ */
  options.forEach(function (option) {
    option.addEventListener('change', recalc);
  });

  recalc();
  updateStickyBar();
})();
