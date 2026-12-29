# WhatsApp setup

The PMS sends WhatsApp messages through Meta's WhatsApp Cloud API. This guide covers the steps that are done in Meta, not in the code.

## 1. Meta account (one time, about 1–3 days of waiting)

1. Go to **business.facebook.com** and create or open the hotel's Business portfolio.
2. Complete **Business verification** (Settings → Business info). You need the GST certificate or another registration document. Without verification, you can message only a few test numbers.
3. Go to **developers.facebook.com → My Apps → Create app**. Choose type **Business**, then add the **WhatsApp** product.
4. In **WhatsApp → API Setup**, add the hotel's phone number and verify it by SMS or call.
   - The number **cannot be in use on the WhatsApp or WhatsApp Business app** at the same time. Use a new SIM, or delete WhatsApp from that number first.
5. Create a **permanent token**. The token on the API Setup page expires in 24 hours.
   1. In Business settings, go to **Users → System users → Add** and give the system user the Admin role.
   2. Click **Add assets**, select the app, and give it Full control.
   3. Click **Generate token**, select the app, and tick the `whatsapp_business_messaging` and `whatsapp_business_management` permissions.
6. Add a payment method in **WhatsApp Manager → Payment settings**. Utility messages cost roughly ₹0.12–0.15 each in India.

## 2. Server `.env`

```
WHATSAPP_PHONE_ID=<Phone number ID from API Setup>
WHATSAPP_ACCESS_TOKEN=<permanent system-user token>
WHATSAPP_BUSINESS_ID=<WhatsApp Business Account ID>
HOTEL_WHATSAPP_NUMBER=91XXXXXXXXXX    # shown to guests; also the fallback for staff alerts
```

Restart the server. Redis is optional: if Redis is running, failed sends are retried 4 times. If not, each message is tried once and can be resent from the PMS.

## 3. In the PMS: WhatsApp page (sidebar → System → WhatsApp)

1. **Settings tab → Send a test**: enter your own mobile number. This uses Meta's ready-made `hello_world` template, so it works before your own templates are approved.
2. For each message type, click the document icon. Copy the suggested text and create that template in **WhatsApp Manager → Message templates**:
   - Category **Utility**, language **English**.
   - Keep the `{{1}}`, `{{2}}`, … placeholders in the same order.
3. Once Meta approves a template (usually within minutes to a day), type its name into that row and click **Save**.
4. Turn on **Send WhatsApp messages automatically**.

Until a message type has an approved template, it goes out as plain text. WhatsApp delivers plain text only to people who messaged the hotel in the last 24 hours. Everyone else gets nothing, and the PMS shows the message as failed with Meta's reason.

## 4. Receiving guest messages (Chats tab)

1. Use a Meta app that belongs to the hotel. An app has one default webhook address, so pointing an app that another product uses (for example SchoolTree) at the PMS would stop that product's messages.
   In production, first create the table once: `mysql -u <db_user> -p hotel_udhayam < scripts/add_whatsapp_incoming.sql`. Without it, the Chats tab cannot load.
2. Add to the server's `.env`, then restart the server:
   ```
   WHATSAPP_APP_SECRET=<App settings → Basic → App secret>
   WHATSAPP_VERIFY_TOKEN=<any long random text you choose>
   WHATSAPP_TENANT=<hotel slug; only if the server runs several hotels>
   ```
3. In the Meta app, open **WhatsApp → Configuration**. Set the callback URL to `https://<your-domain>/api/v1/webhooks/whatsapp`, type the same verify token, and click **Verify and save**.
4. Under **Webhook fields**, subscribe to **messages**. This covers guest messages and the delivered/read ticks.
5. **Publish** the app in the Meta dashboard. Until it is published, Meta sends only dashboard test events, not real messages, even from the app's own admins.
6. Send a WhatsApp message to the hotel's number. It appears in **WhatsApp → Chats** within about 10 seconds.

Staff can reply for 24 hours after the guest's last message. After that, WhatsApp allows only approved templates until the guest writes again. Photos, voice messages and documents show as a label; the files are not downloaded.

### Automatic menu

Turn on **Reply to guests with a menu** in the Settings tab and save. It is off by default, and separate from the automatic messages switch.

- A guest who starts a chat, or types "menu", gets three buttons. The menu is not repeated for 24 hours, or sent into a chat staff have replied to in that time.
- Someone who writes from the website's WhatsApp button gets a welcome message instead, asking for dates, guests and rooms. It is sent once in 24 hours, and the enquiry stays unread in Chats for reception. A checked-in guest gets the normal menu.
- Short questions about check-in, check-out, location, parking, Wi-Fi or booking get an automatic answer. A checked-in guest who asks about check-out is told their own room's time. The question stays unread for reception, and nothing is sent if staff replied to that guest in the last hour. The wording is in `server/src/services/whatsapp/questions.js`.
- **Room service**: asks the guest to type what they need. Staff answer in Chats. With food orders on (below), a checked-in guest gets the restaurant menu instead.
- **My bill**: total, paid and balance, only for a checked-in guest writing from the number on their guest record. For bookings paid through an OTA, and groups with other guests, reception is asked to answer instead.
- **Talk to reception**: tells the guest reception will reply. Staff answer in Chats.

### Food orders

1. Add `PUBLIC_API_URL=https://<your-api-domain>` to the server's `.env` and restart. Guests open `https://<your-api-domain>/order`.
2. In the Settings tab, turn on **Guests can order food**, set the kitchen hours, and save. **Reply to guests with a menu** must be on too.

- Only a checked-in guest writing from the number on their guest record gets the link. It works for 24 hours and stops at check-out.
- The page shows every item marked Available in the Restaurant menu. Prices come from that menu.
- Orders arrive in **Restaurant** as pending room orders numbered `WA-…`. A cup icon with a count appears in the header for admin, manager and restaurant users.
- Staff handle them like any room order: mark as served, then **Post** to add it to the room bill. Cancelling a pending order tells the guest on WhatsApp.

## 5. Day to day

- **Chats tab**: guest messages and replies. The WhatsApp icon in the header shows how many are unread.

- **Sent messages tab**: every message, with status Queued, Sent, Delivered, Read or Failed, and the reason for any failure. A failed message has a **Resend** button.
- **Reservations list**: the green WhatsApp icon sends the booking confirmation.
- **Invoice page**: the **Send on WhatsApp** button sends the bill summary.
- Common failure reasons:
  - `(#131030)`: the number isn't on WhatsApp, or isn't on your test list yet.
  - `(#132001)`: the template name or language is wrong.
  - `(#131047)`: more than 24 hours have passed, so the message needs a template.
