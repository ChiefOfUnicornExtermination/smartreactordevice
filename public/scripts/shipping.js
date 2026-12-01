(function () {
  const form = document.getElementById('shipping-form');
  const status = document.getElementById('shipping-status');
  const signIn = document.getElementById('shipping-signin');
  const submit = form.querySelector('button[type="submit"]');
  const subtotal = document.getElementById('shipping-subtotal');
  const options = document.getElementById('shipping-options');
  const list = document.getElementById('shipping-options-list');
  const fieldKeys = {
    name: 'checkout_full_name',
    address_line1: 'checkout_address',
    address_line2: 'shipping_address_line2',
    city: 'checkout_city',
    region: 'shipping_region',
    postal_code: 'checkout_postal',
    country: 'store_country'
  };
  let version = 0;
  let quote = null;
  let selected = null;
  let expiryTimer = null;
  let message = null;

  form.elements.country.value = /^[A-Z]{2}$/.test(localStorage.getItem('shipping_country') || '')
    ? localStorage.getItem('shipping_country') : 'US';

  function showMessage(key, params, error) {
    message = key ? { key, params, error } : null;
    renderMessage();
  }

  function renderMessage() {
    if (!window.i18n) return;
    let params = message && message.params;
    if (params && params.fields) {
      params = { fields: params.fields.map(field => window.i18n.t(fieldKeys[field])).join(', ') };
    }
    if (params && params.expiresAt) {
      params = { time: new Date(params.expiresAt).toLocaleString(window.i18n.getLocale()) };
    }
    status.textContent = message ? window.i18n.t(message.key, params) : '';
    status.classList.toggle('error', !!(message && message.error));
    signIn.hidden = !message || message.key !== 'shipping_signin';
  }

  function clearQuote() {
    version++;
    clearTimeout(expiryTimer);
    quote = null;
    selected = null;
    subtotal.hidden = true;
    options.hidden = true;
    list.replaceChildren();
    submit.disabled = false;
  }

  function renderQuote() {
    if (!quote || !window.i18n) return;
    const label = document.createElement('span');
    const amount = document.createElement('strong');
    label.textContent = window.i18n.t('cart_subtotal');
    amount.textContent = storefront.formatMoney(quote.subtotal_minor, quote.currency);
    subtotal.replaceChildren(label, amount);
    subtotal.hidden = false;
    list.replaceChildren();
    quote.shipping_options.forEach(option => {
      const wrapper = document.createElement('label');
      const radio = document.createElement('input');
      const text = document.createElement('span');
      radio.type = 'radio';
      radio.name = 'shipping_option';
      radio.value = option.id;
      radio.checked = selected === option.id;
      radio.addEventListener('change', () => { selected = option.id; });
      text.textContent = option.label + ' — ' + storefront.formatMoney(option.shipping_minor, quote.currency);
      wrapper.append(radio, text);
      list.append(wrapper);
    });
    options.hidden = false;
  }

  function scheduleExpiry() {
    const remaining = Date.parse(quote.expires_at) - Date.now();
    if (remaining <= 0) {
      clearQuote();
      showMessage('shipping_expired', null, true);
      return;
    }
    expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647));
  }

  function validQuote(data) {
    if (!data || typeof data.shipping_quote_id !== 'string' || !data.shipping_quote_id ||
        typeof data.expires_at !== 'string' || !Number.isFinite(Date.parse(data.expires_at)) ||
        typeof data.currency !== 'string' || !/^[A-Z]{3}$/.test(data.currency) ||
        !Number.isSafeInteger(data.subtotal_minor) || data.subtotal_minor < 0 ||
        !Array.isArray(data.shipping_options)) return false;
    const ids = new Set();
    return data.shipping_options.every(option => {
      if (!option || typeof option.id !== 'string' || !option.id || ids.has(option.id) ||
          typeof option.label !== 'string' || !option.label.trim() ||
          !Number.isSafeInteger(option.shipping_minor) || option.shipping_minor < 0) return false;
      ids.add(option.id);
      return true;
    });
  }

  form.addEventListener('input', () => {
    if (quote || submit.disabled) {
      clearQuote();
      showMessage('shipping_changed', null, false);
    }
  });

  window.addEventListener('storage', event => {
    if (event.key === 'shopping_cart' || event.key === 'auth_token' || event.key === null) {
      clearQuote();
      showMessage('shipping_changed', null, false);
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearQuote();
    const token = localStorage.getItem('auth_token');
    if (!token) {
      showMessage('shipping_signin', null, true);
      return;
    }
    let items;
    try {
      items = storefront.cart().map(item => ({ product_id: item.product_id, quantity: item.quantity }));
    } catch (error) {
      showMessage('shipping_error', null, true);
      return;
    }
    if (!items.length) {
      showMessage('shipping_empty_cart', null, true);
      return;
    }
    const address = {};
    Object.keys(fieldKeys).forEach(key => { address[key] = form.elements[key].value.trim(); });
    address.country = address.country.toUpperCase();
    address.address_line2 = address.address_line2 || null;
    address.region = address.region || null;
    address.postal_code = address.postal_code || null;
    const snapshot = JSON.stringify(items);
    const currentVersion = version;
    submit.disabled = true;
    showMessage('shipping_loading', null, false);
    try {
      const response = await fetch(storefront.apiUrl + '/store/shipping-quotes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ items, shipping_address: address })
      });
      const data = await response.json();
      if (currentVersion !== version) return;
      if (localStorage.getItem('auth_token') !== token || JSON.stringify(storefront.cart().map(item => ({ product_id: item.product_id, quantity: item.quantity }))) !== snapshot) {
        clearQuote();
        showMessage('shipping_changed', null, false);
        return;
      }
      if (!response.ok) {
        if (response.status === 401) {
          showMessage('shipping_signin', null, true);
        } else if (data.code === 'invalid_address') {
          const fields = Array.isArray(data.fields) ? data.fields.filter(field => Object.hasOwn(fieldKeys, field)) : [];
          showMessage(fields.length ? 'shipping_invalid_fields' : 'shipping_invalid_address', fields.length ? { fields } : null, true);
        } else if (data.code === 'shipping_unavailable') {
          showMessage('shipping_no_options', null, true);
        } else {
          showMessage('shipping_error', null, true);
        }
        return;
      }
      if (!validQuote(data)) throw new Error('Invalid shipping quote response');
      if (!data.shipping_options.length) {
        showMessage('shipping_no_options', null, true);
        return;
      }
      quote = data;
      if (Date.parse(quote.expires_at) <= Date.now()) {
        clearQuote();
        showMessage('shipping_expired', null, true);
        return;
      }
      renderQuote();
      showMessage('shipping_expires_at', { expiresAt: quote.expires_at }, false);
      scheduleExpiry();
    } catch (error) {
      if (currentVersion === version) {
        clearQuote();
        showMessage('shipping_error', null, true);
      }
    } finally {
      if (currentVersion === version) submit.disabled = false;
    }
  });

  window.__i18nOnLanguageChange = () => {
    renderMessage();
    renderQuote();
  };
})();
