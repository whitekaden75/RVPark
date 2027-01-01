# RV Park Reservation App

React + Node.js app for managing RV park registrations with:

- RV site browsing
- riverfront and site-size visibility
- customer creation
- reservation creation
- multi-site stays within one reservation
- availability search
- automatic site-switch planning
- overlap prevention at the database layer

## Project Layout

- `client/` React app built with Vite
- `server/` Express API with PostgreSQL
- `sql/001_rv_park_schema.sql` copy/paste SQL for your Railway Postgres database
- `sql/002_seed_rv_sites_example.sql` optional starter site data you can edit first
- `sql/003_pricing_and_site_categories_upgrade.sql` site-category and pricing upgrade
- `sql/004_add_amount_paid_to_reservations.sql` tracks payments against a reservation
- `sql/005_make_customer_contact_fields_optional.sql` allows email or phone to be blank
- `sql/006_add_missing_reservation_notes_column.sql` adds the reservation notes field if your live table is missing it
- `sql/007_add_rig_size_to_reservations.sql` stores the guest RV length in feet
- `sql/008_add_reservation_cancellation_and_history.sql` adds reservation status and canceled-booking history support
- `sql/009_add_reservation_billing_fields.sql` adds manual total and monthly billing fields
- `sql/010_add_yearly_reservation_term.sql` adds yearly reservation support
- `sql/011_add_stripe_payment_records.sql` tracks Stripe checkout sessions so paid balances can be recorded safely
- `sql/012_update_stripe_payment_records_for_pending_links.sql` updates the Stripe payment table if you already ran the earlier Stripe SQL before link/pending support
- `sql/013_add_motorhome_type_flags.sql` adds the class A, class C, and with-tow motor home flags to reservations
- `sql/014_add_stripe_webhook_tracking.sql` adds Stripe webhook event storage and richer payment-status fields
- `sql/2026-08-01_add_public_booking_checkouts.sql` stores short-lived public booking details until Stripe confirms a card or ACH bank deposit
- `sql/2026-08-15_add_reservation_price_choices.sql` stores each booking's requested discounts and selected payment method
- `sql/2026-08-24_add_reservation_check_ins.sql` stores signed iPad check-in forms and arrival timestamps
- `add-stay-level-check-ins.sql` allows a separate signed check-in for each return visit on one reservation

## Database Setup

Run the SQL in [sql/001_rv_park_schema.sql](/Users/kadenwhite/Desktop/RVPark/sql/001_rv_park_schema.sql).

It creates:

- `rv_sites`
- `customers`
- `reservations`
- `reservation_site_stays`
- an exclusion constraint that prevents overlapping bookings for the same site

If you want starter site records, edit and run [sql/002_seed_rv_sites_example.sql](/Users/kadenwhite/Desktop/RVPark/sql/002_seed_rv_sites_example.sql) after the schema file.

If your database is moving to the expanded pricing model, run [sql/003_pricing_and_site_categories_upgrade.sql](/Users/kadenwhite/Desktop/RVPark/sql/003_pricing_and_site_categories_upgrade.sql) too.

If you want to track payments and remaining balance, run [sql/004_add_amount_paid_to_reservations.sql](/Users/kadenwhite/Desktop/RVPark/sql/004_add_amount_paid_to_reservations.sql) too.

If you want customers to be allowed with only an email or only a phone number, run [sql/005_make_customer_contact_fields_optional.sql](/Users/kadenwhite/Desktop/RVPark/sql/005_make_customer_contact_fields_optional.sql) too.

If your live `reservations` table is missing the `notes` column, run [sql/006_add_missing_reservation_notes_column.sql](/Users/kadenwhite/Desktop/RVPark/sql/006_add_missing_reservation_notes_column.sql) too.

If you want to track how big each guest rig is, run [sql/007_add_rig_size_to_reservations.sql](/Users/kadenwhite/Desktop/RVPark/sql/007_add_rig_size_to_reservations.sql) too.

If you want canceled reservations to stay in history without blocking sites, run [sql/008_add_reservation_cancellation_and_history.sql](/Users/kadenwhite/Desktop/RVPark/sql/008_add_reservation_cancellation_and_history.sql) too.

If you want manual totals and monthly billing fields for long-term stays, run [sql/009_add_reservation_billing_fields.sql](/Users/kadenwhite/Desktop/RVPark/sql/009_add_reservation_billing_fields.sql) too.

If you want yearly bookings that stay open-ended until canceled, run [sql/010_add_yearly_reservation_term.sql](/Users/kadenwhite/Desktop/RVPark/sql/010_add_yearly_reservation_term.sql) too.

If you want Stripe payments recorded back onto reservations, run [sql/011_add_stripe_payment_records.sql](/Users/kadenwhite/Desktop/RVPark/sql/011_add_stripe_payment_records.sql) too.

If you already ran the earlier Stripe payment SQL and need the newer pending-link columns, run [sql/012_update_stripe_payment_records_for_pending_links.sql](/Users/kadenwhite/Desktop/RVPark/sql/012_update_stripe_payment_records_for_pending_links.sql) too.

If you want to track motor home class and tow details on reservations, run [sql/013_add_motorhome_type_flags.sql](/Users/kadenwhite/Desktop/RVPark/sql/013_add_motorhome_type_flags.sql) too.

If you want Stripe webhook receipts and richer payment-status tracking, run [sql/014_add_stripe_webhook_tracking.sql](/Users/kadenwhite/Desktop/RVPark/sql/014_add_stripe_webhook_tracking.sql) too.

Before enabling payment-first public booking, run [sql/2026-08-01_add_public_booking_checkouts.sql](/Users/kadenwhite/Desktop/RVPark/sql/2026-08-01_add_public_booking_checkouts.sql). This table stores a short Stripe Checkout site hold and the guest-entered booking details; the actual reservation is inserted only after Stripe reports the deposit as paid. A submitted ACH payment keeps the site held while the bank payment processes.

Run [sql/2026-08-15_add_reservation_price_choices.sql](/Users/kadenwhite/Desktop/RVPark/sql/2026-08-15_add_reservation_price_choices.sql) so both client and admin bookings retain the requested discounts and selected payment method.

Run [sql/2026-08-24_add_reservation_check_ins.sql](/Users/kadenwhite/Desktop/RVPark/sql/2026-08-24_add_reservation_check_ins.sql) before deploying the **Check In** admin page. It stores the guest count, RV details, accepted rules version, signature image, and check-in timestamp with the reservation.

Run [add-stay-level-check-ins.sql](/Users/kadenwhite/Desktop/RVPark/add-stay-level-check-ins.sql) before deploying the return-visit check-in update. It assigns existing check-ins to their reservation’s earliest stay and changes check-in uniqueness from the whole reservation to each individual site-stay segment.

### Nightly payment progress

Standard reservations derive payment amounts from nightly prices and payment history instead of displaying a running dollar balance throughout the site. Online bookings retain their checkout quote, including the guest's selected regular or discounted price and per-night card price, for the originally booked dates/site. Check-in, confirmation emails, the schedule, and payment links use that same quote rather than today's rate table. Older online bookings recover the quote from their saved checkout totals. Ordinary contact, check-in, and payment-method edits do not change it; intentional discount, pricing-category, or dates/site changes can reprice the stay. This uses the existing `public_booking_checkouts.booking_payload` and requires no new SQL migration.

For completed online checkouts, date moves and site moves within the original pricing category preserve the original prices of already-purchased nights. Moving nights to a different category (for example, off river to river) uses that category's current prices and credits the payments already collected. Staff can send the entered payment amount to Stripe Terminal even when it exceeds the calculated balance or the calculated balance is zero, so site upgrades and adjustments are not blocked by the balance calculation. Added unpaid nights use the applicable current rates, including consecutive site moves and the free seventh night. The checkout must prove the original payment covered its quoted stay, and the booking must still show at least that much collected; partial/unpaid checkouts do not create paid-night credit. Older checkouts use the original site's category when no saved category quote exists. Explicit discount or pricing-category changes continue to use the chosen pricing. Payment events are allocated oldest first so later cash/card payments at a new site rate cannot reprice an earlier paid night. Covering the cash total alone does not clear an outstanding card-priced balance.

Office-created standard reservations without an online checkout quote continue using the configured nightly rates. The UI reports paid stay nights and nights left to pay, then hides that progress once every stay night is covered. Exact dollar amounts remain available only inside payment collection screens.

Every seventh consecutive night is free: six paid nights earn the seventh night free. The consecutive-night count continues when a guest switches sites without a date gap and resets when there is a gap. Manual-total, monthly, and yearly billing keep their separate billing behavior. This calculation uses the existing payment-event history and does not require another SQL migration.

### Booking #1169 free-night correction

After deploying the updated server/client, run `sql/2026-11-01_noah_1169_free_night_correction.sql` for the reviewed Noah Atkins booking. It validates his identity, Site A, October 30–November 8 dates, $113.98 collected, and two $56.99 Stripe receipts before granting one additional complimentary date. Combined with the ordinary weekly free night, that leaves seven chargeable nights, two already paid, and five more to pay: $275 cash/check or $284.95 card at the existing nightly prices. Payment history and collected amounts are unchanged. The correction is audited, safe to rerun, and stops applying if the sites/dates change. It grants no free nights to other bookings.

### Monthly cash/check records and manual texts

Run `sql/2026-12-03_monthly_payment_tracking_and_meter_edits.sql` after the existing monthly office payment, meter usage, and winter electricity migrations, then deploy both server and client. **Monthly → Payment tracker** opens to the current month with payment totals and filters. Switch to **Year** to see January–December, including past and upcoming stays. Open a guest and month to record cash or a check, then choose **Mark month paid** once the full payment is settled. Partial receipts show the amount recorded without marking the month paid. **Reopen month** clears the paid mark without deleting receipts. Paid marks are staff confirmations and do not create bookkeeping income; receipts use the existing ledger exactly once. Receipts without an explicit month remain in payment history and are never assigned by receipt date. Status changes retain admin/timestamp history and reject stale edits.

In **Electric meters → History**, use **Edit reading** to correct a saved reading, date, or note. **Review changes** shows affected intervals and before/after monthly electricity totals; **Save corrected reading** saves the correction. Numeric edits recalculate the following interval as well, and editing the latest reading updates the guest's current meter. Dates must remain between neighboring readings, and readings cannot decrease or exceed the next reading. Imported intervals with separate baselines/rollovers require separate verification rather than silently changing their usage. Monthly totals apply the seasonal allowance once across all readings in each affected month. The server locks the booking, rechecks the reviewed history, and saves readings plus an admin audit record atomically. Payments, paid marks and previously sent statements stay as recorded; prepare a fresh statement/text after correcting a reading if needed. No texts or charges are sent by saving an edit.

**Guests & billing** opens billing and payment controls inline for each guest. Use **Electric meters** to enter readings by site. Dates default to the park’s current date. **History** opens below the site, and the guest directory has a shortcut to that guest’s meter. **Settings** contains base seasonal rates and the November correction tool.

Run `sql/2026-11-01_monthly_office_payments.sql`, then deploy the server and client. Each Monthly guest card has **Record cash or check** with amount received, payment date, month covered, check number when applicable, and an optional note. These are real entries in the existing reservation payment ledger and flow into bookkeeping and lodging receipts once, on the entered payment date. They are not limited by a nightly stay balance. Saved requests can be retried after a lost response without counting the payment twice. **Payment history** lists cash/check and existing online/office payments; it does not infer that a whole month is paid from a partial receipt.

In **Guests & billing**, every guest card shows the **Electricity month** picker and **Preview statement text** without opening it. Opening a card loads the electricity used that month (kWh, charge and meter readings) under **Monthly statement**. It uses the same server statement as the text, so the amounts match, and viewing it sends and saves nothing. In the payment tracker the same controls are under **Text a monthly statement**.

**Preview statement text** opens the draft in a window on the monthly page using the selected **Electricity month**. It requests rent for the following month and shows that rent separately from the selected month's electricity. For example, November 2026 meter usage is paired with December 2026 rent. Rent uses the season of the rent month, so April electricity is paired with May summer rent, and October electricity with November winter rent. The concise text includes the rent and electricity amounts, recurring charges when applicable, cash/check total, fee-free office notice, online bank fee/total, and payment link. Meter readings, kWh, rate math and allowance details stay out of the message; saved usage still determines the electricity amount and remains in meter history. Text month selection is separate from the month covered by a cash/check receipt. **Text receipt…** prepares a receipt for a recorded payment. Review/edit the recipient and message, then press **Send text message** to send. Statements, receipts and corrected texts all stay on the monthly page and show whether the text was sent. Recording payments and saving meter readings never send texts or open the composer automatically. The meter endpoint does not support direct sending through the old `sendBillingMessage` flag.

Run `sql/2026-11-30_monthly_meter_usage_and_seasonal_rates.sql`, followed by `sql/2026-11-30_winter_electricity_no_allowance.sql`, before deploying the server and client. Meter saves persist the previous reading, kWh difference, and electricity calculation; saved usage survives reloads. Electricity is $0.17/kWh. **Winter electricity (November–April) has no allowance. Summer electricity (May–October) gets a $75 allowance once per month's combined usage, with a minimum charge of $0.** The electricity month controls the allowance independently of the following month's rent. For example, April electricity has no allowance even when paired with May summer rent. A first reading without an earlier meter is a baseline with no usage charge. Repeating the latest identical save returns its original usage; older dates and decreasing meters require review rather than silently changing billed consumption.

The winter electricity migration corrects saved winter meter calculations and updates the history view's fallback formula. It preserves summer snapshots, imported source bills and recorded payments. Generate new previews/payment links for corrected amounts; existing signed links preserve their original quote. Monthly texts label the fee-free option **Cash/check total** and explain that cash and check are accepted in the office with no processing fee. For 1,182 November kWh and $600 December rent, electricity is $200.94 and the office total is $801 (rounded from $800.94), before any online bank processing fee.

Monthly rent uses **winter rates November 1 through April 30**, then **summer rates May 1 through October 31**, using the park's Pacific date. The migration retains each guest's summer agreement and existing winter override, fills missing RV winter rates from the park's saved base rates (currently $700 on river / $600 off river), and updates current rent. Lower agreed rents and cabin agreements are retained. Reservation displays, monthly statements, and lodging estimates select the season for their date. **Edit monthly details** exposes separate summer and winter rents, including zero; editing a billing day preserves both rates. The migration can be rerun safely and does not send messages or create payments.

### Monthly cash/check rounding

Monthly cash/check totals are rounded to the nearest whole dollar (50 cents rounds up) in statement texts, new payment links, the guest payment page, and the suggested cash/check amount. The exact amount is still charged for online bank payments, plus the bank fee. For example, an $800.94 statement is $801 by cash/check and $805.94 online. Amounts typed by staff when recording a payment are not changed, and links sent earlier keep the office amount they quoted.

### Failed-text alerts

Run `sql/2026-12-31_text_failure_alerts.sql` before deploying the server and client. It only creates the alert list. Until it is run, texts still send, but the admin site shows a reminder instead of alerts.

When any text from the site is rejected, or Twilio later reports it **failed** or **undelivered**, a red notice appears on every admin page. **View** shows the guest, phone number, reason, and message with copy buttons, so staff can send it from their own phone. Alerts are shared by all staff and stay until dismissed, including after a refresh. Sending the same text again successfully clears its earlier alert. **Not confirmed** means the connection dropped and the guest may have received the text, so check before resending. Alerts are never sent by text or email.

Later delivery failures need the existing `TWILIO_AUTH_TOKEN` and `TWILIO_WEBHOOK_BASE_URL` settings. **Sync history** also raises alerts for failed texts from the last 48 hours.

### Monthly online bank processing fees

Run `sql/2026-11-30_monthly_bank_processing_fees.sql` before deploying the server and client. Monthly rent payment links are bank-only: the text points to bank payment, the guest page has no card price/button, and the server rejects card checkout for a monthly booking, including previously issued links. New rent tokens also sign this bank-only restriction. Newly generated custom-amount payment links for monthly accounts include a signed ACH fee policy. The text preview and guest payment page show the cash/check amount, the bank fee, and the online bank total. They state that cash and check are accepted in the office with no processing fee. The guest must acknowledge the displayed fee before opening bank Checkout; the server rejects missing acceptance or a mismatched fee. Stripe Checkout itemizes the bank fee separately and repeats the office option. Cash/check recording does not add a fee. Existing signed links retain their original bank amounts.

`MONTHLY_ACH_PROCESSING_FEE_ENABLED` defaults to `true`; set it to `false` to stop adding a policy to new links. Configure `STRIPE_ACH_FEE_BASIS_POINTS` and `STRIPE_ACH_FEE_CAP_CENTS` to match the park's actual Stripe pricing and permitted pass-through. Defaults are 80 basis points (0.8%) and 500 cents ($5), for standard ACH settlement. Optional verification, expedited settlement, failures and disputes are not added. The calculation uses the full bank debit, including its fee, with whole-cent rounding. For example, a $725.94 payment is $730.94 online by bank, including a $5 fee; office cash/check is $726, rounded to the nearest dollar.

The Stripe payment record retains the gross debit, fee, policy and acceptance timestamp. Confirmed reservation credit and the payment ledger exclude the fee; receipt previews show both the principal and the fee. Pending/failed ACH debits do not create a receipt, and webhook retries cannot credit twice. Keep these fee records together with Stripe's actual processing-fee statements for tenant requests; the finance Stripe sync retains processor fees separately. Reissue links if account pricing changes, because each signed link preserves its quote. Verify the displayed quote against the actual account pricing and complete a Stripe test-mode bank checkout before production rollout.

### Pending connected-bank payments

Submitted ACH payments display their amount as **Payment submitted — pending bank approval**, with an explanation that the guest used a connected bank account. The status appears in schedule summaries, booking details, guest payment pages, Monthly, and Check In. Completed bank checkouts create the booking immediately while retaining a separate pending payment record. Cleared totals and paid-night counts update only after success; failures are shown for office follow-up. Duplicate and late processing events cannot credit a payment twice or overwrite a settled payment. Opening reservations also reconciles Stripe status to recover missed webhooks.

Deploy both client and server; no new SQL migration is required. Keep the existing Checkout completion, asynchronous success/failure, and PaymentIntent success/failure webhook events enabled. Enable `payment_intent.processing` for immediate updates from bank payments outside Checkout. Checkout completion and read reconciliation also recover pending status.

### Bank verification after Checkout

After Stripe Checkout returns, payment links, guest bank payments, and public bookings check the actual PaymentIntent before displaying the existing confirmation flow. Payments requiring microdeposit verification automatically open Stripe's hosted verification page, with a manual continuation link if navigation is blocked. Failed or incomplete payments stay on a help page with a status retry button. Only succeeded or processing payments continue normally. The return endpoint only reads payment status; it does not create another charge or mark a reservation paid. Deploy both the server and client; no database migration is required.

### Saved payment methods for reservations and monthly guests

Before deploying this feature, run `sql/2026-10-24_saved_payment_methods.sql` against the existing database, then deploy both the server and client. The migration makes payment-method storage optional, creates consent and charge audit tables, and imports previously saved online payment methods only when their original consent timestamp exists. It can be rerun without restoring removed methods. `GUEST_AUTH_SECRET`, Stripe keys, and the existing `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `payment_intent.succeeded`, and `payment_intent.payment_failed` webhook events are required.

Online booking, the after-hours card flow, and guest payment links have a separate **Save my payment method for later** checkbox. It starts unchecked, and guests can pay without saving a method. Stripe stores the sensitive details; the app retains Stripe references, masked details, and the consent text/version/timestamp.

Before a terminal payment, check **Remember card** after the guest agrees. This option sits directly above the terminal button in reservation payments, Monthly, and Check In. It is off by default and clears after handoff. The same payment requests Stripe’s reusable card, records the consent before reader handoff, and saves only the generated reusable card attached to this guest after payment succeeds. Expand **Use a remembered card** under card payments to collect a separately approved later payment or remove the saved method. There is no separate card-save step in the office flow. Apply `sql/2026-11-04_terminal_card_storage.sql` before deploying server and client. Failed or unsupported card storage does not undo a successful payment, and pending saves recover from webhooks, Stripe sync, or refreshing remembered methods. [Stripe terminal save-after-payment documentation](https://docs.stripe.com/terminal/features/saving-payment-details/save-after-payment?terminal-sdk-platform=server-driven).

To collect a later payment, choose the method, enter the exact agreed amount and description, record how the guest separately approved that charge, and check the approval box. Monthly rent and utilities use this same flow; saving a method does not enroll the guest in automatic monthly billing. Failed or authentication-required attempts collect no money and direct staff to send a guest payment link. Processing bank payments are credited only when Stripe confirms success. Lost responses can be retried using the same request without creating another charge. The saved-method feature has automated tests with mocked Stripe responses; complete a Stripe test-mode setup/payment/webhook check before enabling it in production.

### Office booking tools and morning cash verification

Run these migrations against the existing database before deploying these tools: `sql/2026-10-10_reservation_balance_waivers.sql`, `sql/2026-10-10_monthly_and_combined_bookings.sql`, and `sql/2026-10-10_after_hours_cash_verification.sql`. They can be rerun safely and do not run automatically at startup.

Open a reservation to see its single **Manage payments** center. Card collection, cash/check recording, payment links, payment history, and pricing corrections are available together without switching payment views. Enter any positive amount in **Amount to send to terminal**, including amounts above the calculated balance or on a fully paid booking; optional nightly presets only fill the editable amount. Terminal payments are linked to the selected reservation and appear in its payment history after Stripe confirms success. Open **Adjust pricing or paid amount** and use **Waive remaining balance** to settle the current booking without recording money that was never collected. An optional office note and a separate audit record preserve the reason. **Restore balance** reverses the waiver. Changing the dates, site, or explicit pricing ends the waiver; contact edits and payment updates preserve it.

Open **Edit dates/site** to find **Monthly & combined bookings**. Save pending date or site changes before using these controls. **Mark as monthly** includes shorter stays in the Monthly page without changing their price. Combine consecutive, active bookings for the same guest after reviewing the site/date sequence. The default **Use monthly rent pricing — no whole-trip total** combines them into monthly billing without setting a price. Set the rent, billing day and electricity details later on the Monthly page. Uncheck that option when combining bookings with an agreed whole-trip total. The combined booking retains existing stay IDs, collected payments, check-ins and associated records. The old booking is archived and its detail link opens the combined booking. Finish pending payments and verify after-hours cash before combining. Existing monthly billing settings are retained when combining into a monthly account; review recurring charges and any previous waiver after combining. Closing a reservation card leaves the originating admin page and its filters in place.

**Overview → After-hours cash to verify** shows QR cash bookings awaiting a morning envelope check, including older bookings that were approved before cash was verified. Count the envelope, adjust **Cash counted** if needed, and click **Received cash**. This records the actual cash in the payment history, approves the booking, and saves an office receipt with a timestamp and administrator ID. The accepted QR quote is retained even if rate tables have changed. A short envelope leaves its remaining balance in Payment follow-up. Repeated or concurrent verification clicks cannot credit cash twice. If money was already recorded, **Verify recorded cash** verifies matching cash payment history without adding another payment; review the booking if that history does not match the envelope.

### Stripe Terminal

The admin site checks the reader immediately after login on every admin page and refreshes its status every 15 seconds. **Check reader again** is available in payment panels, including when no reader has been found. A stalled check ends after 12 seconds and displays a connection error; Stripe configuration/account/mode errors are shown separately from payment failures. Deploy the frontend for this status-check fix; no database migration or backend change is required.

Register the Stripe S710 to the live Stripe account and keep it assigned to the correct Terminal Location. The admin reservation flow uses Stripe's server-driven Terminal integration: after a reservation is created, the office can record cash/check or send the card deposit to the reader, and the reservation is updated only after Stripe confirms a successful card-present PaymentIntent.

If the Stripe account has exactly one physical Terminal reader, the server discovers it automatically. If the account has multiple readers, set `STRIPE_TERMINAL_READER_ID` to the office reader ID (it begins with `tmr_`). Office Terminal buttons always use the card price. Bank-account/ACH payment remains available only through secure guest payment links; cash and check are recorded separately in the office.

For safe local testing, create a Terminal location in the Stripe sandbox, then register a simulated reader through Stripe's API using the registration code `simulated-s710`. Use the resulting sandbox `tmr_` ID with a test secret key:

```env
STRIPE_SECRET_KEY=sk_test_...
STRIPE_TERMINAL_READER_ID=tmr_your_simulated_reader
STRIPE_TERMINAL_SIMULATOR_ENABLED=true
STRIPE_MOTO_ENABLED=false
```

With simulator mode enabled, the server automatically presents Stripe's default test card after sending each server-driven Terminal payment. The admin page identifies the reader as a test simulator, and no real card is charged. Never enable simulator mode with a live secret key; the server rejects that configuration. Set `STRIPE_TERMINAL_SIMULATOR_ENABLED=false` and use the physical reader's live `tmr_` ID in production.

Phone orders use Stripe Terminal MOTO and are disabled by default. Ask Stripe Support to approve MOTO for the account before setting `STRIPE_MOTO_ENABLED=true`. Prefer a secure guest payment link whenever the caller can open one; manually entered MOTO payments have higher fraud and dispute risk.

Enable both Cards and ACH Direct Debit (`us_bank_account`) in the Stripe Dashboard. The webhook endpoint must receive `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.payment_failed`, and `charge.refunded` events. The PaymentIntent events provide the server-side backup that records successful Stripe Terminal payments on the matching reservation even if the check-in browser closes or misses the reader response. ACH payments can remain processing after the guest returns to the site, so the reservation is created only after `checkout.session.async_payment_succeeded`.

## Local Setup

### 1. Backend

Create `server/.env` from [server/.env.example](/Users/kadenwhite/Desktop/RVPark/server/.env.example).

Required values:

- `DATABASE_URL`
- `PORT`
- `CLIENT_ORIGIN`
- `PUBLIC_APP_URL` (the public HTTPS frontend URL used in guest-facing payment links; never use localhost)
- `ADMIN_SESSION_SECRET`
- `AFTER_HOURS_ACCESS_TOKEN` (secret value used in the QR-only drive-up URL)
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_TERMINAL_READER_ID` (optional when the account has exactly one physical reader)
- `STRIPE_TERMINAL_SIMULATOR_ENABLED` (`true` only for a sandbox simulated reader)
- `STRIPE_MOTO_ENABLED` (`true` only after Stripe approves MOTO on the account)
- `SENDGRID_API_KEY`
- `SENDGRID_FROM_EMAIL`
- `SENDGRID_FROM_NAME`
- `SENDGRID_REPLY_TO`
- `GUEST_AUTH_SECRET`

Install and run yourself:

```bash
cd server
npm install
npm run dev
```

### SendGrid email setup

Create one SendGrid Restricted Access API key with only `Mail Send` set to Full Access. Add it to the backend environment as `SENDGRID_API_KEY`; never add it to the client or use a `VITE_` prefix.

- `SENDGRID_API_KEY`: the secret SendGrid API key, beginning with `SG.`
- `SENDGRID_FROM_EMAIL`: the verified address guests see as the sender
- `SENDGRID_FROM_NAME`: the display name, such as `Riverpark RV Resort`
- `SENDGRID_REPLY_TO`: a real inbox where guest replies should be delivered
- `GUEST_AUTH_SECRET`: a long random server-only secret used to sign guest email sessions; generate one with `openssl rand -hex 32`

### Mobile online-booking notifications

Run [sql/2026-08-13_add_admin_push_subscriptions.sql](/Users/kadenwhite/Desktop/RVPark/sql/2026-08-13_add_admin_push_subscriptions.sql) in Railway Postgres. Generate one VAPID key pair from the `server` directory with `npx web-push generate-vapid-keys`, then add these backend variables:

- `VAPID_PUBLIC_KEY`: the generated public key
- `VAPID_PRIVATE_KEY`: the generated private key; keep it server-only
- `VAPID_SUBJECT`: a contact URI such as `mailto:reservations@yourdomain.com`

Redeploy both services, sign in to Admin on each phone, and press **Enable booking alerts** once. On iPhone, first open the site in Safari and use **Share → Add to Home Screen**; web push requires iOS/iPadOS 16.4 or newer and the installed Home Screen app. These alerts are sent only after a paid public Stripe checkout creates a reservation. Reservations entered manually in Admin do not send an alert.

The From address must use a SendGrid-verified Single Sender or an authenticated domain. After changing these backend variables, redeploy the server.

### Text everyone currently staying in the park

Run `sql/2026-11-12_park_text_broadcasts.sql` before deploying both services. The existing `text_messages` migration and Twilio configuration are also required. The migration only creates announcement history and does not send texts.

In **Messages → Texts**, **Text everyone in the park** previews daily, monthly, and yearly guests with active stays covering today's Pacific calendar date (`arrival <= today < departure`), including open-ended stays. Future stays, checkout dates, canceled/pending bookings, and merged records are excluded. Review the guest list, write an update, and select **Review & send**. Messages go individually to each distinct valid mobile number; replies stay private in the inbox. Recorded text opt-outs apply across all current bookings sharing that number. Twilio also enforces provider-side unsubscribes.

Sending rechecks the reviewed audience and rejects a changed list. Announcements run in the background, report each recipient's queued/failed/skipped/review status, and keep durable claims against double clicks and lost responses. A saved announcement ID lets this browser recover its last send after navigation or refresh. **Check send status** reuses the same ID and never resends an accepted announcement. Interrupted sends move to review after two minutes without progress; check Twilio history before creating a replacement. Queued means accepted for delivery, not confirmed delivered. The normal inbox continues to show subsequent delivery callbacks.

Verification: `npm test` and `npm run build` in `client`; `node --test src/*.test.js` in `server`. Set `RVPARK_TEST_DATABASE_URL` to a disposable local PostgreSQL database to include the park-audience and concurrent-send integration checks. All automated sends use mocks.

### QR-only after-hours drive-up page

Set `AFTER_HOURS_ACCESS_TOKEN` on the backend to a long, random value. The only URL for the drive-up page is:

```text
https://www.RiverparkRVResort.com/?after_hours=YOUR_AFTER_HOURS_ACCESS_TOKEN
```

Use that complete URL as the QR-code destination. The normal website does not link to this page, and both after-hours API endpoints verify the same server-side token. Treat the QR URL like a private link; changing `AFTER_HOURS_ACCESS_TOKEN` immediately invalidates the old QR code.

The page only creates reservations beginning on the current Pacific-Time date. It shows live site availability, displays every site length as the stored length minus three feet, supports the existing secure card-deposit checkout, and adds a cash-envelope option. Cash-envelope reservations remain pending with no payment recorded until the office verifies the envelope and records the cash from Admin.

### 2. Frontend

Create `client/.env` from [client/.env.example](/Users/kadenwhite/Desktop/RVPark/client/.env.example).

Required value:

- `VITE_API_BASE_URL`

Install and run yourself:

```bash
cd client
npm install
npm run dev
```

## Railway Deployment Walkthrough

Your Postgres already lives on Railway, so the main task is connecting a backend service to that existing database and then pointing the React frontend at the deployed API.

### Backend service on Railway

1. Push this project to GitHub.
2. In Railway, create a new project.
3. Add a new service from GitHub and point it at this repo.
4. Set the backend service root directory to `server`.
5. In the backend service variables, add:
   - `DATABASE_URL`
   - `CLIENT_ORIGIN`
   - `PORT`
   - `ADMIN_SESSION_SECRET`
   - `AFTER_HOURS_ACCESS_TOKEN`
   - `STRIPE_SECRET_KEY`
   - `STRIPE_WEBHOOK_SECRET`
   - `STRIPE_TERMINAL_READER_ID`
   - `STRIPE_MOTO_ENABLED` (`true` only after Stripe approves MOTO)
   - `SENDGRID_API_KEY`
   - `SENDGRID_FROM_EMAIL`
   - `SENDGRID_FROM_NAME`
   - `SENDGRID_REPLY_TO`
   - `GUEST_AUTH_SECRET`
   - `VAPID_PUBLIC_KEY`
   - `VAPID_PRIVATE_KEY`
   - `VAPID_SUBJECT`
6. For `DATABASE_URL`, use the connection string from your existing Railway Postgres instance.
7. Deploy the backend.
8. After deploy, copy the generated public backend URL.

### Connect to your existing Railway Postgres

If the database is already in the same Railway project:

1. Open the Postgres service.
2. Copy its `DATABASE_URL`.
3. Paste that into the backend service variable named `DATABASE_URL`.

If the database is in a different Railway project:

1. Open the existing Postgres project.
2. Copy the public or private connection string, depending on your setup.
3. Put that value in the backend service `DATABASE_URL`.

### October 31, 2026 meter correction

Run `sql/2026-11-30_import_october_31_meter_corrections.sql` after the monthly-meter and winter-electricity migrations. Every source reading from the supplied November billing table is dated **October 31, 2026**, regardless of its payment date. The import saves the source rows and original November snapshots, inserts verified missing baselines, recomputes November usage, and preserves existing October 31 readings and newer current meters. Unverified unnamed/site-move readings remain dated source records for review; missing meters are not invented. Reruns preserve the original audit.

On **Monthly**, **Review corrected texts** finds previously sent November-electricity statements whose original November 30 meter interval started October 1. **Preview corrected text…** rechecks the audience, loads the corrected statement, creates a fresh bank-only payment link and opens the existing editable message composer. Press **Send text message** to send. Guests with preexisting October 31 readings, opted-out numbers and already-corrected sent statements are skipped. The October 7 Booker interval is corrected in history but excluded from this specific October 1 resend list. Previously issued payment links retain their original quotes; the new draft uses a new link.

### Run the SQL

Use the Railway Postgres query window or your own SQL client and run [sql/001_rv_park_schema.sql](/Users/kadenwhite/Desktop/RVPark/sql/001_rv_park_schema.sql).

### Frontend service on Railway

1. Add another Railway service from the same GitHub repo.
2. Set its root directory to `client`.
3. Add `VITE_API_BASE_URL` and set it to your deployed backend URL, for example:
   - `https://api.riverparkrvresort.com/api`
4. Deploy the frontend.
5. Copy the frontend public URL.

### CORS

After the frontend deploys, update the backend `CLIENT_ORIGIN` and `PUBLIC_APP_URL` variables to the exact public frontend URL, for example:

- `https://your-frontend.up.railway.app`

`PUBLIC_APP_URL` is used for guest-facing payment links and must never be a localhost URL.

Then redeploy the backend.

## API Overview

- `GET /api/sites`
- `GET /api/customers`
- `POST /api/customers`
- `POST /api/availability/search`
- `POST /api/availability/plan`
- `POST /api/reservations`
- `GET /api/reservations/:id`
- `POST /api/reservations/:id/email-confirmation`
- `POST /api/guest/reservations/request-code`
- `POST /api/guest/reservations/sign-in`
- `POST /api/reservations/:id/payment-links`
- `POST /api/stripe/sync`
- `POST /api/stripe/webhooks`
- `GET /api/stripe/terminal/status`
- `POST /api/reservations/:id/terminal-payments`
- `POST /api/reservations/:id/check-in`

## Booking Rules Implemented

- `arrival_date` is inclusive
- `leave_date` is exclusive
- one reservation can have multiple site segments
- a site cannot have overlapping stays
- reservation segments must be contiguous and non-overlapping
- site-switch plans are generated automatically when one site cannot cover the full stay

## Admin office workspace

Admin opens to a daily overview with active sites booked tonight, guest arrivals, departures, site moves, pending reservations, and office shortcuts. Site moves between consecutive stays are shown separately from guest arrivals and departures. Pending bookings do not count as active occupancy. Overview guest rows open the reservation details.

All admin pages support `?admin=PAGE` links and retain the selected page when reloaded. Reservation and schedule site searches preserve the selected option while filtering, clear the filter when a new site is chosen, and are not overwritten by live refreshes. The reservation form supports typed arrival/departure dates alongside the calendar and prevents duplicate submissions while saving.

Run `npm test` and `npm run build` in `client` for the admin regressions and production build. The existing server checks remain `node --test src/*.test.js` in `server`.

### Payment follow-up and automatic late-arrival texts

Overview has a **Payment follow-up** list for active nightly/custom stays that have already started and still have unpaid nights or a balance. Filter by **Arrived yesterday** or **Departed unpaid**, search by guest/site/reservation number, and open **Review payment** to collect or record the payment. Settled bookings disappear on refresh/live updates; canceled bookings and future-only stays are excluded. Pending after-hours cash envelopes stay visible for verification. Monthly/yearly billing remains in its existing pages.

Before deploying automatic late-arrival texts, apply `sql/2026-10-10_late_arrival_texts.sql` to the existing database. It adds a delivery record and indexes; it does not send any texts or run automatically at startup. Existing Twilio message storage and stay-level check-ins must already be installed.

Confirmed same-day reservations created at or after **5:00 PM America/Los_Angeles** receive the existing late-arrival instructions, including a secure remaining-balance payment link when available. Public paid checkouts, admin-created/approved bookings, and QR cash-envelope bookings use the same sender. Explicit guest text opt-outs, missing phone numbers, canceled bookings, and guests already checked in for that visit are skipped. The server scans once per minute after 5 PM to recover interrupted booking callbacks. Exact cutoff and winter/daylight-saving offsets are tested.

Automatic and manual late-arrival texts share one durable claim per reservation/arrival date. Messages already accepted or with uncertain delivery are never blindly resent. Explicit provider throttling can retry after five minutes, up to three attempts. Other failed sends need staff attention in **Messages → Late arrival texts**. A failed SMS does not roll back a saved reservation. The database migration was verified using a temporary local PostgreSQL database and fake provider responses; no real test texts were sent.

## Booking payment collection

Open a booking’s **Manage payments → Collect a payment**. Enter the exact payment amount once and select **Payment link**, **Cash**, **Check**, **Terminal**, or **Phone**. Payment links offer both bank and card at that entered amount. The generated link appears beside **Copy link**, **Text link**, and **Open link**; **Text link** opens an editable draft and does not send it. Cash/check record money already received, and checks require a check number. Terminal and phone send the entered amount to the reader; phone requires MOTO. Amounts may exceed the calculated balance, including on a booking with a zero balance, without first replacing booking pricing.

Monthly billing links and statement drafts explicitly request bank-only checkout and retain their existing ACH fee disclosure. Booking links allow card payments even for monthly/yearly accounts or stays of 28 nights or longer. Previously signed bank-only links remain bank-only. Deploy both client and server; no new database migration is required.

## Reservation balance correction

### Manual reservation charges

Apply `sql/2026-11-04_manual_reservation_charges.sql` before deploying this feature. It adds a nullable JSONB ledger to reservations without recording payments. Deploy both server and client.

Open a reservation’s **Manage payments → Change the balance or review manual charges**. Enter a description and the exact amount the guest should owe, then choose **Replace balance with $…**. Quantity defaults to one for a total amount; use a quantity and rate to calculate multiple nights (for example, six nights for two three-night visits). Every new manual amount replaces the entire unpaid balance, including earlier manual entries. It never adds the old automatic balance. Earlier entries remain in history as **Replaced**, and previously collected payments remain unchanged. Later payments reduce the replacement balance. Manual amounts are exact for every payment method, with no automatic discounts, free nights, or card markup.

Existing entries from the original additive form now replace automatic pricing too, preserving the payment baseline captured when they were entered. Use this section only when changing the balance itself. Collecting an entered amount in the payment form does not require a balance replacement. Full unpaid-balance links track the current replacement balance. Links from individual manual entries are capped at the balance when generated. Payments are recorded for the reservation as a whole.

**Void charge** removes its amount while preserving its history and does not refund payments. Void the active charge and select **Restore automatic pricing** to return to automatic calculations. Pricing changes invalidate an earlier balance waiver. Retries use the same durable request ID under a reservation lock so a lost response cannot replace the balance a second time. Manual entries do not count as collected income in bookkeeping.

The schedule normalizes PostgreSQL integer/bigint IDs before attaching payment history, stays and check-ins. Missing payment history must not cause fully paid mixed cash/card stays to acquire an extra card fee. Older payments without a recorded price type use a consistent allocation when their saved aggregate exactly matches the full bank or card total; explicitly typed payments and real partial balances remain authoritative. See [the October 27 balance audit](RESERVATION_BALANCE_AUDIT.md) for read-only verification against existing reservations. No data migration is needed.

## Bookkeeping finance workspace

Before deploying the upgraded bookkeeping screen, run `sql/2026-10-06_bookkeeping_finance.sql` against the existing Railway PostgreSQL database. It requires the existing bookkeeping and reservation-payment tables. It preserves existing records, adds indexed Stripe activity, sync metadata, bills, and reversible consolidation records, and protects linked expenses from inconsistent edits. Take a database backup first. No migration runs automatically at server startup.

Then run `sql/2026-12-30_bookkeeping_statement_matching.sql`. It only adds columns and is safe to run twice. Until it has run, **Match** and the tax package show a setup notice and everything else keeps working. Deploy the server and client together.

### How to do the books

1. **Add files.** Use **Upload files** (or **Take photo**) for statements, receipts and bills. AI reading starts right after the upload, which uses the OpenAI key for each file.
2. **Match.** Every bank and card statement line needs a receipt or an answer. Work through the lists in order:
   - **Ready**: clear matches. Check them, then **Confirm all**.
   - **Needs a look**: a tip, a different name, or a deposit that needs an answer.
   - **No receipt**: upload one, choose one, or say why there isn't one. **Check with AI** asks ChatGPT to look for a receipt first.
   - **Possible copies**: the same line or receipt found in two files.
   - **Extra receipts**: receipts with no statement line yet, or paid in cash.
   - **Paid someone back?** When someone buys with their own card and you reimburse them, both entries would count. Open either one in **All transactions** and choose **Link reimbursement** (or **Paid someone back** in Match), then pick the other. One payment can cover several purchases. Only the payment counts, on the day it was paid, with the purchase's category and receipt. Undo it in the Match history.
3. **Send the tax package.** Choose the year and download one ZIP: an Excel workbook, receipts sorted by category, statements by account, and tax documents. Email or share the ZIP yourself; the app does not send it. Unfinished items are listed for the preparer and are not in the totals.

**Home** shows which months have a statement on file for each account. Through April it opens on last year.

Matching rules: nothing is recorded until someone confirms it. The statement line is kept, because it has the real amount and date paid, and the receipt is attached to it. Store names are compared loosely (`SQ *HOME DEPOT #4012` is The Home Depot), purchases may post up to 10 days later, and invoices up to 60 days later. Two stores that only share a word are never put in **Ready**. Stripe payouts, card payments and transfers are never income or expenses. When a statement prints its opening and closing balance, the lines are added up and any difference is shown. **Undo** puts entries back exactly as they were. The rules are in `server/src/bookkeeping-matching.js`.

**Changing the AI model:** OpenAI [retires models](https://developers.openai.com/api/docs/deprecations) over time. When that happens, reading a file fails with a message naming the model. Set `OPENAI_BOOKKEEPING_MODEL` on the Railway backend to the replacement, let it redeploy, then use **Read unread files** in Files. The default is in `server/src/bookkeeping-model.js`.

**Check with AI** only looks at **No receipt** lines that have a leftover receipt near the right amount and date. It sends OpenAI the store names, descriptions, dates and amounts of those lines and receipts, using `OPENAI_API_KEY` and `OPENAI_BOOKKEEPING_MODEL` (default `gpt-6.2-sol`), up to 20 lines per request. Files and the account field are not sent. Suggestions move to **Needs a look** and never to **Ready**, so each one needs **Yes, match** or **Not a match**. Results are saved in `bookkeeping_transactions.ai_match`. A line is only checked again when a receipt it has not been compared with shows up. The request is in `server/src/bookkeeping-ai-match.js`.

### Details

The admin workspace has Home, Files, Match, Tax package, All transactions, Bills, and Lodging tax. Review AI suggestions before approving them. Uploaded originals are requested only when a transaction is expanded (or its document is explicitly opened). The AI queue is stored in document metadata, processes one document at a time under a database advisory lock, survives browser navigation, and recovers interrupted queued jobs after a server restart. Failed jobs require an explicit retry; waiting jobs can be cancelled without cancelling the active extraction.

On **All transactions**, the **Transaction source** filter separates receipts, invoices, bank statements, credit-card statements, tax documents, other uploaded documents, manual entries, Stripe, and office payments. **Bank & credit-card statements** shows both statement types together. Each row displays its source type; hover over it to see the source filename. Source types come from the original document for both pending and approved entries, including older files outside the Files list. Deploy both the backend and frontend; no database migration is needed.

In **Files**, the status filter shows **Not read yet**, **Waiting**, **Reading**, **Ready to match** and **Done**. **More → Delete file** can permanently remove a file once all its transactions are excluded, including files previously reset or processed with no active entries. Confirmation names the file and its excluded-entry count; deletion also removes those entries, their line items, and previous AI extraction results so you can upload a clearer scan. Active entries must first be reset/excluded, and bill links and matches must be undone before deletion. Waiting AI jobs must be cancelled and active processing must finish. The server locks the file and its entries, rechecks the confirmed count and links, and deletes database records in one transaction. Storage removal happens after database constraint checks and before commit; a storage failure restores the library record and all history for retry. Deploy frontend and backend; no new migration is required.

In **Files**, **View transactions (count)** opens every transaction tied to that file across all dates, without the main ledger's filters or row cap. It shows pending/approved/excluded counts, active totals separated by currency and transaction type, and the original document alongside the list. Click an **Income**, **Expense**, **Transfer**, or other type total to show only that type in the document list; **All types** restores the complete list. The selected filter and visible count are shown, while document-wide totals stay unchanged. **Approve all pending (count)** reviews the pending entries in this document and selected type, including totals by currency, before approval. Already approved/excluded entries and other types/files stay unchanged. The server locks and rechecks the reviewed entries, rejects stale reviews or incomplete records, and records the approving admin and time in one transaction. Counts and reports refresh after saving; the document stays in review while any other pending entries remain. Type filters span currencies and also apply when **Show excluded history** is enabled. Toggle **Show excluded history** for transactions previously excluded or reset. **Review** expands the transaction editor directly under its row. **Save & close** or **Approve & close** updates the list and totals in place; **Close editor** returns to the same list and scroll position. The type filter is preserved, and automatic refresh pauses while the editor is open so it does not replace a draft. Errors keep the editor open. Changing an entry’s type moves the saved entry to its matching filter. **View all transactions from this file** remains available when opening older files from the main ledger. The view refreshes while AI processes a file and provides explicit queued, processing, failed and empty states. Compare counts and totals with the original: this display does not certify that AI found every transaction. Deploy both frontend and backend; no new migration is needed.

To start over from one imported file, use **All transactions → Reset entries from a file**, or **Files → More → Reset entries** beside that file. Review every affected entry across all dates, including approved entries, and confirm the selected file. Reset excludes those entries from the books, preserves the original file and historical records, and records the previous statuses and admin in document metadata. Other files, manual entries, Stripe, and office payments are unaffected. Undo any matches and unlink paid bills first; queued/processing files cannot be reset. Changed reviews are rejected until refreshed. After reset, use **Read with AI** in Files to import a fresh set for review. Deploy both the backend and frontend; this feature requires no new migration beyond the existing finance migration.

If a queued document reports **SignatureDoesNotMatch**, the private file-storage request failed. Check the backend's bucket variables against the same bucket/environment's **Credentials** tab. Set `RAILWAY_BUCKET` to the globally unique **BUCKET** value, including its suffix; the display name shown as `RAILWAY_BUCKET_NAME` is not necessarily the S3 API name. Set `RAILWAY_BUCKET_ENDPOINT`, `RAILWAY_BUCKET_REGION`, `RAILWAY_BUCKET_ACCESS_KEY`, and `RAILWAY_BUCKET_SECRET_KEY` from that same tab. Railway's directly referenced `BUCKET`, `ENDPOINT`, `REGION`, `ACCESS_KEY_ID`, and `SECRET_ACCESS_KEY` variables are also supported. Current `storageapi.dev` endpoints default to virtual-hosted URLs; set `RAILWAY_BUCKET_FORCE_PATH_STYLE=true` for a legacy bucket whose Credentials tab specifies path-style, or `false` for virtual-hosted style. Redeploy the backend after updating variables, then explicitly retry the failed documents. Storage errors now distinguish downloading the original from renaming it after extraction; server logs include the operation and provider request ID without credentials or signed URLs.

Use **Sync period** for the first import and for historical date ranges. The existing server `STRIPE_SECRET_KEY` must allow balance-transaction and balance reads. Recent 35-day history refreshes every 15 minutes while the backend is running. Balance IDs are upserted so repeat imports do not create duplicate payments. Live and test activity are separated. Stripe payments are not counted again from reservation payment events. Payouts and transfers move money but do not create income.

Reports are cash-basis USD: Stripe gross collections less refunds/disputes, office payment events, approved document/manual income, approved expenses, and processing fees. Advance deposits are collections, not earned/accrual revenue. Non-USD records are excluded without currency conversion. Statements and receipts may describe the same purchase: confirm a match before approving both; consolidation preserves the source records and can be undone. Stripe bank deposits should be transfers or matched to Stripe—not recorded as new income.

Bills are a due-date tracker. They do not add expenses themselves. Record the actual payment as an approved expense and link it to the bill; the same expense cannot pay two tracked bills. Nothing in this workspace initiates a bank payment. The ledger CSV for the selected period is still available under **Tax package**.

In **Bookkeeping > Lodging tax**, the historical daily payment tool previews completed daily stays since July 1, 2026. Apply `sql/2026-10-27_historical_daily_payments.sql`, followed by `sql/2026-10-27_undo_historical_daily_payments.sql`, to enable recording and batch undo. These setup scripts do not change payments. Recording requires reviewing and confirming a preview; cash amounts and arrival-date proxies are explicitly labeled assumptions. Monthly accounts remain in the separate estimated-charges report.

**Backfill history / Undo** shows batches recorded by this tool, including previously undone batches. Review a batch to see the ledger amounts removed and the original booking paid totals restored. Undo is atomic, retains the audit history and original Stripe records, and sends no messages, charges, or refunds. Changes to payments or booking details block undo; older batches are checked against their original provenance and payment totals. Reversed entries may be previewed and recorded again. Historical cash entries must be reversed through this batch tool rather than the ordinary office-payment delete action.

This is a practical cash-basis bookkeeping workspace, not full QuickBooks parity: automatic bank feeds, double-entry accounting/balance sheets, payroll, tax filing, and accrual/deferred-revenue accounting are not implemented. Historical cash assumptions still require reconciliation against paper records.

Verification: run `npm run build` in `client` and `node --test src/*.test.js` in `server`.
