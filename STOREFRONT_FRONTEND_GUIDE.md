# Storefront frontend integration

This guide separates the **current API** from the **checkout contract** the
frontend now implements. The checkout page runs the full flow (shipping quote,
select option, payment, order) against the endpoints below; they must be
implemented by the API. Stripe payments need `STRIPE_PUBLISHABLE_KEY` (see
"Configuration").

## Configuration

The web server exposes `/config.js`, which defines
`window.STOREFRONT_CONFIG = { stripePublishableKey }` from the
`STRIPE_PUBLISHABLE_KEY` environment variable (a `pk_...` publishable key,
never a secret key). `storefront.js` exposes it as `storefront.stripeKey`.
If unset, checkout shows a "payments are not configured" message at the
payment step. The API base URL is still chosen in `storefront.js` by hostname.

## Product browsing: available now

Request `GET /store/products?lang=fr&country=FR` or
`GET /store/products/1?lang=fr&country=FR`. Both are public. `lang` takes
precedence over the first `Accept-Language` value. Supported languages are
`en`, `ja`, `es`, `fr`, `de`, `zh-TW`, and `ko`; unsupported or missing
languages fall back to English. A missing product translation falls back to
English; the product's `language` reports the translation actually returned,
or null if neither translation exists.

Pass the shopper's **shipping country**, not a country inferred from language.
Use a two-letter ISO country code; if omitted, the API defaults to `US`.
Refetch products when the language or country changes. A country-specific
price is preferred, then the country's configured currency price, then USD.
There is no currency conversion; show the returned currency even if it is
different from the country's usual currency.

The list still has `{ "products": [...] }` and detail still has
`{ "product": { ... } }`. The existing product fields `id`, `name`,
`description`, `price`, `image_url`, `is_new`, `featured_order`, and
`stock_quantity` remain. `price` remains in major units, and `image_url` is
the first image. The response adds `language`, `currency`, `amount_minor`,
and `images`:

```json
{
  "id": 1,
  "name": "Produit exemple",
  "description": "Description en francais",
  "language": "fr",
  "price": 32,
  "currency": "EUR",
  "amount_minor": 3200,
  "image_url": "https://example.com/front.jpg",
  "images": [
    { "id": 1, "image_url": "https://example.com/front.jpg", "sort_order": 0 },
    { "id": 2, "image_url": "https://example.com/back.jpg", "sort_order": 1 }
  ],
  "is_new": false,
  "featured_order": 1,
  "stock_quantity": 50
}
```

The response is **not identical** to the old one: fields have been added,
values may vary with language and country, and `price`, `currency`, and
`amount_minor` are null when no price is configured. `name` and `language` can
also be null if neither the requested nor English translation is present.
Show an unavailable state for missing data rather than treating null as zero;
an empty `images` array means `image_url` is null. A missing product returns
404. Until the database is migrated and the new product data is entered, old
product text, prices and images are not returned automatically.

Use `amount_minor` with `currency` for monetary calculations and format it
according to the currency's minor-unit exponent (for example 3200 EUR means
EUR 32.00, but 5000 JPY means JPY 5,000). Do not assume two decimal places.
The authenticated `POST /store/quote` accepts a country and cart and returns a
product subtotal only; shipping, tax and total are null, with
`checkout_available: false`. It does not reserve price or stock. See
`API_ENDPOINTS.md` for its current request and response.

**Payment status:** the frontend calls `POST /store/payment-intent` and
`POST /store/orders` as described under "Checkout" below.

## Shipping quotes

The checkout page requests a quote from the API, displays its subtotal and
shipping options. Choosing an option calls the select endpoint (below), shows
the server's final totals and enables payment. The quote and selection stay
in page memory and are cleared on address/cart changes or expiry.
The endpoint below is the contract the frontend uses;
it is not implemented by this web server.

The API must require `Authorization: Bearer <auth_token>` and allow this
frontend's origin and authorization/content-type headers through CORS.
Amounts are non-negative, safe integer minor units in the returned ISO 4217
currency. The server owns pricing and must not trust a client-supplied fee.

### Request a shipping quote

When the shopper has entered the cart and delivery address, request shipping
options. No frontend-calculated price or fee is sent. The address and cart
are used for both regional pricing and shipping.

`POST /store/shipping-quotes`

```json
{
  "items": [{ "product_id": 1, "quantity": 2 }],
  "shipping_address": {
    "name": "Example Customer",
    "address_line1": "1 Example Street",
    "address_line2": null,
    "city": "Paris",
    "region": null,
    "postal_code": "75001",
    "country": "FR"
  }
}
```

`address_line2`, `region`, and `postal_code` may be null; the backend must
validate requirements for the destination and carrier. The country is an
uppercase ISO 3166-1 alpha-2 code. Validate the cart, address, stock, price,
and shipping eligibility before returning rates.

Response `200`:

```json
{
  "shipping_quote_id": "sq_example",
  "expires_at": "2027-01-01T12:15:00Z",
  "currency": "EUR",
  "subtotal_minor": 6400,
  "shipping_options": [
    {
      "id": "standard",
      "label": "Standard",
      "shipping_minor": 500,
      "estimated_delivery_min_days": 3,
      "estimated_delivery_max_days": 5
    }
  ]
}
```

`shipping_quote_id` and each option's `id` and `label` are nonempty strings;
option IDs must be unique. `expires_at` is an ISO 8601 timestamp with timezone.
Delivery estimates are optional and are not currently displayed. An empty
`shipping_options` array indicates that delivery is unavailable. Only return
actual rates in the same currency as the subtotal; reject mixed currencies
rather than silently converting. Do not expose an estimated fee as a final
payable total.

Return JSON errors with a `code` field:

- `401` for missing, expired, or invalid authentication.
- `400` or `422`, `{"code":"invalid_address","fields":["postal_code"]}`
  for address validation. `fields` is optional and may contain `name`,
  `address_line1`, `address_line2`, `city`, `region`, `postal_code`, or
  `country`.
- `422`, `{"code":"shipping_unavailable"}` for an unsupported address or
  route; alternatively return a successful quote with an empty options array.
- `409` for an invalid cart, unavailable stock, or mixed currencies; `503`
  for provider or configuration errors. Both currently show a generic retry
  message. Do not return a fabricated price on failure.

Configure origins by destination: US for US, Canada and Mexico; Japan for
Japan; China for other destinations. Use the actual configured warehouse
address, available inventory, package weight/dimensions, carrier account and
customs information when calculating the quote. Verify each origin/destination
route with EasyPost and the chosen carrier; coverage is not guaranteed by this
mapping. For SF Express, EasyPost documents a default $0.01 rate until a
carrier rate card is configured: do not present that placeholder as a real
rate. See [EasyPost's SF Express guide](https://docs.easypost.com/carriers/sf-express-guide).
Keep provider credentials on the API server, and protect customer addresses
and provider responses in logs. Confirm carrier requirements for additional
contact information (such as phone number) before enabling real shipments;
the current form does not collect it.

The frontend discards the quote when the address or cart changes, or when
it expires. The shopper must explicitly request another quote. Language
changes do not request translated carrier labels.

## Checkout

The frontend uses the following endpoints (error handling: HTTP 401 asks the
shopper to sign in; error `code` containing `expired`/`changed`/`stale`
(or HTTP 410) discards the quote and asks to re-quote; `code` containing
`stock` shows an out-of-stock message; otherwise a generic error is shown).
Selecting an option calls the first endpoint below. Orders are created with
`customer.email` from `localStorage.user_email` when present.

### 2. Select an option and show the final total

`POST /store/shipping-quotes/{shipping_quote_id}/select`

```json
{ "shipping_option_id": "standard" }
```

Proposed response:

```json
{
  "checkout_quote_id": "cq_example",
  "expires_at": "2027-01-01T12:10:00Z",
  "currency": "EUR",
  "subtotal_minor": 6400,
  "shipping_minor": 500,
  "tax_minor": 690,
  "total_minor": 7590
}
```

Only after this response should the UI show the full payable total, including
the shipping and applicable tax returned by the server. Tax treatment is still
to be decided; the example is illustrative.
Requote when the address, cart or selection changes, or the quote expires.
The backend must reject expired or changed quotes rather than charge a
different amount without the shopper's review.

### 3. Pay using the server-side quote

`POST /store/payment-intent`

```json
{ "checkout_quote_id": "cq_example" }
```

Proposed response:

```json
{
  "clientSecret": "pi_example_secret_example",
  "intentId": "pi_example",
  "currency": "EUR",
  "amount_minor": 7590
}
```

**Do not send the shipping fee, tax, total or currency back as the payment
amount.** The server must retrieve the quote belonging to the authenticated
shopper, revalidate its expiry, address, cart, stock and pricing, and create
the payment for the server-calculated total. If the total or availability
changes, it should reject the request and require a fresh quote and explicit
shopper review. The frontend confirms the payment with Stripe using
`clientSecret`, never a secret API key.

Use an `Idempotency-Key` request header for payment creation and reuse the
same key when retrying the same attempt, so a network retry does not create
another charge. A new reviewed checkout attempt uses a new key. Exact
idempotency and error codes are part of the future implementation.

### 4. Create or retrieve the order

After Stripe reports success, the proposed `POST /store/orders` request is:

```json
{
  "checkout_quote_id": "cq_example",
  "payment_intent_id": "pi_example",
  "customer": { "name": "Example Customer", "email": "customer@example.com" }
}
```

Proposed success response: `{ "status": "success", "order_id": "ABCDEFGH" }`.
The server must use the quote's stored address, selected shipping option,
cart and amounts; it must verify the payment status, owner, currency and
amount and prevent the same payment from creating multiple orders. Retrying
the same order request must return the existing order, not create another.
Payment confirmation may be asynchronous: the backend should reconcile
payments through verified Stripe webhooks as well as frontend requests.
The exact pending/retry response and order-status lookup remain to be designed;
do not treat a client-side Stripe success alone as an order confirmation.

For both shipping and checkout, the future backend should define stable error
codes for invalid/unsupported addresses, unavailable shipping, expired or
changed quotes, unavailable stock, payment failures and temporary provider
errors. The frontend should show an actionable message, and should not
silently substitute a fee, currency, shipping method or address.
