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

  const totals = document.getElementById('checkout-totals');
  const cstatus = document.getElementById('checkout-status');
  const clink = document.getElementById('checkout-link');
  const payStart = document.getElementById('payment-start');
  const paySection = document.getElementById('payment-section');
  const payButton = document.getElementById('pay-button');
  let checkout = null;
  let checkoutTimer = null;
  let selectSeq = 0;
  let cmessage = null;
  let idempotencyKey = null;
  let stripe = null;
  let elements = null;
  let paidIntent = null;
  let paying = false;
  let starting = false;
  let paymentMounted = false;
  let paymentComplete = false;
  let stripeLoading = null;
  const stepItems = Array.from(document.querySelectorAll('#checkout-steps li'));
  const stepHint = document.getElementById('checkout-step-hint');

  // Keeps both buttons, the step list and the hint in sync with checkout state.
  function updateUi() {
    const step = !checkout ? 0 : (paymentMounted || paidIntent ? 2 : 1);
    payStart.disabled = !checkout || starting || paymentMounted || !!paidIntent;
    payButton.hidden = !(paying || paidIntent || (paymentMounted && paymentComplete));
    payButton.disabled = paying;
    stepItems.forEach((item, index) => {
      item.classList.toggle('active', index === step);
      item.classList.toggle('done', index < step);
      if (index === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    });
    if (!window.i18n || !stepHint) return;
    const key = !checkout ? 'checkout_hint_select_shipping'
      : (!paymentMounted && !paidIntent ? 'checkout_hint_continue'
        : (paidIntent || paymentComplete ? 'checkout_hint_ready' : 'checkout_hint_complete_form'));
    stepHint.textContent = window.i18n.t(key);
  }

  function showCheckoutMessage(key, params, error, link, text) {
    cmessage = key || text ? { key, params, error, link, text } : null;
    renderCheckoutMessage();
  }

  function renderCheckoutMessage() {
    if (!window.i18n) return;
    cstatus.textContent = cmessage ? (cmessage.text || window.i18n.t(cmessage.key, cmessage.params && cmessage.params.expiresAt
      ? { time: new Date(cmessage.params.expiresAt).toLocaleString(window.i18n.getLocale()) } : cmessage.params)) : '';
    cstatus.classList.toggle('error', !!(cmessage && cmessage.error));
    const link = cmessage && cmessage.link;
    clink.hidden = !link;
    if (link === 'signin') {
      clink.href = '/index.html';
      clink.textContent = window.i18n.t('sign_in_btn');
    } else if (link === 'cart') {
      clink.href = '/cart.html';
      clink.textContent = window.i18n.t('shop_cart_title');
    }
  }

  function resetCheckout() {
    selectSeq++;
    clearTimeout(checkoutTimer);
    checkout = null;
    idempotencyKey = null;
    stripe = null;
    elements = null;
    paidIntent = null;
    paying = false;
    starting = false;
    paymentMounted = false;
    paymentComplete = false;
    totals.hidden = true;
    totals.replaceChildren();
    document.getElementById('payment-element').replaceChildren();
    showCheckoutMessage(null);
    updateUi();
  }

  function renderTotals() {
    if (!checkout || !window.i18n) return;
    const rows = [
      ['cart_subtotal', checkout.subtotal_minor],
      ['checkout_shipping', checkout.shipping_minor],
      ['checkout_tax', checkout.tax_minor],
      ['checkout_total', checkout.total_minor]
    ].map(([key, amount]) => {
      const row = document.createElement('div');
      const label = document.createElement('span');
      const value = document.createElement('strong');
      label.textContent = window.i18n.t(key);
      value.textContent = storefront.formatMoney(amount, checkout.currency);
      if (key === 'checkout_total') row.className = 'total';
      row.append(label, value);
      return row;
    });
    totals.replaceChildren(...rows);
    totals.hidden = false;
  }

  function validCheckout(data) {
    return data && typeof data.checkout_quote_id === 'string' && data.checkout_quote_id &&
      typeof data.expires_at === 'string' && Number.isFinite(Date.parse(data.expires_at)) &&
      data.currency === quote.currency &&
      ['subtotal_minor', 'shipping_minor', 'tax_minor', 'total_minor'].every(key => Number.isSafeInteger(data[key]) && data[key] >= 0) &&
      data.total_minor === data.subtotal_minor + data.shipping_minor + data.tax_minor;
  }

  function scheduleCheckoutExpiry() {
    clearTimeout(checkoutTimer);
    if (!checkout || paidIntent) return;
    const remaining = Date.parse(checkout.expires_at) - Date.now();
    if (remaining <= 0) {
      clearQuote();
      showCheckoutMessage('checkout_quote_expired', null, true);
      return;
    }
    checkoutTimer = setTimeout(scheduleCheckoutExpiry, Math.min(remaining, 2147483647));
  }

  async function post(path, body, headers) {
    const response = await fetch(storefront.apiUrl + path, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('auth_token') }, headers),
      body: JSON.stringify(body)
    });
    let data = null;
    try { data = await response.json(); } catch (error) { data = null; }
    return { response, data: data || {} };
  }

  // Maps an API failure to a message; stale quotes are discarded so the shopper must re-quote.
  function handleApiError(response, data, fallbackKey) {
    const code = String(data.code || data.error || '');
    if (response.status === 401) {
      showCheckoutMessage('shipping_signin', null, true, 'signin');
    } else if (/stock|unavailable_item|sold_out/i.test(code)) {
      showCheckoutMessage('checkout_out_of_stock', null, true, 'cart');
    } else if (/expired|changed|stale|mismatch/i.test(code) || response.status === 410) {
      clearQuote();
      showCheckoutMessage(/expired/i.test(code) || response.status === 410 ? 'checkout_quote_expired' : 'checkout_quote_changed', null, true);
    } else {
      showCheckoutMessage(fallbackKey, null, true);
    }
  }

  async function selectOption(option) {
    resetCheckout();
    if (!localStorage.getItem('auth_token')) {
      showCheckoutMessage('shipping_signin', null, true, 'signin');
      return;
    }
    const currentSeq = selectSeq;
    const currentVersion = version;
    showCheckoutMessage('checkout_loading_total', null, false);
    try {
      const { response, data } = await post('/store/shipping-quotes/' + encodeURIComponent(quote.shipping_quote_id) + '/select', { shipping_option_id: option.id });
      if (currentSeq !== selectSeq || currentVersion !== version) return;
      if (!response.ok) {
        handleApiError(response, data, 'checkout_select_error');
        return;
      }
      if (!validCheckout(data)) throw new Error('Invalid checkout quote response');
      checkout = data;
      renderTotals();
      updateUi();
      showCheckoutMessage('checkout_expires_at', { expiresAt: checkout.expires_at }, false);
      scheduleCheckoutExpiry();
    } catch (error) {
      if (currentSeq === selectSeq) showCheckoutMessage('checkout_select_error', null, true);
    }
  }

  function loadStripe() {
    if (window.Stripe) return Promise.resolve();
    if (!stripeLoading) {
      stripeLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://js.stripe.com/v3/';
        script.onload = resolve;
        script.onerror = () => { stripeLoading = null; script.remove(); reject(new Error('Stripe.js failed to load')); };
        document.head.appendChild(script);
      });
    }
    return stripeLoading;
  }

  async function startPayment() {
    if (!checkout) return;
    if (!storefront.stripeKey) {
      showCheckoutMessage('checkout_payments_unconfigured', null, true);
      return;
    }
    const currentSeq = selectSeq;
    const quoteId = checkout.checkout_quote_id;
    starting = true;
    updateUi();
    showCheckoutMessage('checkout_loading_payment', null, false);
    try {
      idempotencyKey = idempotencyKey || crypto.randomUUID();
      const [{ response, data }] = await Promise.all([
        post('/store/payment-intent', { checkout_quote_id: quoteId }, { 'Idempotency-Key': idempotencyKey }),
        loadStripe()
      ]);
      if (currentSeq !== selectSeq) return;
      if (!response.ok) {
        starting = false;
        updateUi();
        handleApiError(response, data, 'checkout_payment_error');
        return;
      }
      if (typeof data.clientSecret !== 'string' || !data.clientSecret || typeof data.intentId !== 'string' || !data.intentId) {
        throw new Error('Invalid payment intent response');
      }
      if (data.amount_minor !== checkout.total_minor || data.currency !== checkout.currency) {
        clearQuote();
        showCheckoutMessage('checkout_quote_changed', null, true);
        return;
      }
      stripe = window.Stripe(storefront.stripeKey);
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      elements = stripe.elements({ clientSecret: data.clientSecret, appearance: { theme: dark ? 'night' : 'stripe' } });
      const paymentElement = elements.create('payment');
      if (paymentElement.on) paymentElement.on('change', event => { paymentComplete = !!event.complete; updateUi(); });
      paymentElement.mount('#payment-element');
      checkout.payment_intent_id = data.intentId;
      starting = false;
      paymentMounted = true;
      updateUi();
      showCheckoutMessage('checkout_enter_payment', null, false);
    } catch (error) {
      if (currentSeq === selectSeq) {
        starting = false;
        updateUi();
        showCheckoutMessage('checkout_payment_error', null, true);
      }
    }
  }

  async function pay() {
    if (paying || !checkout || !stripe) return;
    paying = true;
    updateUi();
    clearTimeout(checkoutTimer);
    const currentSeq = selectSeq;
    try {
      if (!paidIntent) {
        showCheckoutMessage('checkout_processing', null, false);
        const result = await stripe.confirmPayment({ elements, redirect: 'if_required', confirmParams: { return_url: location.href } });
        if (currentSeq !== selectSeq) return;
        if (result.error) {
          showCheckoutMessage('checkout_payment_failed', null, true, null, result.error.message);
          scheduleCheckoutExpiry();
          return;
        }
        const intent = result.paymentIntent;
        if (!intent || !['succeeded', 'processing', 'requires_capture'].includes(intent.status)) {
          showCheckoutMessage('checkout_payment_failed', null, true);
          scheduleCheckoutExpiry();
          return;
        }
        paidIntent = intent.id;
      }
      showCheckoutMessage('checkout_confirming_order', null, false);
      const customer = { name: form.elements.name.value.trim() };
      const email = localStorage.getItem('user_email');
      if (email) customer.email = email;
      const { response, data } = await post('/store/orders', {
        checkout_quote_id: checkout.checkout_quote_id,
        payment_intent_id: paidIntent,
        customer
      });
      if (response.ok && typeof data.order_id === 'string' && data.order_id) {
        localStorage.setItem('shopping_cart', '[]');
        try { storefront.updateCartCount(); } catch (error) { /* header may be absent */ }
        location.href = '/purchase-success.html?order_id=' + encodeURIComponent(data.order_id);
        return;
      }
      showCheckoutMessage(response.status === 401 ? 'checkout_order_signin' : 'checkout_order_failed', null, true, response.status === 401 ? 'signin' : null);
    } catch (error) {
      showCheckoutMessage(paidIntent ? 'checkout_order_failed' : 'checkout_payment_error', null, true);
    } finally {
      paying = false;
      updateUi();
    }
  }

  payStart.addEventListener('click', startPayment);
  payButton.addEventListener('click', pay);
  updateUi();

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
    resetCheckout();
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
      radio.addEventListener('change', () => { selected = option.id; selectOption(option); });
      text.textContent = option.label + ' — ' + storefront.formatMoney(option.shipping_minor, quote.currency);
      wrapper.append(radio, text);
      list.append(wrapper);
    });
    options.hidden = false;
  }

  function scheduleExpiry() {
    if (paidIntent) return;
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
    if (paidIntent) return;
    if (quote || submit.disabled) {
      clearQuote();
      showMessage('shipping_changed', null, false);
    }
  });

  window.addEventListener('storage', event => {
    if (paidIntent) return;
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
    renderCheckoutMessage();
    updateUi();
    renderTotals();
    renderQuote();
  };
})();
