(function () {
  const apiUrl = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://localhost:8081'
    : 'https://api.unicornextermination.info';
  const stripeKey = (window.STOREFRONT_CONFIG && window.STOREFRONT_CONFIG.stripePublishableKey) || '';
  const placeholder = '/images/shop.png';

  function escapeHtml(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function country() {
    const saved = localStorage.getItem('shipping_country');
    return saved && /^[A-Z]{2}$/.test(saved) ? saved : 'US';
  }

  function initCountry(onChange) {
    const form = document.getElementById('shipping-country-form');
    const input = document.getElementById('shipping-country');
    input.value = country();
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = input.value.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(value)) {
        input.setCustomValidity(window.i18n.t('store_country_invalid'));
        input.reportValidity();
        return;
      }
      input.setCustomValidity('');
      input.value = value;
      if (value !== country()) {
        localStorage.setItem('shipping_country', value);
        onChange();
      }
    });
    input.addEventListener('input', () => input.setCustomValidity(''));
  }

  async function fetchProducts(id) {
    const params = new URLSearchParams({
      lang: window.i18n.getLocale(),
      country: country()
    });
    const path = id === undefined ? '/store/products' : '/store/products/' + encodeURIComponent(id);
    const response = await fetch(apiUrl + path + '?' + params);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || window.i18n.t(id === undefined ? 'err_load_products' : 'err_load_product'));
    return id === undefined ? data.products : data.product;
  }

  function hasPrice(product) {
    return Number.isSafeInteger(product.amount_minor) && product.amount_minor >= 0 &&
      typeof product.currency === 'string' && /^[A-Z]{3}$/.test(product.currency);
  }

  function formatMoney(amount, currency) {
    const formatter = new Intl.NumberFormat(window.i18n.getLocale(), { style: 'currency', currency });
    const exponent = formatter.resolvedOptions().maximumFractionDigits;
    return formatter.format(amount / Math.pow(10, exponent));
  }

  function price(product) {
    return hasPrice(product) ? formatMoney(product.amount_minor, product.currency) : window.i18n.t('store_price_unavailable');
  }

  function image(product) {
    return (product.images && product.images[0] && product.images[0].image_url) || product.image_url || placeholder;
  }

  function cart() {
    return JSON.parse(localStorage.getItem('shopping_cart') || '[]');
  }

  function addToCart(product, quantity) {
    const items = cart();
    const existing = items.find(item => String(item.product_id) === String(product.id));
    if (existing) existing.quantity += quantity;
    else items.push({ product_id: product.id, quantity });
    localStorage.setItem('shopping_cart', JSON.stringify(items));
    location.href = '/cart.html';
  }

  function updateCartCount() {
    document.getElementById('cart-count').textContent = cart().reduce((total, item) => total + item.quantity, 0);
  }

  window.storefront = { apiUrl, stripeKey, escapeHtml, initCountry, fetchProducts, hasPrice, formatMoney, price, image, cart, addToCart, updateCartCount };
})();
